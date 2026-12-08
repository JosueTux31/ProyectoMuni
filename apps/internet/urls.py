from django.urls import path

from apps.core.rutas import rutas_crud

from . import views as v

app_name = "internet"

ENLACE = "<int:id_enlace>/"
ARCHIVO = ENLACE + "archivos/<int:num_linea>/"

urlpatterns = [
    path("enlaces/" + ENLACE + "historial/",
         v.EnlaceViewSet.as_view({"get": "historial"}), name="enlaces-historial"),
    # Descarga y vista previa de los archivos de un enlace
    path("enlaces/" + ARCHIVO + "archivo/",
         v.ArchivoEnlaceViewSet.as_view({"get": "descargar"}), name="enlaces-archivos-archivo"),
    path("enlaces/" + ARCHIVO + "vista-previa/",
         v.ArchivoEnlaceViewSet.as_view({"get": "vista_previa"}), name="enlaces-archivos-vista-previa"),

    *rutas_crud("enlaces/", ENLACE, v.EnlaceViewSet, "enlaces"),
    *rutas_crud("enlaces/" + ENLACE + "archivos/", "<int:num_linea>/", v.ArchivoEnlaceViewSet, "enlaces-archivos"),
]
