-- =====================================================================
--  insercionPortatiles.sql - módulo de ubicación de portátiles
--  gestion_redes (MariaDB 10.3 o superior)
-- ---------------------------------------------------------------------
--  Paso 3 de 3. La configuración inicial de la lectura de mensajes SMS:
--  la carpeta /var/spool/sms/incoming, con lectura automática. Solo se
--  agrega si falta: no cambia la ruta que usted haya configurado.
--
--  Orden de instalación (después de los scripts de equipos; los ejecuta
--  reinstalar_base.sh en orden):
--     1. creacionPortatiles.sql         tablas
--     2. procedimientosPortatiles.sql   funciones, procedimientos y disparadores
--     3. insercionPortatiles.sql        la configuración inicial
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

-- Tabla smss_configuracion: una sola fila
INSERT INTO smss_configuracion (id, ruta, lectura_automatica)
    SELECT 1, '/var/spool/sms/incoming', 1 FROM DUAL
     WHERE NOT EXISTS (SELECT 1 FROM smss_configuracion WHERE id = 1);

SET @muni_sin_auditoria = 0;

SELECT '***********************************************************************************************' AS ''
 UNION ALL SELECT CONCAT('¡Los mensajes SMS se leen de ', (SELECT ruta FROM smss_configuracion WHERE id = 1), '!')
 UNION ALL SELECT '***********************************************************************************************';

-- =====================================================================
-- Ejemplo de uso (no se ejecuta):
-- CALL sp_smss_configuracion_obtener();
-- CALL sp_smss_configuracion_actualizar('/var/spool/sms/incoming', TRUE);
-- =====================================================================
