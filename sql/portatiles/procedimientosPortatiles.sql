-- =====================================================================
--  procedimientosPortatiles.sql - módulo de ubicación de portátiles
--  gestion_redes (MariaDB 10.3 o superior)
-- ---------------------------------------------------------------------
--  Paso 2 de 3. Contiene:
--    - 1 función (fn_smss_id_equipo: la portátil registrada que envió el
--      mensaje, por el número de su línea o por su nombre en la red)
--    - 12 procedimientos almacenados. Convención: sp_<tabla>_<acción>
--        configuración  _obtener, _actualizar y la última lectura
--        mensajes       _insertar (uno por archivo), _conocidos (los que
--                       ya se leyeron), _vincular, _listar, _obtener y
--                       _portatiles (la última ubicación de cada una)
--        errores        _registrar, _listar y _borrar (para volver a
--                       leer esos archivos)
--      Si no encuentran el registro: SIGNAL SQLSTATE '45000' con mensaje.
--    - 5 disparadores: mayúsculas y datos válidos de cada mensaje, ruta
--      válida, y auditoría de los cambios a la configuración. Los
--      mensajes no van a la auditoría uno por uno: los lee el sistema.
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

DELIMITER $$

-- =====================================================================
-- 0. FUNCIONES
-- =====================================================================

-- La portátil registrada en equipos que envió un mensaje, o NULL:
--   1. la que tiene ese número en sus líneas (num_moviles), con o sin el
--      código de país y sin importar guiones o espacios;
--   2. si no, la que tiene ese nombre en la red (nombre_equipo).
-- Si hay varias, la activa y después la de código menor.
CREATE OR REPLACE FUNCTION fn_smss_id_equipo(
    p_cod_pais    VARCHAR(4),
    p_num_celular VARCHAR(20),
    p_nom_equipo  VARCHAR(100)
) RETURNS INT
READS SQL DATA
BEGIN
    DECLARE v_id INT;

    SELECT n.id INTO v_id
      FROM num_moviles n
      JOIN equipos e ON e.id = n.id
     WHERE REGEXP_REPLACE(n.num_movil, '[^0-9]', '') IN (p_num_celular, CONCAT(COALESCE(p_cod_pais, ''), p_num_celular))
     ORDER BY (e.id_estado = 2) DESC, e.id
     LIMIT 1;

    IF v_id IS NULL AND COALESCE(p_nom_equipo, '') <> '' THEN
        SELECT e.id INTO v_id
          FROM equipos e
         WHERE e.nombre_equipo = p_nom_equipo
         ORDER BY (e.id_estado = 2) DESC, e.id
         LIMIT 1;
    END IF;

    RETURN v_id;
END$$

-- =====================================================================
-- 1. CONFIGURACIÓN DE LA LECTURA
-- =====================================================================

-- La carpeta, la lectura automática, la última lectura y cuántos
-- mensajes y archivos con problemas hay
CREATE OR REPLACE PROCEDURE sp_smss_configuracion_obtener()
BEGIN
    SELECT c.ruta, c.lectura_automatica, c.ultima_lectura, c.ultima_lectura_archivos,
           c.ultima_lectura_nuevos, c.ultima_lectura_error, c.actualizado_en,
           (SELECT COUNT(*) FROM smss) AS cantidad_mensajes,
           (SELECT COUNT(DISTINCT nom_equipo) FROM smss) AS cantidad_portatiles,
           (SELECT MAX(fecha_hora_envio) FROM smss) AS ultimo_mensaje,
           (SELECT COUNT(*) FROM smss_errores) AS cantidad_errores
      FROM smss_configuracion c
     WHERE c.id = 1;
END$$

CREATE OR REPLACE PROCEDURE sp_smss_configuracion_actualizar(
    IN p_ruta               VARCHAR(255),
    IN p_lectura_automatica BOOLEAN
)
BEGIN
    IF NOT EXISTS (SELECT 1 FROM smss_configuracion WHERE id = 1) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La configuración de los mensajes no existe: ejecute insercionPortatiles.sql.';
    END IF;
    UPDATE smss_configuracion
       SET ruta = p_ruta, lectura_automatica = COALESCE(p_lectura_automatica, lectura_automatica),
           actualizado_en = CURRENT_TIMESTAMP
     WHERE id = 1;
