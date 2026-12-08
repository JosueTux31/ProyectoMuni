"""Validación de los enlaces de internet.

La red se revisa aquí con las mismas reglas y los mismos mensajes que la
función fn_internet_red_error de la base, así la página muestra cada error
en su campo. La base lo vuelve a revisar al guardar.
"""
import ipaddress
import re

from rest_framework import serializers

from apps.proveedores.serializers import OPCIONAL, TEXTO_OPCIONAL

_IPV4 = re.compile(r"^\d{1,3}(\.\d{1,3}){3}$")
_RED = re.compile(r"^(\d{1,3}(?:\.\d{1,3}){3})/(\d{1,2})$")

MENSAJE_PREFIJO = "La dirección de red debe llevar el prefijo con la barra (ejemplo: 200.10.20.8/29)."
MENSAJE_RED = "La dirección de red no es una dirección IPv4 válida (ejemplo: 200.10.20.8/29)."
MENSAJE_MASCARA = "La máscara no es una máscara de red válida (ejemplo: 255.255.255.248)."
MENSAJE_GATEWAY = "El gateway no es una dirección IPv4 válida (ejemplo: 200.10.20.9)."
MENSAJE_BROADCAST = "El broadcast no es una dirección IPv4 válida (ejemplo: 200.10.20.15)."


def _ip(texto):
    """Dirección IPv4 o None (no acepta ceros a la izquierda ni otros formatos)."""
    texto = (texto or "").strip()
    if not _IPV4.match(texto):
        return None
    try:
        return ipaddress.IPv4Address(texto)
    except ValueError:
        return None


def _sin_espacios(texto):
    return re.sub(r"\s+", "", texto or "")


def revisar_red(red, mascara=None, gateway=None, broadcast=None):
    """Devuelve (datos, errores).

    red        "200.10.20.8/29", o "200.10.20.8" si viene la máscara
    mascara    opcional si la red trae el prefijo; si viene, debe coincidir
    gateway    opcional; dentro de la red, sin ser la de red ni la de
               broadcast (en /31 cualquiera de las dos; en /32 va fuera)
    broadcast  opcional: se calcula. En /31 y /32 no hay.
    datos      {"direccion_red", "mascara_red", "gateway_red", "broadcast_red"}
    """
    red, mascara = _sin_espacios(red), _sin_espacios(mascara)
    gateway, broadcast = _sin_espacios(gateway), _sin_espacios(broadcast)

    m = _RED.match(red)
    if m:
        direccion, prefijo = _ip(m.group(1)), int(m.group(2))
    elif _IPV4.match(red) and mascara:
        # Red sin prefijo: el prefijo sale de la máscara
        direccion = _ip(red)
        mask = _ip(mascara)
        try:
            prefijo = ipaddress.IPv4Network(f"0.0.0.0/{mascara}").prefixlen if mask else None
        except ValueError:
            prefijo = None
        if prefijo is None:
            return None, {"mascara_red": MENSAJE_MASCARA}
    else:
        return None, {"direccion_red": MENSAJE_PREFIJO}

    if direccion is None:
        return None, {"direccion_red": MENSAJE_RED}
    if not 8 <= prefijo <= 32:
        return None, {"direccion_red": "El prefijo de la red debe estar entre /8 y /32."}

    neta = ipaddress.IPv4Network(f"{direccion}/{prefijo}", strict=False)
    texto_red = f"{neta.network_address}/{prefijo}"
    if neta.network_address != direccion:
        return None, {"direccion_red": f"La dirección de red debe ser la primera de la red: {texto_red}."}

    if mascara and _ip(mascara) != neta.netmask:
        return None, {"mascara_red": f"La máscara no corresponde al prefijo /{prefijo}: debe ser {neta.netmask}."}

    calculado = neta.broadcast_address if prefijo <= 30 else None
    if broadcast:
        if prefijo > 30:
            return None, {"broadcast_red": f"Una red /{prefijo} no tiene broadcast: deje el campo vacío."}
        if _ip(broadcast) is None:
            return None, {"broadcast_red": MENSAJE_BROADCAST}
        if _ip(broadcast) != calculado:
            return None, {"broadcast_red": f"El broadcast de la red {texto_red} es {calculado}."}

    gw = None
    if gateway:
        gw = _ip(gateway)
        if gw is None:
            return None, {"gateway_red": MENSAJE_GATEWAY}
        if prefijo == 32:
            if gw == neta.network_address:
                return None, {"gateway_red": "En una red /32 el gateway es otra dirección, no la misma del enlace."}
        elif gw not in neta:
            primera = neta.network_address if prefijo == 31 else neta.network_address + 1
            ultima = neta.broadcast_address if prefijo == 31 else neta.broadcast_address - 1
            return None, {"gateway_red": f"El gateway debe estar dentro de la red {texto_red}: de {primera} a {ultima}."}
        elif prefijo <= 30 and gw in (neta.network_address, neta.broadcast_address):
            return None, {"gateway_red": "El gateway no puede ser la dirección de la red ni la de broadcast."}

    return {
        "direccion_red": texto_red,
        "mascara_red": str(neta.netmask),
        "gateway_red": str(gw) if gw else None,
        "broadcast_red": str(calculado) if calculado else None,
    }, {}


class EnlaceSerializer(serializers.Serializer):
    id_servicio = serializers.CharField(max_length=50)
    id_proveedor = serializers.IntegerField()
    id_suscriptor = serializers.CharField(max_length=50, **TEXTO_OPCIONAL)
    direccion_red = serializers.CharField(max_length=40)
    mascara_red = serializers.CharField(max_length=40, **TEXTO_OPCIONAL)
    gateway_red = serializers.CharField(max_length=40, **TEXTO_OPCIONAL)
    broadcast_red = serializers.CharField(max_length=40, **TEXTO_OPCIONAL)
    id_predio = serializers.IntegerField()
    ubicacion = serializers.CharField(max_length=255, **TEXTO_OPCIONAL)

    def validate(self, datos):
        red, errores = revisar_red(datos.get("direccion_red"), datos.get("mascara_red"),
                                   datos.get("gateway_red"), datos.get("broadcast_red"))
        if errores:
            raise serializers.ValidationError(errores)
        datos.update(red)
        for campo in ("id_suscriptor", "ubicacion"):
            datos[campo] = (datos.get(campo) or "").strip() or None
        return datos


class EnlaceFiltrosSerializer(serializers.Serializer):
    id_proveedor = serializers.IntegerField(**OPCIONAL)
    id_predio = serializers.IntegerField(**OPCIONAL)
    buscar = serializers.CharField(max_length=100, **TEXTO_OPCIONAL)


class HistorialSerializer(serializers.Serializer):
    limite = serializers.IntegerField(min_value=1, max_value=200, default=20)
    desplazamiento = serializers.IntegerField(min_value=0, default=0)
