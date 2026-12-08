"""Baja Leaflet a frontend/vendor para que el mapa no dependa de unpkg.com.

Uso:  python manage.py descargar_leaflet            lo baja si no está
      python manage.py descargar_leaflet --forzar   lo vuelve a bajar

Con Leaflet en el mismo servidor, la página lo carga de ahí, que es más
rápido, y ya no lo pide a unpkg.com cada vez que la computadora no lo tiene
guardado. Si no está, la página lo sigue pidiendo a unpkg.com.

Cada archivo se compara con la huella SHA-512 publicada de Leaflet 1.9.4, la
misma que revisa la página: si no coincide, no se guarda. La carpeta vendor
no va a Git (.gitignore); el instalador ejecuta este comando.
"""
import base64
import hashlib
import urllib.request
from pathlib import Path

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError

VERSION = "1.9.4"
ORIGEN = "https://unpkg.com/leaflet@{version}/dist/{archivo}"
# Huellas publicadas de Leaflet 1.9.4 (las mismas de portatiles.js)
ARCHIVOS = {
    "leaflet.js": "BwHfrr4c9kmRkLw6iXFdzcdWV/PGkVgiIyIWLLlTSXzWQzxuSg4DiQUCpauz/EWjgk5TYQqX/kvn9pG1NpYfqg==",
    "leaflet.css": "Zcn6bjR/8RZbLEpLIeOwNtzREBAJnUKESxces60Mpoj+2okopSAcSUIUOseddDm0cxnGQzxIR7vJgsLZbdLE3w==",
}


def huella(datos):
    return base64.b64encode(hashlib.sha512(datos).digest()).decode()


def carpeta_leaflet():
    return Path(settings.FRONTEND_DIR) / "vendor" / f"leaflet-{VERSION}"


class Command(BaseCommand):
    help = "Baja Leaflet a frontend/vendor para que el mapa no lo pida a unpkg.com"

    def add_arguments(self, parser):
        parser.add_argument("--forzar", action="store_true", help="Volver a bajarlo aunque ya esté")

    def handle(self, *args, forzar=False, **opciones):
        carpeta = carpeta_leaflet()
        carpeta.mkdir(parents=True, exist_ok=True)
        for nombre, esperada in ARCHIVOS.items():
            destino = carpeta / nombre
            if not forzar and destino.exists() and huella(destino.read_bytes()) == esperada:
                self.stdout.write(f"{nombre}: ya estaba")
                continue
            url = ORIGEN.format(version=VERSION, archivo=nombre)
            peticion = urllib.request.Request(url, headers={"User-Agent": "GestionMunicipal/1.0"})
            try:
                with urllib.request.urlopen(peticion, timeout=30) as r:
                    datos = r.read()
            except Exception as e:  # sin internet, proxy, DNS...
                raise CommandError(f"No se pudo bajar {url}: {e}. El mapa lo seguirá pidiendo a unpkg.com.")
            if huella(datos) != esperada:
                raise CommandError(f"{nombre} no coincide con la huella publicada de Leaflet {VERSION}: no se guardó.")
            temporal = destino.with_name(destino.name + ".tmp")
            temporal.write_bytes(datos)
            temporal.replace(destino)
            self.stdout.write(f"{nombre}: listo ({len(datos) // 1024} KB)")
        self.stdout.write(f"Leaflet {VERSION} quedó en {carpeta}: el mapa lo carga de este servidor.")