END$$

-- Cómo fue la última lectura de la carpeta (no va a la auditoría)
CREATE OR REPLACE PROCEDURE sp_smss_lectura_registrar(
    IN p_archivos INT,
    IN p_nuevos   INT,
    IN p_error    VARCHAR(255)
)
BEGIN
    UPDATE smss_configuracion
       SET ultima_lectura = NOW(), ultima_lectura_archivos = p_archivos,
           ultima_lectura_nuevos = p_nuevos, ultima_lectura_error = LEFT(p_error, 255)
     WHERE id = 1;
END$$

-- =====================================================================
-- 2. MENSAJES
-- =====================================================================

-- Los archivos que ya se leyeron (o que no se pudieron leer) desde una
-- fecha: el lector salta esos. p_desde = la fecha del archivo más viejo
-- que hay en la carpeta.
CREATE OR REPLACE PROCEDURE sp_smss_conocidos(IN p_desde DATETIME)
BEGIN
    SELECT archivo FROM smss WHERE p_desde IS NULL OR fecha_archivo >= p_desde OR fecha_archivo IS NULL
    UNION
    SELECT archivo FROM smss_errores WHERE p_desde IS NULL OR fecha_archivo >= p_desde OR fecha_archivo IS NULL;
END$$

-- Guarda un mensaje leído de la carpeta. Si ese archivo ya se había
-- leído no hace nada y p_id queda en NULL. La portátil se vincula sola
-- con la tabla equipos (fn_smss_id_equipo).
CREATE OR REPLACE PROCEDURE sp_smss_insertar(
    IN  p_archivo             VARCHAR(255),
    IN  p_fecha_archivo       DATETIME,
    IN  p_cod_pais            VARCHAR(4),
    IN  p_num_celular         VARCHAR(20),
    IN  p_fecha_hora_envio    DATETIME,
    IN  p_fecha_hora_recibido DATETIME,
    IN  p_imei                VARCHAR(20),
    IN  p_nom_equipo          VARCHAR(100),
    IN  p_coordenadas_gps     VARCHAR(60),
    IN  p_latitud             DECIMAL(10,7),
    IN  p_longitud            DECIMAL(10,7),
    IN  p_mensaje             VARCHAR(500),
    IN  p_texto               VARCHAR(1000),
    OUT p_id                  INT
)
BEGIN
    SET p_id = NULL;
    IF NOT EXISTS (SELECT 1 FROM smss WHERE archivo = p_archivo) THEN
        INSERT INTO smss (cod_pais, num_celular, fecha_hora_envio, fecha_hora_recibido, imei, id_equipo,
                          nom_equipo, coordenadas_gps, latitud, longitud, mensaje, texto, archivo, fecha_archivo)
        VALUES (p_cod_pais, p_num_celular, p_fecha_hora_envio, p_fecha_hora_recibido, p_imei,
                fn_smss_id_equipo(p_cod_pais, p_num_celular, UPPER(TRIM(p_nom_equipo))),
                p_nom_equipo, p_coordenadas_gps, p_latitud, p_longitud, p_mensaje, p_texto, p_archivo, p_fecha_archivo);
        SET p_id = LAST_INSERT_ID();
        -- Si antes no se pudo leer, ya no es un error
        DELETE FROM smss_errores WHERE archivo = p_archivo;
    END IF;
END$$

-- Vincula con la tabla equipos los mensajes de portátiles que se
-- registraron después (o a las que se les agregó la línea). Devuelve
-- cuántos quedaron vinculados.
CREATE OR REPLACE PROCEDURE sp_smss_vincular()
BEGIN
    -- Se busca la portátil una vez por cada número y nombre distintos
    UPDATE smss s
      JOIN (SELECT d.cod_pais, d.num_celular, d.nom_equipo,
                   fn_smss_id_equipo(d.cod_pais, d.num_celular, d.nom_equipo) AS id_equipo
              FROM (SELECT DISTINCT cod_pais, num_celular, nom_equipo FROM smss WHERE id_equipo IS NULL) d) v
        ON s.cod_pais <=> v.cod_pais AND s.num_celular = v.num_celular AND s.nom_equipo = v.nom_equipo
       SET s.id_equipo = v.id_equipo
     WHERE s.id_equipo IS NULL AND v.id_equipo IS NOT NULL;
    SELECT ROW_COUNT() AS vinculados;
