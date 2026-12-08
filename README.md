# Gestión municipal: usuarios y proveedores + equipos municipales + análisis de logs + correo institucional + licencias y reportes + enlaces de internet + ubicación de portátiles

Este proyecto es el sistema separado por módulos, ya con los siete:
**usuarios y proveedores**, **equipos municipales** (con los switches y sus
puertos), **análisis de logs**, **correo institucional**, **licencias y
reportes**, **enlaces de internet** y **ubicación de portátiles**.

| Parte        | Contenido |
|--------------|-----------|
| `apps/core`         | Conexión a los procedimientos, inicio de sesión, permisos, archivos y búsqueda por cédula |
| `apps/usuarios`     | Usuarios con sus teléfonos, correos, páginas web y claves |
| `apps/proveedores`  | Proveedores con sus contactos, imagen y catálogo de servicios |
| `apps/catalogos`    | Roles, departamentos, tipos de identificación, teléfono y correo, categorías de proveedores |
| `apps/geografia`    | Países, provincias, cantones y distritos |
| `apps/auditoria`    | Historial de cambios e inicios de sesión |
| `apps/dispositivos` | Equipos municipales: equipos con IP, MAC, líneas, IMEI y documentos; switches y puertos; edificios, marcas, modelos y catálogos de equipos |
| `apps/logs`         | Análisis de logs: importación de Sophos Firewall, del listado de Microclaudia y de las concesiones del DHCP; filtro estilo Wireshark, tablero, comparación, intrusos en la red, equipos sin agente y cruce con el inventario |
| `apps/correo`       | Correo institucional: la cuenta con que se envían los avisos, avisos al personal con adjuntos, y listas de correos de Google Workspace y Sophos Email comparadas con el personal |
| `apps/internet`     | Enlaces de internet: el servicio de cada proveedor con su red, máscara, gateway, broadcast y edificio, y sus archivos de configuración de red, infografías de red y notas |
| `apps/portatiles`   | Ubicación de portátiles: lectura de los mensajes SMS de la carpeta del módem, recorridos en el mapa y exportación a GeoJSON, KML y CSV |
| `frontend`          | La página web (se abre en `/app/`); licencias y reportes es solo pantallas, en `frontend/js/licencias.js` |
| `sql`               | Scripts de la base de datos de los siete módulos |

## Módulos

| Módulo | Estado | Rama de Git |
|--------|--------|-------------|
| 1. Usuarios y proveedores | incluido | `modular` |
| 2. Equipos municipales y switches | incluido | `modulo-equipos`, unida a `modular` |
| 3. Análisis de logs | incluido | `modulo-logs`, unida a `modular` |
| 4. Correo institucional | incluido | `modulo-correo`, unida a `modular` |
| 5. Licencias y reportes | incluido | `modulo-licencias`, unida a `modular` |
| 6. Enlaces de internet | incluido | `modulo-internet`, unida a `modular` |
| 7. Ubicación de portátiles | incluido | `modulo-portatiles`, unida a `modular` |

Los ajustes que se hicieron después a los módulos 1 y 2 están en `modular`,
cada uno en su propio commit: «Módulo 1: menú sin Nuevo usuario ni Nuevo
proveedor» y «Módulo 2: menú con Equipo y puertos, sin Nuevo equipo, y
marcas ordenadas por marca». Para crear un usuario, un proveedor o un equipo
está el botón «Nuevo…» de su lista. El instalador pone esos ajustes también
cuando se instala el módulo 1, el 2 o los que siguen.

Al entrar, la página muestra el menú de módulos. Los de análisis de logs,
correo institucional y licencias y reportes son solo para administradores:
los demás usuarios no los ven en el menú y la API les responde que no
tienen permiso.

Con el módulo de análisis de logs vuelve la pestaña «En la red» de cada
equipo, que ven los administradores y muestra lo que el equipo tiene en el
DHCP, en Microclaudia y en los logs de Sophos. Las funciones para exportar a CSV vuelven a estar en `logs_ui.js`, así que
`frontend/js/csv.js` ya no se usa y se quita.

