"""Lectura de los mensajes SMS con la ubicación de las portátiles.

El módem del servidor (smstools) deja cada mensaje recibido como un archivo
de texto en una carpeta, normalmente /var/spool/sms/incoming. Cada archivo
tiene un encabezado y, después de una línea vacía, el mensaje:

    From: 50688200103                 número que lo envió, con el código de país
    Sent: 26-11-22 09:00:00           fecha y hora de envío (año-mes-día)
    Received: 26-11-22 09:00:07       fecha y hora en que lo recibió el módem
    IMEI: 350000000000001
    ...

    Ts
    LAP-TI-02                         nombre de la portátil
    10.0741820, -84.3109640           coordenadas GPS
    Saliendo hacia el plantel         texto opcional

El lector solo lee la carpeta: no mueve ni borra nada. Recorre los
archivos en orden cronológico (como ls -lt, del más viejo al más nuevo),
salta los que ya leyó y guarda cada mensaje nuevo con sp_smss_insertar. Los
que no puede leer quedan en smss_errores con el motivo, para no intentarlos
otra vez cada minuto.
"""
import fcntl
import os
import re
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path

from django.conf import settings
from django.db import DatabaseError

from apps.core.db import llamar_sp

MAX_BYTES = 64 * 1024          # un SMS es mucho más pequeño: lo demás no es un mensaje
SIETE = Decimal("0.0000001")

# Códigos de país: el más largo que coincida con el inicio del número.
# Costa Rica y la región primero; si ninguno coincide y el número tiene más
# de 8 dígitos, el código es lo que sobra antes de los últimos 8.
CODIGOS_PAIS = (
    "506", "505", "504", "503", "502", "501", "507", "509", "52", "53", "57", "58", "51", "593", "591",
    "595", "598", "54", "55", "56", "34", "1",
)

_COORDENADAS = re.compile(r"([-+]?\d{1,2}\.\d+)\s*[,;]\s*([-+]?\d{1,3}\.\d+)")
_CABECERA = re.compile(r"^([A-Za-z_]+):\s?(.*)$")


class MensajeInvalido(Exception):
    """El archivo no es un mensaje de ubicación que se pueda guardar."""

    def __init__(self, motivo):
        super().__init__(motivo)
        self.motivo = motivo


@dataclass
class Resultado:
    ruta: str
    archivos: int = 0          # archivos en la carpeta
    nuevos: int = 0            # mensajes nuevos guardados
    ya_leidos: int = 0         # los que ya se habían leído antes
    errores: int = 0           # archivos nuevos que no se pudieron leer
    vinculados: int = 0        # mensajes que quedaron vinculados a una portátil registrada
    error: str | None = None   # la carpeta no se pudo leer
    motivos: list = field(default_factory=list)

    def como_dict(self):
        return {
            "ruta": self.ruta, "archivos": self.archivos, "nuevos": self.nuevos, "ya_leidos": self.ya_leidos,
            "errores": self.errores, "vinculados": self.vinculados, "error": self.error,
            "motivos": self.motivos[:20],
        }


# ---------------------------------------------------------------------
# Un archivo
# ---------------------------------------------------------------------
def separar_numero(texto):
    """'50688200103' -> ('506', '88200103'); '88200103' -> (None, '88200103')."""
    digitos = re.sub(r"\D", "", texto or "")
    if digitos.startswith("00"):  # prefijo internacional: 00506...
        digitos = digitos[2:]
    if not digitos:
        return None, ""
    for codigo in sorted(CODIGOS_PAIS, key=len, reverse=True):
        if digitos.startswith(codigo) and 7 <= len(digitos) - len(codigo) <= 10:
            return codigo, digitos[len(codigo):]
    if len(digitos) > 8:
        return digitos[:-8][:4], digitos[-8:]
    return None, digitos


def fecha_sms(texto):
    """'26-11-20 12:42:52' (año-mes-día, como lo escribe smstools) o '2026-11-20 12:42:52'."""
    texto = (texto or "").strip()
    for formato in ("%y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M:%S", "%y-%m-%d %H:%M", "%Y-%m-%d %H:%M"):
        try:
            return datetime.strptime(texto, formato)
        except ValueError:
            pass
    return None


def _decimal7(texto):
    return Decimal(texto).quantize(SIETE, rounding=ROUND_HALF_UP)


