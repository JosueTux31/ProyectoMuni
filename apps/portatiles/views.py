"""APIs del módulo de ubicación de portátiles (/api/portatiles/).

Las portátiles envían su ubicación por SMS; el módem del servidor deja cada
mensaje como un archivo en una carpeta (/var/spool/sms/incoming) y el
sistema los lee (lector.py) y los guarda en la tabla smss.

Consultar: cualquier usuario con sesión. Cambiar la carpeta, leer los
mensajes con el botón y ver o volver a intentar los archivos con problemas:
solo administradores.

- GET/PUT  configuracion/          la carpeta, la lectura automática y la última lectura
- GET      configuracion/probar/?ruta=   revisa una carpeta sin leer los mensajes
- POST     leer/                   lee ahora los mensajes nuevos de la carpeta
- GET      portatiles/?buscar=     cada portátil con su última ubicación
- GET      mensajes/?nom_equipo=&id_equipo=&desde=&hasta=&limite=
                                   las ubicaciones en orden cronológico
- GET      mensajes/<id>/          un mensaje con su texto completo
- GET      mensajes/exportar/?formato=geojson|kml|csv  (mismos filtros)
- GET      errores/                archivos que no se pudieron leer
- DELETE   errores/  y  errores/<archivo>/   para que se vuelvan a leer
"""
from datetime import datetime, time

from django.http import HttpResponse
from rest_framework import serializers, status, viewsets
from rest_framework.response import Response

from apps.core.auditoria import registrar_evento
from apps.core.db import llamar_sp
from apps.core.permisos import SoloAdmin

from . import exportar, lector


def _configuracion():
    conf = lector.configuracion() or {}
    if conf:
        conf["lectura_automatica"] = bool(conf["lectura_automatica"])
    return conf


def _fecha_hora(texto, fin_del_dia=False):
    """'2026-11-20T08:30', '2026-11-20 08:30:00' o '2026-11-20' -> datetime."""
    texto = str(texto or "").strip().replace("T", " ")
    if not texto:
        return None
    for formato in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d"):
        try:
            valor = datetime.strptime(texto, formato)
        except ValueError:
            continue
        if formato == "%Y-%m-%d" and fin_del_dia:
            valor = datetime.combine(valor.date(), time(23, 59, 59))
        elif formato == "%Y-%m-%d %H:%M" and fin_del_dia:
            valor = valor.replace(second=59)
        return valor
    raise serializers.ValidationError("Escriba la fecha como año-mes-día y la hora como 24 horas, por ejemplo 2026-11-20 08:30.")


class ConfiguracionSerializer(serializers.Serializer):
    ruta = serializers.CharField(max_length=255)
    lectura_automatica = serializers.BooleanField(required=False, default=True)

    def validate_ruta(self, valor):
        valor = valor.strip()
        if not valor.startswith("/") or "/../" in f"{valor}/":
            raise serializers.ValidationError("La ruta debe ser una carpeta completa del servidor, por ejemplo /var/spool/sms/incoming.")
        return valor.rstrip("/") or "/"


class FiltrosSerializer(serializers.Serializer):
    nom_equipo = serializers.CharField(max_length=100, required=False, allow_blank=True)
    id_equipo = serializers.IntegerField(required=False, min_value=1)
    desde = serializers.CharField(max_length=30, required=False, allow_blank=True)
    hasta = serializers.CharField(max_length=30, required=False, allow_blank=True)
    limite = serializers.IntegerField(required=False, min_value=1, max_value=20000, default=5000)

    def validate(self, datos):
        try:
            desde = _fecha_hora(datos.get("desde"))
        except serializers.ValidationError as e:
            raise serializers.ValidationError({"desde": e.detail})
        try:
            hasta = _fecha_hora(datos.get("hasta"), fin_del_dia=True)
        except serializers.ValidationError as e:
            raise serializers.ValidationError({"hasta": e.detail})
        if desde and hasta and desde > hasta:
            raise serializers.ValidationError({"hasta": ["La fecha y hora final debe ser después de la inicial."]})
        datos["desde"], datos["hasta"] = desde, hasta
        datos["nom_equipo"] = (datos.get("nom_equipo") or "").strip().upper() or None
        return datos


def _validar(clase, datos):
    s = clase(data=datos)
    s.is_valid(raise_exception=True)
    return s.validated_data