El correo institucional envía los avisos con la cuenta que se configura en
Correo institucional → Configuración: servidor de correo, puerto, usuario y
clave. La clave se guarda cifrada con `SECRET_KEY` de `settings.py` y nunca
sale por la API. Si se cambia `SECRET_KEY`, la clave guardada ya no se puede
leer y hay que volver a escribirla. Como el sistema completo usa la misma
base, también usa la misma cuenta: para que la clave sirva en los dos, los
dos `settings.py` deben tener la misma `SECRET_KEY`. Los avisos se envían de
a lotes de 20 correos, uno por persona, y queda el resultado de cada envío.

Licencias y reportes junta lo de los otros módulos para revisar las
licencias, con su resumen, exportar a CSV e imprimir:

- Microclaudia: computadoras y servidores activos sin el agente, equipos
  dados de baja que todavía ocupan licencia, agentes que no coinciden con
  ningún equipo registrado y agentes que no se conectan hace tiempo. Usa el
  último listado de Microclaudia importado en Análisis de logs.
- Google Workspace: las cuentas de la última lista importada comparadas con
  el personal: a quién le falta el correo, cuentas activas de personal
  retirado y cuentas sin uso.
- Sophos Email: las cuentas protegidas, cada una ocupa una licencia,
  comparadas con el personal y con las cuentas de Google: correos sin
  licencia y licencias que se pueden liberar.

Las listas de correos se importan desde esa misma pantalla o desde Correo
institucional → Comparar correos.

No tiene tablas propias: usa las rutas `/api/logs/licencias/` y
`/api/correo/licencias/`, que vienen con los módulos 3 y 4.

Enlaces de internet registra cada servicio de internet de la
municipalidad: la identificación interna (la pone el sistema), la
identificación del servicio y la del suscriptor, el proveedor, la red con la
barra y el prefijo (por ejemplo `200.10.20.8/29`), la máscara, el gateway, el
broadcast, el edificio y la ubicación dentro de él. Al escribir la red, la
página calcula la máscara y el broadcast y sugiere como gateway la primera
dirección para equipos; todo se puede cambiar, y la API y la base revisan
que coincida con la red. Cada enlace tiene sus archivos de configuración de
red, infografías de red y notas, con vista previa como los documentos de los
equipos. En la lista, al buscar una dirección IP se ve de qué enlace es. Lo
consultan todos los usuarios; lo cambian los administradores.

Ubicación de portátiles muestra en el mapa dónde están las portátiles. Cada
portátil envía su ubicación por SMS al módem del servidor, y smstools deja
cada mensaje como un archivo de texto en `/var/spool/sms/incoming`. El
sistema lee esa carpeta: ordena los archivos por fecha, como `ls -lt`, del
más viejo al más nuevo, lee cada mensaje nuevo y lo guarda en la tabla
`smss`. No mueve ni borra los archivos. De cada mensaje toma:

- el número de celular con el código de país (`From`), separado en
  `cod_pais` y `num_celular`
- la fecha y hora de envío (`Sent`) y de recibido (`Received`)
- el IMEI (`IMEI`). Ojo: el IMEI y el IMSI del encabezado son los del módem
  que recibió el mensaje, no los de la portátil
- el nombre de la portátil, que es la línea antes de las coordenadas
- las coordenadas GPS como vienen, por ejemplo `10.0741820, -84.3109640`,
  y además separadas en latitud y longitud para el mapa
- el texto que venga después de las coordenadas

Cada mensaje se vincula solo con su equipo de Equipos municipales
(`id_equipo`): primero por el número de su línea móvil y, si no, por el
nombre del equipo. Las portátiles que no están registradas igual se ven en
el mapa, como «Sin registrar».