END$$

-- Los mensajes en orden cronológico (por la fecha y hora de envío).
-- Filtros opcionales (NULL = todos): la portátil (por su nombre o por el
-- equipo registrado), y el rango de fecha y hora. p_limite: los más
-- recientes del rango (NULL = 5000).
CREATE OR REPLACE PROCEDURE sp_smss_listar(
    IN p_nom_equipo VARCHAR(100),
    IN p_id_equipo  INT,
    IN p_desde      DATETIME,
    IN p_hasta      DATETIME,
    IN p_limite     INT
)
BEGIN
    DECLARE v_limite INT DEFAULT COALESCE(p_limite, 5000);
    SELECT x.* FROM (
        SELECT s.id, s.cod_pais, s.num_celular, s.fecha_hora_envio, s.fecha_hora_recibido, s.imei,
               s.id_equipo, e.nombre_equipo, e.serie, e.placa_equipo,
               CONCAT_WS(' ', t.descripcion, m.descripcion, mo.descripcion) AS equipo,
               s.nom_equipo, s.coordenadas_gps, s.latitud, s.longitud, s.mensaje, s.archivo, s.fecha_archivo, s.creado_en
          FROM smss s
          LEFT JOIN equipos e       ON e.id = s.id_equipo
          LEFT JOIN tipo_equipos t  ON t.tipo_equipo = e.tipo_equipo
          LEFT JOIN marcas m        ON m.id_marca = e.id_marca
          LEFT JOIN modelos mo      ON mo.id_modelo = e.id_modelo
         WHERE (p_nom_equipo IS NULL OR s.nom_equipo = p_nom_equipo)
           AND (p_id_equipo IS NULL OR s.id_equipo = p_id_equipo)
           AND (p_desde IS NULL OR s.fecha_hora_envio >= p_desde)
           AND (p_hasta IS NULL OR s.fecha_hora_envio <= p_hasta)
         ORDER BY s.fecha_hora_envio DESC, s.id DESC
         LIMIT v_limite
    ) x
    ORDER BY x.fecha_hora_envio, x.id;
END$$

CREATE OR REPLACE PROCEDURE sp_smss_obtener(IN p_id INT)
BEGIN
    IF NOT EXISTS (SELECT 1 FROM smss WHERE id = p_id) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'El mensaje no existe.';
    END IF;
    SELECT s.id, s.cod_pais, s.num_celular, s.fecha_hora_envio, s.fecha_hora_recibido, s.imei,
           s.id_equipo, e.nombre_equipo, e.serie, e.placa_equipo,
           CONCAT_WS(' ', t.descripcion, m.descripcion, mo.descripcion) AS equipo,
           s.nom_equipo, s.coordenadas_gps, s.latitud, s.longitud, s.mensaje, s.texto,
           s.archivo, s.fecha_archivo, s.creado_en
      FROM smss s
      LEFT JOIN equipos e       ON e.id = s.id_equipo
      LEFT JOIN tipo_equipos t  ON t.tipo_equipo = e.tipo_equipo
      LEFT JOIN marcas m        ON m.id_marca = e.id_marca
      LEFT JOIN modelos mo      ON mo.id_modelo = e.id_modelo
     WHERE s.id = p_id;
END$$

