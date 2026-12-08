"""APIs del módulo de enlaces de internet (tabla internet_servicios).

Cada enlace es un servicio de internet contratado a un proveedor: su
identificación interna y la del proveedor, el suscriptor, la red con su
máscara, gateway y broadcast, y el edificio donde está. Sus archivos
(configuración de red, infografías de red y notas) se guardan en la misma
tabla archivos de los equipos, con origen 'INTERNET'.

Igual que el resto del sistema: cada recurso llama a sus procedimientos
almacenados por medio de SPViewSet. Consultar: cualquier usuario con sesión.
Crear, modificar y eliminar: solo administradores. El historial también es
solo para administradores, como el de los equipos.
"""
from rest_framework import status
from rest_framework.response import Response

from apps.auditoria.views import formatear
from apps.core import archivos
from apps.core.db import llamar_sp
from apps.core.permisos import SoloAdmin
from apps.core.viewsets import SPViewSet
from apps.dispositivos.views import DocumentoDispositivoViewSet

from . import serializers as s

CAMPOS_ENLACE = ("id_servicio", "id_proveedor", "id_suscriptor", "direccion_red", "mascara_red",
                 "gateway_red", "broadcast_red", "id_predio", "ubicacion")


class EnlaceViewSet(SPViewSet):
    """Enlaces de internet (sp_internet_servicios_*).

    - La red se escribe con la barra (200.10.20.8/29), o sin ella si viene
      la máscara. La máscara y el broadcast se calculan si no vienen; el
      gateway es opcional.
    - Filtros de la lista: id_proveedor, id_predio y buscar (texto o una
      IPv4: trae el enlace en cuya red está).
    - DELETE borra el enlace, sus archivos y los archivos del servidor.
    - GET .../historial/ sus cambios y los de sus archivos.
    """
    sp = "sp_internet_servicios"
    campos_pk = ("id_enlace",)
    campos_insertar = CAMPOS_ENLACE
    campos_actualizar = CAMPOS_ENLACE
    filtros_listar = ("id_proveedor", "id_predio", "buscar")
    insertar_devuelve_codigo = True
    campos_bool = ("proveedor_activo",)
    serializer_class = s.EnlaceSerializer
    serializer_filtros_class = s.EnlaceFiltrosSerializer

    def get_permissions(self):
        if self.action == "historial":
            return [SoloAdmin()]
        return super().get_permissions()

    # PUT / PATCH /internet/enlaces/<id>/
    def update(self, request, partial=False, **kwargs):
        pk = self._valores_pk(kwargs)
        entrada = request.data
        if partial:
            actual = self._obtener(pk)
            if "direccion_red" in request.data:
                # Cambia la red: la máscara y el broadcast viejos ya no sirven,
                # se calculan de nuevo si no vienen
                actual = {**actual, "mascara_red": None, "broadcast_red": None}
            entrada = {**actual, **request.data}
        datos = self._validar(self.serializer_class, entrada)
        llamar_sp(f"{self.sp}_actualizar", pk + [datos.get(c) for c in self.campos_actualizar])
        return Response(self.salida(self._obtener(pk)))

    # DELETE /internet/enlaces/<id>/
    def destroy(self, request, id_enlace):
        self._obtener([id_enlace])  # 404 si no existe
        documentos, _ = llamar_sp("sp_internet_archivos_listar", [id_enlace, None])
        llamar_sp(f"{self.sp}_eliminar", [id_enlace])
        for d in documentos:
            archivos.borrar(d.get("path_docs"))
        return Response(status=status.HTTP_204_NO_CONTENT)

    # GET /internet/enlaces/<id>/historial/?limite=20&desplazamiento=0
    def historial(self, request, id_enlace):
        f = self._validar(s.HistorialSerializer, request.query_params)
        limite = f["limite"]
        filas, _ = llamar_sp(f"{self.sp}_historial", [
            id_enlace, limite + 1, f["desplazamiento"],  # uno de más para saber si hay otra página
        ])
        return Response({
            "resultados": [formatear(x) for x in filas[:limite]],
            "hay_mas": len(filas) > limite,
        })


class ArchivoEnlaceViewSet(DocumentoDispositivoViewSet):
    """Archivos de un enlace (sp_internet_archivos_*): configuración de red,
    infografías de red, notas u otros. Se suben, reemplazan, descargan y
    se ven igual que los documentos de los equipos."""
    sp = "sp_internet_archivos"
    campos_padre = ("id_enlace",)
    campos_pk = ("id_enlace", "num_linea")

    recurso_archivos = "internet/enlaces"
    sp_padre = "sp_internet_servicios_obtener"
    padre_no_existe = "El enlace de internet no existe."
    carpeta_archivos = "internet"

    @staticmethod
    def _tipo_firma(num_linea):
        return f"archivos/{num_linea}/archivo"
