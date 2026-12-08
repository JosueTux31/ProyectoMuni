from django.urls import path

from . import views as v

app_name = "portatiles"

urlpatterns = [
    path("configuracion/", v.ConfiguracionViewSet.as_view({"get": "obtener", "put": "guardar"}), name="configuracion"),
    path("configuracion/probar/", v.ConfiguracionViewSet.as_view({"get": "probar"}), name="configuracion-probar"),
    path("leer/", v.LecturaViewSet.as_view({"post": "leer"}), name="leer"),
    path("portatiles/", v.PortatilViewSet.as_view({"get": "list"}), name="portatiles"),
    path("mensajes/", v.MensajeViewSet.as_view({"get": "list"}), name="mensajes"),
    path("mensajes/exportar/", v.MensajeViewSet.as_view({"get": "exportar"}), name="mensajes-exportar"),
    path("mensajes/<int:id_mensaje>/", v.MensajeViewSet.as_view({"get": "retrieve"}), name="mensaje"),
    path("errores/", v.ErrorViewSet.as_view({"get": "list", "delete": "borrar"}), name="errores"),
    path("errores/<str:archivo>/", v.ErrorViewSet.as_view({"delete": "borrar"}), name="error"),
]