La carpeta se configura en Ubicación de portátiles → Lectura de mensajes.
Si los mensajes llegan a otro servidor, por ejemplo LD12-SRV-02, esa carpeta
se monta en este servidor, por NFS o sshfs, de solo lectura, y en la
configuración va la ruta donde quedó montada. El usuario con que corre el
sistema debe poder leer la carpeta y sus archivos. Los mensajes nuevos se
leen solos cada minuto con `python manage.py leer_sms`, que el instalador
deja programado con `gestion-municipal-sms.timer`, y también con el botón
«Leer ahora». Los archivos que no se pueden leer quedan en una lista con el
motivo, y no se vuelven a intentar hasta que se pida «Volver a leer».

En «Recorridos» se elige una portátil, o todas, y un rango de fecha y hora,
y el mapa dibuja sus puntos en orden cronológico, unidos por una línea, con
el primero y el último marcados y un color para cada portátil. Cada punto abre en Google Maps, y el
recorrido de una portátil también. Lo que se ve se exporta a GeoJSON o KML,
que se abren en QGIS o Google Earth, y a CSV. El mapa es de OpenStreetMap.
La biblioteca Leaflet se carga de este mismo servidor si se bajó con
`python manage.py descargar_leaflet`, que el instalador ejecuta; si no, de
internet, de `unpkg.com`. La copia queda en `frontend/vendor`, que no va a
Git. Sin internet la página muestra la lista de puntos con sus enlaces a
Google Maps, sin el mapa. Lo consultan todos los usuarios; la carpeta, el botón «Leer ahora», la
lista de errores y el historial son de los administradores.

La migración desde el modelo de datos anterior (`00_cambio_de_modelo.sql` y
`migrarDispositivos.sql`) se queda en la rama `main`: se usa una sola vez y
la base del servidor ya la tiene.

## Base de datos

Usa la misma base `gestion_redes` que el sistema completo y crea lo de
los siete módulos: 53 tablas, 273 procedimientos, 6 funciones y 231
disparadores. El módulo de licencias no agrega nada a la base.

El módulo de enlaces de internet agrega la tabla `internet_servicios` y
guarda sus archivos en la misma tabla `archivos` de los equipos, que ahora
tiene la columna `origen` (`EQUIPO` o `INTERNET`) como parte de su llave
primaria. En una base que ya tiene equipos, `creacionDispositivo.sql` agrega
esa columna y marca los archivos que había como `EQUIPO`, sin perder
ninguno. Que el equipo o el enlace de cada archivo exista y que sus
archivos se borren con él ya no lo hace la llave foránea con `equipos`, sino
disparadores.

El sistema completo puede seguir usando la misma base después de instalar
el módulo 6: lo que guarda en `archivos` queda como `EQUIPO`, y los
procedimientos `sp_archivos_*` de este sistema, con los mismos parámetros,
solo traen los archivos de los equipos. Lo que no se debe hacer es volver a
ejecutar los scripts de la base del sistema completo sobre esa base: sus
`sp_archivos_*` no conocen la columna `origen` y en la ficha de un equipo
podrían aparecer los archivos del enlace de internet que tenga el mismo
número. Si pasa, basta con ejecutar otra vez `reinstalar_base.sh` de este
sistema.

El módulo de ubicación de portátiles agrega tres tablas: `smss`, con los
mensajes leídos, `smss_configuracion`, con la carpeta y el resultado de la
última lectura, y `smss_errores`, con los archivos que no se pudieron leer.
Además de las columnas pedidas, `smss` guarda la latitud y la longitud por
separado para el mapa, el texto del mensaje, el nombre y la fecha del
archivo, para no leer dos veces el mismo. `id_equipo` es llave foránea a
`equipos`: si se borra el equipo, el mensaje queda sin vincular.

```bash
cd sql
bash reinstalar_base.sh               # crea o actualiza; conserva los datos y saca un respaldo antes
bash reinstalar_base.sh --revisar     # solo revisa
bash reinstalar_base.sh --desde-cero  # BORRA la base gestion_redes completa y la crea vacía
```