-- Cada portátil con su última ubicación, cuántos mensajes tiene y el
-- primero y el último. p_buscar (opcional): parte del nombre, del número
-- o del equipo registrado.
CREATE OR REPLACE PROCEDURE sp_smss_portatiles(IN p_buscar VARCHAR(100))
BEGIN
    SELECT u.nom_equipo, u.cantidad, u.primer_mensaje, u.fecha_hora_envio AS ultimo_mensaje,
           u.fecha_hora_recibido AS ultimo_recibido, u.cod_pais, u.num_celular, u.imei,
           u.coordenadas_gps, u.latitud, u.longitud, u.mensaje,
           u.id_equipo, e.nombre_equipo, e.serie, e.placa_equipo,
           CONCAT_WS(' ', t.descripcion, m.descripcion, mo.descripcion) AS equipo
      FROM (SELECT s.*,
                   COUNT(*) OVER (PARTITION BY s.nom_equipo) AS cantidad,
                   MIN(s.fecha_hora_envio) OVER (PARTITION BY s.nom_equipo) AS primer_mensaje,
                   ROW_NUMBER() OVER (PARTITION BY s.nom_equipo ORDER BY s.fecha_hora_envio DESC, s.id DESC) AS orden
              FROM smss s) u
      LEFT JOIN equipos e       ON e.id = u.id_equipo
      LEFT JOIN tipo_equipos t  ON t.tipo_equipo = e.tipo_equipo
      LEFT JOIN marcas m        ON m.id_marca = e.id_marca
      LEFT JOIN modelos mo      ON mo.id_modelo = e.id_modelo
     WHERE u.orden = 1
       AND (p_buscar IS NULL OR p_buscar = ''
            OR u.nom_equipo LIKE CONCAT('%', p_buscar, '%')
            OR u.num_celular LIKE CONCAT('%', p_buscar, '%')
            OR CONCAT(COALESCE(u.cod_pais, ''), u.num_celular) LIKE CONCAT('%', p_buscar, '%')
            OR e.nombre_equipo LIKE CONCAT('%', p_buscar, '%')
            OR e.serie LIKE CONCAT('%', p_buscar, '%')
            OR e.placa_equipo LIKE CONCAT('%', p_buscar, '%'))
     ORDER BY u.nom_equipo;
END$$

-- =====================================================================
-- 3. ARCHIVOS QUE NO SE PUDIERON LEER
-- =====================================================================

CREATE OR REPLACE PROCEDURE sp_smss_errores_registrar(
    IN p_archivo       VARCHAR(255),
    IN p_fecha_archivo DATETIME,
    IN p_motivo        VARCHAR(255)
)
BEGIN
    INSERT INTO smss_errores (archivo, fecha_archivo, motivo)
    VALUES (p_archivo, p_fecha_archivo, LEFT(p_motivo, 255))
    ON DUPLICATE KEY UPDATE fecha_archivo = VALUES(fecha_archivo), motivo = VALUES(motivo);
END$$

CREATE OR REPLACE PROCEDURE sp_smss_errores_listar()
BEGIN
    SELECT archivo, fecha_archivo, motivo, creado_en
      FROM smss_errores
     ORDER BY fecha_archivo DESC, archivo;
END$$

-- Quita archivos de la lista de errores para que se vuelvan a leer.
-- p_archivo = NULL: todos. Devuelve cuántos se quitaron.
CREATE OR REPLACE PROCEDURE sp_smss_errores_borrar(IN p_archivo VARCHAR(255))
BEGIN
    DELETE FROM smss_errores WHERE p_archivo IS NULL OR archivo = p_archivo;
    SELECT ROW_COUNT() AS borrados;
END$$

-- =====================================================================
-- 4. DISPARADORES: MAYÚSCULAS Y DATOS VÁLIDOS
-- =====================================================================

-- -------------------------------------------------------------------- smss
DROP TRIGGER IF EXISTS trg_mayus_smss_ins$$
CREATE TRIGGER trg_mayus_smss_ins BEFORE INSERT ON smss FOR EACH ROW
BEGIN
    SET NEW.nom_equipo = UPPER(TRIM(NEW.nom_equipo)),
        NEW.cod_pais = NULLIF(REGEXP_REPLACE(NEW.cod_pais, '[^0-9]', ''), ''),
        NEW.num_celular = REGEXP_REPLACE(NEW.num_celular, '[^0-9]', ''),
        NEW.imei = NULLIF(TRIM(NEW.imei), ''),
        NEW.coordenadas_gps = TRIM(NEW.coordenadas_gps),
        NEW.mensaje = NULLIF(TRIM(NEW.mensaje), '');
END$$

