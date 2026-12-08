"""Los mensajes de las portátiles en archivos para otros programas de mapas.

- GeoJSON: lo abre QGIS directamente (Capa > Añadir capa vectorial) y
  también geojson.io. Trae cada ubicación como punto y el recorrido de
  cada portátil como línea.
- KML: lo abren Google Earth, Google My Maps y QGIS. Una carpeta por
  portátil con sus puntos en orden y el recorrido.
- CSV: para Excel o para QGIS como texto delimitado (columnas latitud y
  longitud).
"""
import csv
import io
import json
from xml.sax.saxutils import escape

COLUMNAS_CSV = [
    ("Portátil", "nom_equipo"), ("Fecha y hora de envío", "fecha_hora_envio"),
    ("Fecha y hora de recibido", "fecha_hora_recibido"), ("Código de país", "cod_pais"),
    ("Número celular", "num_celular"), ("IMEI", "imei"), ("Latitud", "latitud"), ("Longitud", "longitud"),
    ("Coordenadas GPS", "coordenadas_gps"), ("Mensaje", "mensaje"), ("Equipo registrado", "equipo"),
    ("Serie", "serie"), ("Placa", "placa_equipo"), ("Archivo", "archivo"),
]


def _texto(v):
    if v is None:
        return ""
    if hasattr(v, "strftime"):
        return v.strftime("%Y-%m-%d %H:%M:%S")
    return str(v)


def _telefono(f):
    return f"+{f['cod_pais']} {f['num_celular']}" if f.get("cod_pais") else (f.get("num_celular") or "")


def _por_portatil(filas):
    grupos = {}
    for f in filas:
        grupos.setdefault(f["nom_equipo"], []).append(f)
    return grupos


def geojson(filas):
    elementos = []
    for nombre, puntos in _por_portatil(filas).items():
        for orden, f in enumerate(puntos, start=1):
            elementos.append({
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [float(f["longitud"]), float(f["latitud"])]},
                "properties": {
                    "portatil": nombre, "orden": orden, "envio": _texto(f["fecha_hora_envio"]),
                    "recibido": _texto(f["fecha_hora_recibido"]), "telefono": _telefono(f), "imei": f.get("imei"),
                    "mensaje": f.get("mensaje"), "equipo": f.get("equipo") or None, "serie": f.get("serie"),
                },
            })
        if len(puntos) > 1:
            elementos.append({
                "type": "Feature",
                "geometry": {"type": "LineString",
                             "coordinates": [[float(f["longitud"]), float(f["latitud"])] for f in puntos]},
                "properties": {"portatil": nombre, "recorrido": True, "desde": _texto(puntos[0]["fecha_hora_envio"]),
                               "hasta": _texto(puntos[-1]["fecha_hora_envio"]), "puntos": len(puntos)},
            })
    return json.dumps({"type": "FeatureCollection", "features": elementos}, ensure_ascii=False, indent=1)


def kml(filas, titulo):
    partes = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<kml xmlns="http://www.opengis.net/kml/2.2"><Document>',
        f"<name>{escape(titulo)}</name>",
        '<Style id="recorrido"><LineStyle><color>ff2f7a1f</color><width>3</width></LineStyle></Style>',
    ]
    for nombre, puntos in _por_portatil(filas).items():
        partes.append(f"<Folder><name>{escape(nombre)}</name>")
        for orden, f in enumerate(puntos, start=1):
            descripcion = "\n".join(x for x in [
                f"Envío: {_texto(f['fecha_hora_envio'])}",
                f"Recibido: {_texto(f['fecha_hora_recibido'])}" if f.get("fecha_hora_recibido") else "",
                f"Celular: {_telefono(f)}",
                f"Mensaje: {f['mensaje']}" if f.get("mensaje") else "",
                f"Equipo: {f['equipo']}" if f.get("equipo") else "",
            ] if x)
            partes.append(
                f"<Placemark><name>{orden}. {escape(_texto(f['fecha_hora_envio']))}</name>"
                f"<description>{escape(descripcion)}</description>"
                f"<TimeStamp><when>{f['fecha_hora_envio'].strftime('%Y-%m-%dT%H:%M:%S')}</when></TimeStamp>"
                f"<Point><coordinates>{float(f['longitud'])},{float(f['latitud'])},0</coordinates></Point></Placemark>")
        if len(puntos) > 1:
            coords = " ".join(f"{float(f['longitud'])},{float(f['latitud'])},0" for f in puntos)
            partes.append(f"<Placemark><name>Recorrido de {escape(nombre)}</name><styleUrl>#recorrido</styleUrl>"
                          f"<LineString><tessellate>1</tessellate><coordinates>{coords}</coordinates></LineString></Placemark>")
        partes.append("</Folder>")
    partes.append("</Document></kml>")
    return "\n".join(partes)


def csv_texto(filas):
    salida = io.StringIO()
    escritor = csv.writer(salida)
    escritor.writerow([t for t, _ in COLUMNAS_CSV])
    for f in filas:
        escritor.writerow([_texto(f.get(c)) for _, c in COLUMNAS_CSV])
    # Con BOM, Excel abre bien las tildes
    return "﻿" + salida.getvalue()