def leer_texto(contenido):
    """Interpreta el contenido de un archivo. Devuelve los datos para
    sp_smss_insertar o lanza MensajeInvalido con el motivo."""
    if len(contenido) > MAX_BYTES:
        raise MensajeInvalido("El archivo es demasiado grande para ser un mensaje SMS.")
    contenido = contenido.replace(b"\r\n", b"\n")
    cabeza, _, cuerpo = contenido.partition(b"\n\n")
    if not _:
        raise MensajeInvalido("No tiene el formato de un mensaje SMS: falta la línea vacía después del encabezado.")

    encabezado = {}
    for linea in cabeza.decode("utf-8", errors="replace").splitlines():
        m = _CABECERA.match(linea.strip())
        if m:
            encabezado[m.group(1).lower()] = m.group(2).strip()
    if "from" not in encabezado:
        raise MensajeInvalido("No tiene el formato de un mensaje SMS: falta el número que lo envió (From).")

    alfabeto = encabezado.get("alphabet", "").upper()
    if "UCS" in alfabeto:
        try:
            texto = cuerpo.decode("utf-16-be")
        except UnicodeDecodeError:
            texto = cuerpo.decode("utf-8", errors="replace")
    else:
        try:
            texto = cuerpo.decode("utf-8")
        except UnicodeDecodeError:
            texto = cuerpo.decode("latin-1")
    texto = texto.replace("\x00", "").strip()

    cod_pais, num_celular = separar_numero(encabezado.get("from"))
    if not num_celular:
        raise MensajeInvalido("No trae el número celular que lo envió (From).")
    envio = fecha_sms(encabezado.get("sent"))
    if envio is None:
        raise MensajeInvalido(f"La fecha y hora de envío (Sent) no es válida: «{encabezado.get('sent', '')}».")
    recibido = fecha_sms(encabezado.get("received"))

    lineas = [x.strip() for x in texto.splitlines()]
    for i, linea in enumerate(lineas):
        m = _COORDENADAS.search(linea)
        if not m:
            continue
        latitud, longitud = _decimal7(m.group(1)), _decimal7(m.group(2))
        if not (-90 <= latitud <= 90 and -180 <= longitud <= 180):
            raise MensajeInvalido(f"Las coordenadas GPS no son válidas: «{m.group(0)}».")
        antes = linea[:m.start()].strip(" ,;:-")
        nombre_portatil = antes or next((x for x in reversed(lineas[:i]) if x), "")
        if not nombre_portatil:
            raise MensajeInvalido("No trae el nombre de la portátil antes de las coordenadas.")
        if len(nombre_portatil) > 100:
            raise MensajeInvalido("El nombre de la portátil es demasiado largo.")
        despues = " ".join(x for x in [linea[m.end():].strip(" ,;")] + lineas[i + 1:] if x)
        return {
            "cod_pais": cod_pais,
            "num_celular": num_celular,
            "fecha_hora_envio": envio,
            "fecha_hora_recibido": recibido,
            "imei": re.sub(r"\D", "", encabezado.get("imei", ""))[:20] or None,
            "nom_equipo": nombre_portatil.upper(),
            "coordenadas_gps": f"{m.group(1)}, {m.group(2)}",
            "latitud": latitud,
            "longitud": longitud,
            "mensaje": despues[:500] or None,
            "texto": texto[:1000] or None,
        }
    raise MensajeInvalido("No trae coordenadas GPS (latitud, longitud).")


def leer_archivo(ruta):
    with open(ruta, "rb") as f:
        return leer_texto(f.read(MAX_BYTES + 1))


# ---------------------------------------------------------------------
# La carpeta
# ---------------------------------------------------------------------
def configuracion():
    filas, _ = llamar_sp("sp_smss_configuracion_obtener")
    return filas[0] if filas else None


def archivos_de(ruta):
    """Los archivos de la carpeta del más viejo al más nuevo (ls -lt al revés).
    Lanza OSError si la carpeta no se puede leer."""
    archivos = []
    with os.scandir(ruta) as entradas:
        for e in entradas:
            if e.name.startswith(".") or e.name.upper().endswith(".LOCK"):
                continue
            try:
                if e.is_file():
                    archivos.append((e.stat().st_mtime, e.name, e.path))
            except OSError:
                continue
    archivos.sort()
    return archivos


