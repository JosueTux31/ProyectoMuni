-- =====================================================================
--  insercionInternet.sql - módulo de enlaces de internet
--  gestion_redes (MariaDB 10.3 o superior)
-- ---------------------------------------------------------------------
--  Paso 3 de 3. Tipos de archivo de los enlaces en la tabla catálogo
--  tipo_archivos: CONFIGURACIÓN y NOTA ya vienen con el módulo de equipos;
--  aquí se agrega INFOGRAFÍA DE RED. Se busca por nombre y solo se agrega
--  si falta (no cambia los que usted haya modificado).
--
--  Orden de instalación (después de los scripts de equipos; los ejecuta
--  reinstalar_base.sh en orden):
--     1. creacionInternet.sql         tablas
--     2. procedimientosInternet.sql   funciones, procedimientos y disparadores
--     3. insercionInternet.sql        datos iniciales del catálogo
--  Se pueden ejecutar más de una vez sin duplicar ni borrar nada.
-- =====================================================================

USE gestion_redes;

-- El archivo está en UTF-8 y la conexión usa la misma intercalación
-- (collation) que la base, con el programa que sea que lo ejecute: así
-- las tildes se guardan bien y nada mezcla intercalaciones distintas.
SET NAMES utf8mb4;
SET collation_connection = @@collation_database;

-- La carga inicial no se registra en la auditoría
SET @muni_sin_auditoria = 1;

-- Tabla tipo_archivos: los tres tipos de archivo de un enlace de internet
INSERT INTO tipo_archivos (tipo_arch, descripcion)
    SELECT 5, 'CONFIGURACIÓN' FROM DUAL
     WHERE NOT EXISTS (SELECT 1 FROM tipo_archivos WHERE tipo_arch = 5 OR descripcion = 'CONFIGURACIÓN');
INSERT INTO tipo_archivos (descripcion)
    SELECT 'INFOGRAFÍA DE RED' FROM DUAL
     WHERE NOT EXISTS (SELECT 1 FROM tipo_archivos WHERE descripcion = 'INFOGRAFÍA DE RED');
INSERT INTO tipo_archivos (tipo_arch, descripcion)
    SELECT 7, 'NOTA' FROM DUAL
     WHERE NOT EXISTS (SELECT 1 FROM tipo_archivos WHERE tipo_arch = 7 OR descripcion = 'NOTA');

SET @muni_sin_auditoria = 0;

-- =====================================================================
-- Ejemplo de uso (no se ejecuta):
-- CALL sp_internet_servicios_insertar('SRV-0001', 5, 'CLI-9988', '200.10.20.8/29',
--      '255.255.255.248', '200.10.20.9', '200.10.20.15', 1, 'CUARTO DE TELECOMUNICACIONES', @id);
-- CALL sp_internet_archivos_insertar(@id, 5, 'internet/1/configuracion-router.txt', @linea);
-- CALL sp_internet_servicios_obtener(@id);
-- CALL sp_internet_servicios_listar(NULL, NULL, '200.10.20.10');
-- CALL sp_internet_archivos_listar(@id, NULL);
-- SELECT fn_internet_red_error('200.10.20.8/29', '255.255.255.248', '200.10.20.9', NULL);
-- =====================================================================