Orden de los scripts (lo sigue `reinstalar_base.sh`):

1. `instalacion/01_estructura.sql`, `02_procedimientos.sql` y `03_datos.sql`: usuarios y proveedores
2. `dispositivos/creacionDispositivo.sql`, `procedimientosDispositivos.sql` e `insercionDispositivos.sql`: equipos municipales
3. `logs/creacionLogs.sql`, `procedimientosLogs.sql` e `insercionLogs.sql`: análisis de logs
4. `correo/creacionCorreo.sql` y `procedimientosCorreo.sql`: correo institucional
5. `internet/creacionInternet.sql`, `procedimientosInternet.sql` e `insercionInternet.sql`: enlaces de internet
6. `portatiles/creacionPortatiles.sql`, `procedimientosPortatiles.sql` e `insercionPortatiles.sql`: ubicación de portátiles

Datos de ejemplo, opcionales: `mariadb -u admin_db -p < sql/pruebas/poblarDatosEjemplo.sql`.
Trae 17 departamentos, 17 funcionarios, 7 proveedores, 53 equipos, 38
puertos de switches, 5 enlaces de internet y 24 mensajes SMS con la
ubicación de 3 portátiles. Los quita `sql/pruebas/borrarDatosEjemplo.sql`.

Mensajes SMS de ejemplo, opcionales: la carpeta `sql/pruebas/sms_ejemplo`
tiene 7 archivos con el formato de smstools, inventados: 6 con el recorrido
de una portátil y 1 sin coordenadas, que queda en la lista de errores. Para
probar la lectura sin módem, ponga esa carpeta en Lectura de mensajes y
presione «Leer ahora». Los mensajes que se lean de ahí también los quita
`borrarDatosEjemplo.sql`.

Datos de prueba del DHCP, opcionales: `sql/pruebas/cargaPruebaEquipos.sql`
registra la mitad de los equipos de la lista del DHCP del 26/10/2026, para
que en «Intrusos en la red» se vean equipos registrados y sin registrar.
Los quita `sql/pruebas/borrarPruebaEquipos.sql`.

Los logs y el correo no traen datos de ejemplo: los logs se importan desde
la página, en Análisis de logs → Importar, y las listas de correos en
Correo institucional → Comparar correos.

## Instalación

```bash
cd ~/repo_muni/backend
source <carpeta del entorno de Python>/bin/activate   # el mismo del sistema completo sirve
pip install -r requirements.txt                       # solo si es un entorno nuevo
cd sql && bash reinstalar_base.sh && cd ..
python manage.py inicializar --usuario admin          # solo si la base no tiene usuarios
python manage.py runserver 0.0.0.0:8002
python manage.py leer_sms                             # lee los mensajes SMS nuevos; el instalador lo programa cada minuto
python manage.py descargar_leaflet                    # deja Leaflet en este servidor para que el mapa cargue más rápido
```

La página queda en `http://<servidor>:8002/app/` y la documentación de la
API en `http://<servidor>:8002/api/docs/`. Se usa el puerto 8002 para que
pueda correr al mismo tiempo que el sistema completo, que usa el 8001.

La conexión a la base está en `muni_backend/settings.py`, en `DATABASES`:
el nombre de la base debe ser `gestion_redes`. Los documentos de los
equipos, los archivos de los enlaces de internet y los adjuntos de los
avisos se guardan en la carpeta de `MEDIA_ROOT`. Los tamaños máximos están
en el mismo archivo: `MUNI_MAX_MB_DOCUMENTO_RED` para los documentos de los
equipos y los archivos de los enlaces,
`MUNI_MAX_MB_LOG` para cada archivo de logs que se importa,
`MUNI_MAX_EXPORTAR_LOGS` para los eventos que se exportan a CSV de una vez
y `MUNI_MAX_MB_CORREO` para el total de los adjuntos de un aviso.

Para enviar avisos, el servidor debe poder conectarse al servidor de correo
de la cuenta, por ejemplo `smtp.gmail.com` en el puerto 587.