# =====================================================================
# Configuración y lectura
# =====================================================================
class ConfiguracionViewSet(viewsets.ViewSet):
    def get_permissions(self):
        if self.action == "probar":
            return [SoloAdmin()]
        return super().get_permissions()

    # GET /portatiles/configuracion/
    def obtener(self, request):
        return Response(_configuracion())

    # PUT /portatiles/configuracion/
    def guardar(self, request):
        d = _validar(ConfiguracionSerializer, request.data)
        llamar_sp("sp_smss_configuracion_actualizar", [d["ruta"], d["lectura_automatica"]])
        conf = _configuracion()
        conf["prueba"] = lector.probar_ruta(conf["ruta"])
        return Response(conf)

    # GET /portatiles/configuracion/probar/?ruta=
    def probar(self, request):
        ruta = (request.query_params.get("ruta") or "").strip() or _configuracion().get("ruta")
        return Response(lector.probar_ruta(ruta))


class LecturaViewSet(viewsets.ViewSet):
    permission_classes = [SoloAdmin]

    # POST /portatiles/leer/
    def leer(self, request):
        resultado = lector.leer_carpeta()
        datos = resultado.como_dict()
        datos["configuracion"] = _configuracion()
        if resultado.error:
            return Response({**datos, "detail": resultado.error}, status=status.HTTP_400_BAD_REQUEST)
        registrar_evento(
            "LECTURA_SMS", tabla="smss",
            descripcion=(f"{resultado.nuevos} {'mensaje nuevo' if resultado.nuevos == 1 else 'mensajes nuevos'}"
                         f" de {resultado.ruta}")[:255],
            detalle={k: datos[k] for k in ("ruta", "archivos", "nuevos", "ya_leidos", "errores", "vinculados")},
        )
        return Response(datos)


# =====================================================================
# Portátiles y mensajes
# =====================================================================
class PortatilViewSet(viewsets.ViewSet):
    # GET /portatiles/portatiles/?buscar=
    def list(self, request):
        buscar = (request.query_params.get("buscar") or "").strip()[:100] or None
        filas, _ = llamar_sp("sp_smss_portatiles", [buscar])
        return Response(filas)


class MensajeViewSet(viewsets.ViewSet):
    FORMATOS = {
        "geojson": ("application/geo+json", "geojson"),
        "kml": ("application/vnd.google-earth.kml+xml", "kml"),
        "csv": ("text/csv; charset=utf-8", "csv"),
    }

    def _filas(self, request):
        f = _validar(FiltrosSerializer, request.query_params)
        filas, _ = llamar_sp("sp_smss_listar", [f["nom_equipo"], f.get("id_equipo"), f["desde"], f["hasta"], f["limite"]])
        return f, filas

    # GET /portatiles/mensajes/
    def list(self, request):
        _, filas = self._filas(request)
        return Response(filas)

    # GET /portatiles/mensajes/<id>/
    def retrieve(self, request, id_mensaje):
        filas, _ = llamar_sp("sp_smss_obtener", [id_mensaje])
        return Response(filas[0])

    # GET /portatiles/mensajes/exportar/?formato=geojson|kml|csv
    def exportar(self, request):
        formato = (request.query_params.get("formato") or "geojson").lower()
        if formato not in self.FORMATOS:
            return Response({"formato": ["Elija geojson, kml o csv."]}, status=status.HTTP_400_BAD_REQUEST)
        f, filas = self._filas(request)
        titulo = "Ubicación de " + (f["nom_equipo"] or "las portátiles")
        if formato == "geojson":
            contenido = exportar.geojson(filas)
        elif formato == "kml":
            contenido = exportar.kml(filas, titulo)
        else:
            contenido = exportar.csv_texto(filas)
        tipo, extension = self.FORMATOS[formato]
        nombre = "ubicaciones_" + ((f["nom_equipo"] or "portatiles").lower().replace(" ", "_")) \
            + "_" + datetime.now().strftime("%Y%m%d_%H%M") + "." + extension
        respuesta = HttpResponse(contenido.encode("utf-8"), content_type=tipo)
        respuesta["Content-Disposition"] = f'attachment; filename="{nombre}"'
        return respuesta


# =====================================================================
# Archivos que no se pudieron leer
# =====================================================================
class ErrorViewSet(viewsets.ViewSet):
    permission_classes = [SoloAdmin]

    # GET /portatiles/errores/
    def list(self, request):
        filas, _ = llamar_sp("sp_smss_errores_listar")
        return Response(filas)

    # DELETE /portatiles/errores/  o  /portatiles/errores/<archivo>/
    def borrar(self, request, archivo=None):
        filas, _ = llamar_sp("sp_smss_errores_borrar", [archivo])
        return Response({"borrados": int((filas[0] if filas else {}).get("borrados") or 0)})