DROP TRIGGER IF EXISTS trg_valida_smss_ins$$
CREATE TRIGGER trg_valida_smss_ins BEFORE INSERT ON smss FOR EACH ROW FOLLOWS trg_mayus_smss_ins
BEGIN
    IF NEW.nom_equipo = '' THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'El mensaje no trae el nombre de la portátil.';
    END IF;
    IF NEW.num_celular = '' THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'El mensaje no trae el número celular.';
    END IF;
    IF NEW.latitud NOT BETWEEN -90 AND 90 OR NEW.longitud NOT BETWEEN -180 AND 180 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Las coordenadas GPS no son válidas: la latitud va de -90 a 90 y la longitud de -180 a 180.';
    END IF;
END$$

-- ------------------------------------------------------- smss_configuracion
DROP TRIGGER IF EXISTS trg_valida_smss_configuracion_ins$$
CREATE TRIGGER trg_valida_smss_configuracion_ins BEFORE INSERT ON smss_configuracion FOR EACH ROW
BEGIN
    SET NEW.ruta = TRIM(NEW.ruta);
    IF NEW.ruta NOT LIKE '/%' OR NEW.ruta LIKE '%/../%' OR NEW.ruta LIKE '%/..' THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La ruta debe ser una carpeta completa del servidor, por ejemplo /var/spool/sms/incoming.';
    END IF;
END$$

DROP TRIGGER IF EXISTS trg_valida_smss_configuracion_upd$$
CREATE TRIGGER trg_valida_smss_configuracion_upd BEFORE UPDATE ON smss_configuracion FOR EACH ROW
BEGIN
    SET NEW.ruta = TRIM(NEW.ruta);
    IF NEW.ruta NOT LIKE '/%' OR NEW.ruta LIKE '%/../%' OR NEW.ruta LIKE '%/..' THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La ruta debe ser una carpeta completa del servidor, por ejemplo /var/spool/sms/incoming.';
    END IF;
END$$

-- =====================================================================
-- 5. DISPARADORES: AUDITORÍA
-- =====================================================================

-- La configuración: solo cuando cambia la ruta o la lectura automática
-- (la última lectura cambia cada minuto y no va a la auditoría)
DROP TRIGGER IF EXISTS trg_aud_smss_configuracion_upd$$
CREATE TRIGGER trg_aud_smss_configuracion_upd AFTER UPDATE ON smss_configuracion FOR EACH ROW
BEGIN
    IF COALESCE(@muni_sin_auditoria, 0) = 0
       AND NOT (OLD.ruta <=> NEW.ruta AND OLD.lectura_automatica <=> NEW.lectura_automatica) THEN
        INSERT INTO aud_auditorias (id_usuario, nombre_usuario, ip, accion, tabla, llave, id_persona, descripcion, datos_antes, datos_despues)
        VALUES (@muni_usuario_id, @muni_usuario_nombre, @muni_ip, 'ACTUALIZAR', 'smss_configuracion',
                NEW.id, NULL, LEFT(CONCAT('LECTURA DE MENSAJES SMS · ', NEW.ruta), 255),
                JSON_OBJECT('ruta', OLD.ruta, 'lectura_automatica', OLD.lectura_automatica),
                JSON_OBJECT('ruta', NEW.ruta, 'lectura_automatica', NEW.lectura_automatica));
    END IF;
END$$

DELIMITER ;

-- =====================================================================
-- Ejemplo de uso (no se ejecuta):
-- CALL sp_smss_configuracion_actualizar('/var/spool/sms/incoming', TRUE);
-- CALL sp_smss_insertar('GSM1.ABC123', '2026-11-20 11:43:03', '506', '88200101',
--      '2026-11-20 12:42:52', '2026-11-20 11:43:03', '350000000000001', 'LAP-TI-01',
--      '10.0733, -84.3120', 10.0733, -84.3120, 'EN RUTA', NULL, @id);
-- CALL sp_smss_listar('LAP-TI-01', NULL, '2026-11-20 00:00', '2026-11-20 23:59:59', NULL);
-- CALL sp_smss_portatiles(NULL);
-- SELECT fn_smss_id_equipo('506', '88200101', 'LAP-TI-01');
-- =====================================================================
