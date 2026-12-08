"""Lee los mensajes SMS nuevos de la carpeta configurada (módulo de
ubicación de portátiles). Lo ejecuta cada minuto el temporizador que crea
el instalador (gestion-municipal-sms.timer); también se puede ejecutar a mano.

Uso:
    python manage.py leer_sms             solo si la lectura automática está activa
    python manage.py leer_sms --forzar    aunque esté apagada
"""
from django.core.management.base import BaseCommand
from django.db import DatabaseError

from apps.portatiles import lector


class Command(BaseCommand):
    help = "Lee los mensajes SMS nuevos de la carpeta configurada y guarda la ubicación de las portátiles."

    def add_arguments(self, parser):
        parser.add_argument("--forzar", action="store_true", help="Leer aunque la lectura automática esté apagada.")

    def handle(self, *args, **opciones):
        try:
            conf = lector.configuracion()
        except DatabaseError:
            self.stderr.write("Todavía no está el módulo de ubicación de portátiles en la base (ejecute reinstalar_base.sh).")
            return
        if not conf:
            self.stderr.write("Falta la configuración de los mensajes: ejecute insercionPortatiles.sql.")
            return
        if not conf["lectura_automatica"] and not opciones["forzar"]:
            self.stdout.write("La lectura automática está apagada; no se leyó nada.")
            return
        r = lector.leer_carpeta()
        if r.error:
            self.stderr.write(r.error)
            return
        texto = f"{r.ruta}: {_cuantos(r.archivos, 'archivo', 'archivos')}, {_cuantos(r.nuevos, 'mensaje nuevo', 'mensajes nuevos')}"
        if r.errores:
            texto += f", {_cuantos(r.errores, 'no se pudo leer', 'no se pudieron leer')}"
        if r.vinculados:
            texto += f", {_cuantos(r.vinculados, 'vinculado a su portátil', 'vinculados a su portátil')}"
        self.stdout.write(texto + ".")


def _cuantos(n, uno, varios):
    return f"{n} {uno if n == 1 else varios}"