def probar_ruta(ruta):
    """Revisa una carpeta sin leer los mensajes: si existe, si se puede leer,
    cuántos archivos tiene y cuál es el más nuevo."""
    p = Path(ruta or "")
    if not p.is_absolute():
        return {"ok": False, "detail": "La ruta debe ser una carpeta completa del servidor, por ejemplo /var/spool/sms/incoming."}
    if not p.exists():
        return {"ok": False, "detail": f"La carpeta {ruta} no existe en el servidor."}
    if not p.is_dir():
        return {"ok": False, "detail": f"{ruta} no es una carpeta."}
    try:
        archivos = archivos_de(p)
    except PermissionError:
        return {"ok": False, "detail": f"El sistema no tiene permiso para leer la carpeta {ruta}."}
    except OSError as e:
        return {"ok": False, "detail": f"No se pudo leer la carpeta {ruta}: {e.strerror or e}."}
    ultimo = archivos[-1] if archivos else None
    return {
        "ok": True,
        "detail": f"La carpeta se puede leer: tiene {len(archivos)} {'archivo' if len(archivos) == 1 else 'archivos'}.",
        "archivos": len(archivos),
        "ultimo_archivo": ultimo[1] if ultimo else None,
        "ultima_fecha": datetime.fromtimestamp(ultimo[0]).replace(microsecond=0) if ultimo else None,
    }


def _candado():
    """Un archivo de bloqueo compartido: la lectura automática y el botón
    «Leer ahora» no leen la carpeta al mismo tiempo."""
    carpeta = Path(getattr(settings, "MEDIA_ROOT", "") or "/tmp")
    carpeta.mkdir(parents=True, exist_ok=True)
    return open(carpeta / ".leer_sms.lock", "w")


def leer_carpeta():
    """Lee los mensajes nuevos de la carpeta configurada. Devuelve un Resultado."""
    conf = configuracion()
    if not conf:
        return Resultado(ruta="", error="Falta la configuración de los mensajes: ejecute insercionPortatiles.sql.")
    resultado = Resultado(ruta=conf["ruta"])
    candado = _candado()
    try:
        try:
            fcntl.flock(candado, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            resultado.error = "Ya se están leyendo los mensajes en este momento. Intente de nuevo en unos segundos."
            return resultado
        _leer(resultado)
        llamar_sp("sp_smss_lectura_registrar", [resultado.archivos, resultado.nuevos, resultado.error])
        return resultado
    finally:
        candado.close()


def _leer(resultado):
    ruta = Path(resultado.ruta)
    if not ruta.is_dir():
        resultado.error = f"La carpeta {resultado.ruta} no existe en el servidor."
        return
    try:
        archivos = archivos_de(ruta)
    except PermissionError:
        resultado.error = f"El sistema no tiene permiso para leer la carpeta {resultado.ruta}."
        return
    except OSError as e:
        resultado.error = f"No se pudo leer la carpeta {resultado.ruta}: {e.strerror or e}."
        return
    resultado.archivos = len(archivos)
    if not archivos:
        return

    desde = datetime.fromtimestamp(archivos[0][0]).replace(microsecond=0) - timedelta(seconds=1)
    filas, _ = llamar_sp("sp_smss_conocidos", [desde])
    conocidos = {f["archivo"] for f in filas}

    for mtime, nombre, camino in archivos:
        if nombre in conocidos:
            resultado.ya_leidos += 1
            continue
        fecha_archivo = datetime.fromtimestamp(mtime).replace(microsecond=0)
        if len(nombre) > 255:
            continue
        try:
            d = leer_archivo(camino)
            _, id_nuevo = llamar_sp("sp_smss_insertar", [
                nombre, fecha_archivo, d["cod_pais"], d["num_celular"], d["fecha_hora_envio"], d["fecha_hora_recibido"],
                d["imei"], d["nom_equipo"], d["coordenadas_gps"], d["latitud"], d["longitud"], d["mensaje"], d["texto"],
            ], con_salida=True)
            if id_nuevo:
                resultado.nuevos += 1
            else:
                resultado.ya_leidos += 1
        except MensajeInvalido as e:
            _error(resultado, nombre, fecha_archivo, e.motivo)
        except PermissionError:
            _error(resultado, nombre, fecha_archivo, "El sistema no tiene permiso para leer el archivo.")
        except OSError as e:
            _error(resultado, nombre, fecha_archivo, f"No se pudo leer el archivo: {e.strerror or e}.")
        except DatabaseError as e:
            # Lo rechazó la base (por ejemplo, los disparadores de datos válidos)
            mensaje = e.args[1] if len(e.args) > 1 else str(e)
            _error(resultado, nombre, fecha_archivo, f"La base no lo aceptó: {mensaje}")

    filas, _ = llamar_sp("sp_smss_vincular")
    resultado.vinculados = int((filas[0] if filas else {}).get("vinculados") or 0)


def _error(resultado, nombre, fecha_archivo, motivo):
    resultado.errores += 1
    resultado.motivos.append({"archivo": nombre, "motivo": motivo})
    llamar_sp("sp_smss_errores_registrar", [nombre, fecha_archivo, motivo[:255]])