Sin el instalador, la lectura automática de los mensajes SMS se programa
con cron, con el mismo usuario que corre el sistema:

```bash
* * * * * cd ~/repo_muni/backend && <carpeta del entorno de Python>/bin/python manage.py leer_sms >/dev/null 2>&1
```

Para ver el mapa, la computadora que abre la página necesita internet: el
fondo del mapa viene de OpenStreetMap. Sin el instalador, ejecute una vez
`python manage.py descargar_leaflet` para que Leaflet se cargue de este
servidor y no de `unpkg.com`.

## API

Todas las rutas piden sesión: `POST /api/usuarios/login/` devuelve el token,
que se envía como `Authorization: Bearer <token>`.

Usuarios y proveedores:

- `/api/usuarios/` con `<id>/telefonos/`, `<id>/correos/`, `<id>/paginas-webs/` y `<id>/historial-claves/`
- `/api/proveedores/` con los mismos contactos, `<id>/imagen/` y `<id>/catalogo/`
- `/api/catalogos/<catálogo>/`
- `/api/geografia/paises/`, `provincias/`, `cantones/` y `distritos/`
- `/api/auditoria/`
- `/api/consultas/cedula/<número>/`

Equipos municipales:

- `/api/dispositivos/` con `<id>/ips/`, `<id>/macs/`, `<id>/moviles/`, `<id>/imeis/`, `<id>/documentos/` y `<id>/historial/`
- `/api/dispositivos/switches/`, `<id>/puertos/` y `<id>/conexiones/`
- `/api/dispositivos/tipos/`, `marcas/`, `modelos/`, `edificios/`, `sistemas-operativos/`,
  `procesadores/`, `firmwares/`, `estados/`, `roles/`, `herramientas/`, `tipos-documentos/` y `categorias/`

Análisis de logs (solo administradores):

- `/api/logs/importaciones/` con `sophos/`, `microclaudia/` y `dhcp/` para importar, y `<id>/`
- `/api/logs/eventos/` con `tablero/`, `top/`, `exportar/` y `<id>/`
- `/api/logs/filtro/`, `campos/`, `comparar/` e `inventario/`
- `/api/logs/agentes/`, `cobertura/`, `intrusos/`, `licencias/` y `equipos/<id>/`
- `/api/logs/mapeo/` y `mapeo/<programa>/<campo>/`

Correo institucional (solo administradores):

- `/api/correo/configuracion/` y `configuracion/prueba/`
- `/api/correo/personal/`
- `/api/correo/envios/` con `prueba/`, y `<id>/` con `enviar/`, `reintentar/`, `cancelar/` y `adjuntos/<n>/`
- `/api/correo/listas/` y `listas/<id>/`
- `/api/correo/licencias/`

Enlaces de internet (consultar: todos; cambios e historial: administradores):

- `/api/internet/enlaces/` con los filtros `id_proveedor`, `id_predio` y `buscar` (texto o una dirección IP)
- `/api/internet/enlaces/<id>/` con `historial/`, y `archivos/` con `<n>/`, `<n>/archivo/` y `<n>/vista-previa/`

Ubicación de portátiles (consultar: todos; carpeta, lectura y errores: administradores):

- `/api/portatiles/portatiles/` con la última ubicación de cada portátil, y el filtro `buscar`
- `/api/portatiles/mensajes/` en orden cronológico, con los filtros `nom_equipo` (sin él, todas las portátiles), `id_equipo`, `desde`, `hasta` y `limite`
- `/api/portatiles/mensajes/<id>/` y `mensajes/exportar/?formato=geojson`, `kml` o `csv`, con los mismos filtros
- `/api/portatiles/configuracion/` (GET y PUT) y `configuracion/probar/`
- `/api/portatiles/leer/` (POST) lee ahora los mensajes nuevos
- `/api/portatiles/errores/`; con DELETE en `errores/` o en `errores/<archivo>/` se vuelven a leer
