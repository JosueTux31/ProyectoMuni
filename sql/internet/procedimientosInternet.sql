-- =====================================================================
--  procedimientosInternet.sql - módulo de enlaces de internet
--  gestion_redes (MariaDB 10.3 o superior)
-- ---------------------------------------------------------------------
--  Paso 2 de 3. Contiene:
--    - 1 función (fn_internet_red_error: revisa que la red, la máscara,
--      el gateway y el broadcast de un enlace coincidan)
--    - 11 procedimientos almacenados. Convención: sp_<tabla>_<acción>
--        _insertar   crea un registro (OUT con la llave generada)
--        _actualizar modifica por llave primaria
--        _eliminar   borra el registro (y los archivos del enlace)
--        _obtener    un registro por llave primaria
--        _listar     varios registros (filtros opcionales: NULL = todos)
--      Si no encuentran el registro: SIGNAL SQLSTATE '45000' con mensaje.
--      Los archivos de los enlaces están en la tabla archivos con
--      origen = 'INTERNET' (sp_internet_archivos_*).
--    - 10 disparadores: mayúsculas, red y proveedor válidos, que el
--      enlace de cada archivo exista (y que sus archivos se borren con
--      él), y auditoría de la tabla.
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

DELIMITER $$

-- =====================================================================
-- 0. FUNCIONES
-- =====================================================================

-- Revisa la red de un enlace (solo IPv4). Devuelve NULL si todo coincide o
-- el mensaje con lo que hay que corregir:
--   p_red        red con prefijo, la primera dirección: 200.10.20.8/29
--   p_mascara    la del prefijo: 255.255.255.248
--   p_gateway    opcional; dentro de la red, sin ser la de red ni la de
--                broadcast (en /31 cualquiera de las dos; en /32 va fuera)
--   p_broadcast  opcional; la última de la red (en /31 y /32 no hay)
CREATE OR REPLACE FUNCTION fn_internet_red_error(
    p_red       VARCHAR(18),
    p_mascara   VARCHAR(15),
    p_gateway   VARCHAR(15),
    p_broadcast VARCHAR(15)
) RETURNS VARCHAR(255)
DETERMINISTIC
BEGIN
    DECLARE v_ip        VARCHAR(15);
    DECLARE v_prefijo   INT;
    DECLARE v_mascara   BIGINT UNSIGNED;
    DECLARE v_red       BIGINT UNSIGNED;
    DECLARE v_broadcast BIGINT UNSIGNED;
    DECLARE v_gateway   BIGINT UNSIGNED;

    IF p_red IS NULL OR p_red NOT REGEXP '^[0-9]{1,3}([.][0-9]{1,3}){3}/[0-9]{1,2}$' THEN
        RETURN 'La dirección de red debe llevar el prefijo con la barra (ejemplo: 200.10.20.8/29).';
    END IF;
    SET v_ip = SUBSTRING_INDEX(p_red, '/', 1);
    SET v_prefijo = CAST(SUBSTRING_INDEX(p_red, '/', -1) AS UNSIGNED);
    IF NOT IS_IPV4(v_ip) THEN
        RETURN 'La dirección de red no es una dirección IPv4 válida (ejemplo: 200.10.20.8/29).';
    END IF;
    IF v_prefijo < 8 OR v_prefijo > 32 THEN
        RETURN 'El prefijo de la red debe estar entre /8 y /32.';
    END IF;

    SET v_mascara = (4294967295 << (32 - v_prefijo)) & 4294967295;
    SET v_red = INET_ATON(v_ip);
    IF (v_red & v_mascara) <> v_red THEN
        RETURN CONCAT('La dirección de red debe ser la primera de la red: ',
                      INET_NTOA(v_red & v_mascara), '/', v_prefijo, '.');
    END IF;
    IF p_mascara IS NULL OR NOT IS_IPV4(p_mascara) OR INET_ATON(p_mascara) <> v_mascara THEN
        RETURN CONCAT('La máscara no corresponde al prefijo /', v_prefijo, ': debe ser ', INET_NTOA(v_mascara), '.');
    END IF;

    SET v_broadcast = v_red | (v_mascara ^ 4294967295);
    IF v_prefijo <= 30 THEN
        IF p_broadcast IS NOT NULL AND (NOT IS_IPV4(p_broadcast) OR INET_ATON(p_broadcast) <> v_broadcast) THEN
            RETURN CONCAT('El broadcast de la red ', p_red, ' es ', INET_NTOA(v_broadcast), '.');
        END IF;
    ELSEIF p_broadcast IS NOT NULL THEN
        RETURN CONCAT('Una red /', v_prefijo, ' no tiene broadcast: deje el campo vacío.');
    END IF;

    IF p_gateway IS NOT NULL THEN
        IF NOT IS_IPV4(p_gateway) THEN
            RETURN 'El gateway no es una dirección IPv4 válida (ejemplo: 200.10.20.9).';
        END IF;
        SET v_gateway = INET_ATON(p_gateway);
        IF v_prefijo = 32 THEN
            IF v_gateway = v_red THEN
                RETURN 'En una red /32 el gateway es otra dirección, no la misma del enlace.';
            END IF;
        ELSEIF (v_gateway & v_mascara) <> v_red THEN
            RETURN CONCAT('El gateway debe estar dentro de la red ', p_red, ': de ',
                          INET_NTOA(IF(v_prefijo = 31, v_red, v_red + 1)), ' a ',
                          INET_NTOA(IF(v_prefijo = 31, v_broadcast, v_broadcast - 1)), '.');
        ELSEIF v_prefijo <= 30 AND v_gateway IN (v_red, v_broadcast) THEN
            RETURN 'El gateway no puede ser la dirección de la red ni la de broadcast.';
        END IF;
    END IF;
    RETURN NULL;
END$$

-- =====================================================================
-- 1. ENLACES DE INTERNET
-- =====================================================================

-- -------------------- internet_servicios -------------------------
-- La red, el proveedor y el edificio los revisan los disparadores.
CREATE OR REPLACE PROCEDURE sp_internet_servicios_insertar(
    IN  p_id_servicio   VARCHAR(50),
    IN  p_id_proveedor  INT,
    IN  p_id_suscriptor VARCHAR(50),
    IN  p_direccion_red VARCHAR(18),
    IN  p_mascara_red   VARCHAR(15),
    IN  p_gateway_red   VARCHAR(15),
    IN  p_broadcast_red VARCHAR(15),
    IN  p_id_predio     INT,
    IN  p_ubicacion     VARCHAR(255),
    OUT p_id            INT
)
BEGIN
    IF EXISTS (SELECT 1 FROM internet_servicios
                WHERE id_proveedor = p_id_proveedor AND id_servicio = UPPER(TRIM(p_id_servicio))) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Ese proveedor ya tiene un enlace con esa identificación de servicio.';
    END IF;
    INSERT INTO internet_servicios (id_servicio, id_proveedor, id_suscriptor, direccion_red, mascara_red,
                                    gateway_red, broadcast_red, id_predio, ubicacion)
    VALUES (p_id_servicio, p_id_proveedor, p_id_suscriptor, p_direccion_red, p_mascara_red,
            p_gateway_red, p_broadcast_red, p_id_predio, p_ubicacion);
    SET p_id = LAST_INSERT_ID();
END$$

CREATE OR REPLACE PROCEDURE sp_internet_servicios_actualizar(
    IN p_id            INT,
    IN p_id_servicio   VARCHAR(50),
    IN p_id_proveedor  INT,
    IN p_id_suscriptor VARCHAR(50),
    IN p_direccion_red VARCHAR(18),
    IN p_mascara_red   VARCHAR(15),
    IN p_gateway_red   VARCHAR(15),
    IN p_broadcast_red VARCHAR(15),
    IN p_id_predio     INT,
    IN p_ubicacion     VARCHAR(255)
)
BEGIN
    IF NOT EXISTS (SELECT 1 FROM internet_servicios WHERE id = p_id) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'El enlace de internet no existe.';
    END IF;
    IF EXISTS (SELECT 1 FROM internet_servicios
                WHERE id_proveedor = p_id_proveedor AND id_servicio = UPPER(TRIM(p_id_servicio))
                  AND id <> p_id) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Ese proveedor ya tiene un enlace con esa identificación de servicio.';
    END IF;
    UPDATE internet_servicios
       SET id_servicio   = p_id_servicio,
           id_proveedor  = p_id_proveedor,
           id_suscriptor = p_id_suscriptor,
           direccion_red = p_direccion_red,
           mascara_red   = p_mascara_red,
           gateway_red   = p_gateway_red,
           broadcast_red = p_broadcast_red,
           id_predio     = p_id_predio,
           ubicacion     = p_ubicacion
     WHERE id = p_id;
END$$

-- Borra el enlace; sus archivos se borran con él (disparador). Django
-- borra los archivos del servidor.
CREATE OR REPLACE PROCEDURE sp_internet_servicios_eliminar(
    IN p_id INT
)
BEGIN
    DELETE FROM internet_servicios WHERE id = p_id;
    IF ROW_COUNT() = 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'El enlace de internet no existe.';
    END IF;
END$$

CREATE OR REPLACE PROCEDURE sp_internet_servicios_obtener(
    IN p_id INT
)
BEGIN
    SELECT s.id, s.id_servicio,
           s.id_proveedor, CONCAT_WS(' ', p.nombre, p.apellido1, p.apellido2) AS proveedor,
           p.activo AS proveedor_activo,
           s.id_suscriptor,
           s.direccion_red, s.mascara_red, s.gateway_red, s.broadcast_red,
           CAST(SUBSTRING_INDEX(s.direccion_red, '/', -1) AS UNSIGNED) AS prefijo,
           s.id_predio, e.descripcion AS edificio, e.ubicacion AS gps_edificio,
           s.ubicacion,
           (SELECT COUNT(*) FROM archivos a
             WHERE a.origen = 'INTERNET' AND a.id = s.id) AS cantidad_archivos,
           s.creado_en, s.actualizado_en
      FROM internet_servicios s
      JOIN personas  p ON p.id = s.id_proveedor
      JOIN edificios e ON e.id_predio = s.id_predio
     WHERE s.id = p_id;
END$$

-- Filtros (NULL = todos):
--   p_id_proveedor  proveedor del servicio
--   p_id_predio     edificio
--   p_buscar        texto en la identificación del servicio o del suscriptor,
--                   la red, el gateway, la ubicación, el proveedor o el
--                   edificio. Si es una IPv4, también trae el enlace en cuya
--                   red está esa dirección.
CREATE OR REPLACE PROCEDURE sp_internet_servicios_listar(
    IN p_id_proveedor INT,
    IN p_id_predio    INT,
    IN p_buscar       VARCHAR(100)
)
BEGIN
    DECLARE v_buscar VARCHAR(100) DEFAULT NULLIF(UPPER(TRIM(p_buscar)), '');
    DECLARE v_ip BIGINT UNSIGNED DEFAULT IF(IS_IPV4(v_buscar), INET_ATON(v_buscar), NULL);

    SELECT s.id, s.id_servicio,
           s.id_proveedor, CONCAT_WS(' ', p.nombre, p.apellido1, p.apellido2) AS proveedor,
           p.activo AS proveedor_activo,
           s.id_suscriptor,
           s.direccion_red, s.mascara_red, s.gateway_red, s.broadcast_red,
           CAST(SUBSTRING_INDEX(s.direccion_red, '/', -1) AS UNSIGNED) AS prefijo,
           s.id_predio, e.descripcion AS edificio, e.ubicacion AS gps_edificio,
           s.ubicacion,
           (SELECT COUNT(*) FROM archivos a
             WHERE a.origen = 'INTERNET' AND a.id = s.id) AS cantidad_archivos,
           s.creado_en, s.actualizado_en
      FROM internet_servicios s
      JOIN personas  p ON p.id = s.id_proveedor
      JOIN edificios e ON e.id_predio = s.id_predio
     WHERE (p_id_proveedor IS NULL OR s.id_proveedor = p_id_proveedor)
       AND (p_id_predio IS NULL OR s.id_predio = p_id_predio)
       AND (v_buscar IS NULL
            OR s.id_servicio LIKE CONCAT('%', v_buscar, '%')
            OR s.id_suscriptor LIKE CONCAT('%', v_buscar, '%')
            OR s.direccion_red LIKE CONCAT('%', v_buscar, '%')
            OR s.gateway_red LIKE CONCAT('%', v_buscar, '%')
            OR s.ubicacion LIKE CONCAT('%', v_buscar, '%')
            OR CONCAT_WS(' ', p.nombre, p.apellido1, p.apellido2) LIKE CONCAT('%', v_buscar, '%')
            OR e.descripcion LIKE CONCAT('%', v_buscar, '%')
            OR (v_ip IS NOT NULL
                AND (v_ip & INET_ATON(s.mascara_red)) = INET_ATON(SUBSTRING_INDEX(s.direccion_red, '/', 1))))
     ORDER BY e.descripcion, proveedor, s.id_servicio;
END$$

-- Historial del enlace: sus cambios y los de sus archivos, del más nuevo al
-- más viejo. Devuelve las mismas columnas que sp_aud_auditorias_listar para
-- mostrarse igual en la página.
CREATE OR REPLACE PROCEDURE sp_internet_servicios_historial(
    IN p_id             INT,
    IN p_limite         INT,
    IN p_desplazamiento INT
)
BEGIN
    DECLARE v_limite INT DEFAULT LEAST(GREATEST(COALESCE(p_limite, 50), 1), 500);
    DECLARE v_desplazamiento INT DEFAULT GREATEST(COALESCE(p_desplazamiento, 0), 0);
    -- La llave como texto en una variable: así usa la misma intercalación
    -- (collation) que la columna llave y no choca con la de la conexión
    DECLARE v_llave VARCHAR(20) DEFAULT p_id;
    DECLARE v_llave_archivos VARCHAR(40) DEFAULT CONCAT('INTERNET/', p_id, '/%');

    SELECT a.id, a.fecha, a.accion, a.tabla, a.llave, a.descripcion, a.ip,
           a.id_usuario, a.nombre_usuario,
           act.nombre AS actor_nombre, act.apellido1 AS actor_apellido1,
           act.imagen_path AS actor_imagen_path,
           a.id_persona,
           per.nombre AS persona_nombre, per.apellido1 AS persona_apellido1,
           per.apellido2 AS persona_apellido2, per.es_proveedor AS persona_es_proveedor,
           a.datos_antes, a.datos_despues
      FROM aud_auditorias a
      LEFT JOIN personas act ON act.id = a.id_usuario
      LEFT JOIN personas per ON per.id = a.id_persona
     WHERE (a.tabla = 'internet_servicios' AND a.llave = v_llave)
        OR (a.tabla = 'archivos' AND a.llave LIKE v_llave_archivos)
     ORDER BY a.id DESC
     LIMIT v_limite OFFSET v_desplazamiento;
END$$

-- -------------------- archivos de los enlaces ---------------------
-- Configuraciones de red, infografías de la red y notas de cada enlace:
-- tabla archivos con origen = 'INTERNET'. Salen con los mismos nombres que
-- los archivos de los equipos (id_doc, tipo_documento, path_docs).
CREATE OR REPLACE PROCEDURE sp_internet_archivos_insertar(
    IN  p_id        INT,
    IN  p_tipo_arch INT,
    IN  p_path_arch VARCHAR(255),
    OUT p_num_linea INT
)
BEGIN
    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        ROLLBACK;
        RESIGNAL;
    END;

    START TRANSACTION;

    IF NOT EXISTS (SELECT 1 FROM internet_servicios WHERE id = p_id FOR UPDATE) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'El enlace de internet no existe.';
    END IF;

    SELECT COALESCE(MAX(num_linea), 0) + 1 INTO p_num_linea
      FROM archivos
     WHERE origen = 'INTERNET' AND id = p_id;

    INSERT INTO archivos (origen, id, num_linea, tipo_arch, path_arch)
    VALUES ('INTERNET', p_id, p_num_linea, p_tipo_arch, p_path_arch);

    COMMIT;
END$$

CREATE OR REPLACE PROCEDURE sp_internet_archivos_actualizar(
    IN p_id        INT,
    IN p_num_linea INT,
    IN p_tipo_arch INT,
    IN p_path_arch VARCHAR(255)
)
BEGIN
    IF NOT EXISTS (SELECT 1 FROM archivos
                    WHERE origen = 'INTERNET' AND id = p_id AND num_linea = p_num_linea) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'El archivo no existe.';
    END IF;
    UPDATE archivos
       SET tipo_arch = p_tipo_arch,
           path_arch = p_path_arch
     WHERE origen = 'INTERNET'
       AND id = p_id
       AND num_linea = p_num_linea;
END$$

CREATE OR REPLACE PROCEDURE sp_internet_archivos_eliminar(
    IN p_id        INT,
    IN p_num_linea INT
)
BEGIN
    DELETE FROM archivos
     WHERE origen = 'INTERNET'
       AND id = p_id
       AND num_linea = p_num_linea;
    IF ROW_COUNT() = 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'El archivo no existe.';
    END IF;
END$$

CREATE OR REPLACE PROCEDURE sp_internet_archivos_obtener(
    IN p_id        INT,
    IN p_num_linea INT
)
BEGIN
    SELECT dd.id AS id_enlace, dd.num_linea, dd.tipo_arch AS id_doc, c.descripcion AS tipo_documento,
           dd.path_arch AS path_docs, dd.creado_en
      FROM archivos dd
      JOIN tipo_archivos c ON c.tipo_arch = dd.tipo_arch
     WHERE dd.origen = 'INTERNET'
       AND dd.id = p_id
       AND dd.num_linea = p_num_linea;
END$$

-- p_tipo_arch: solo un tipo de archivo (NULL = todos)
CREATE OR REPLACE PROCEDURE sp_internet_archivos_listar(
    IN p_id        INT,
    IN p_tipo_arch INT
)
BEGIN
    SELECT dd.id AS id_enlace, dd.num_linea, dd.tipo_arch AS id_doc, c.descripcion AS tipo_documento,
           dd.path_arch AS path_docs, dd.creado_en
      FROM archivos dd
      JOIN tipo_archivos c ON c.tipo_arch = dd.tipo_arch
     WHERE dd.origen = 'INTERNET'
       AND dd.id = p_id
       AND (p_tipo_arch IS NULL OR dd.tipo_arch = p_tipo_arch)
     ORDER BY dd.num_linea;
END$$

-- =====================================================================
-- 2. DISPARADORES: MAYÚSCULAS Y VALIDACIÓN
-- =====================================================================

-- Textos en mayúscula; los opcionales vacíos quedan en NULL, y las
-- direcciones se escriben sin ceros de más (010.001.1.0 -> 10.1.1.0).
DROP TRIGGER IF EXISTS trg_mayus_internet_servicios_ins$$
CREATE TRIGGER trg_mayus_internet_servicios_ins BEFORE INSERT ON internet_servicios FOR EACH ROW
BEGIN
    SET NEW.id_servicio = UPPER(TRIM(NEW.id_servicio));
    SET NEW.id_suscriptor = NULLIF(UPPER(TRIM(NEW.id_suscriptor)), '');
    SET NEW.ubicacion = NULLIF(UPPER(TRIM(NEW.ubicacion)), '');
    SET NEW.direccion_red = REPLACE(TRIM(NEW.direccion_red), ' ', '');
    SET NEW.mascara_red = NULLIF(TRIM(NEW.mascara_red), '');
    SET NEW.gateway_red = NULLIF(TRIM(NEW.gateway_red), '');
    SET NEW.broadcast_red = NULLIF(TRIM(NEW.broadcast_red), '');
END$$
DROP TRIGGER IF EXISTS trg_mayus_internet_servicios_upd$$
CREATE TRIGGER trg_mayus_internet_servicios_upd BEFORE UPDATE ON internet_servicios FOR EACH ROW
BEGIN
    SET NEW.id_servicio = UPPER(TRIM(NEW.id_servicio));
    SET NEW.id_suscriptor = NULLIF(UPPER(TRIM(NEW.id_suscriptor)), '');
    SET NEW.ubicacion = NULLIF(UPPER(TRIM(NEW.ubicacion)), '');
    SET NEW.direccion_red = REPLACE(TRIM(NEW.direccion_red), ' ', '');
    SET NEW.mascara_red = NULLIF(TRIM(NEW.mascara_red), '');
    SET NEW.gateway_red = NULLIF(TRIM(NEW.gateway_red), '');
    SET NEW.broadcast_red = NULLIF(TRIM(NEW.broadcast_red), '');
END$$

DROP TRIGGER IF EXISTS trg_valida_internet_servicios_ins$$
CREATE TRIGGER trg_valida_internet_servicios_ins BEFORE INSERT ON internet_servicios FOR EACH ROW
FOLLOWS trg_mayus_internet_servicios_ins
BEGIN
    DECLARE v_error VARCHAR(255);
    IF NEW.id_servicio IS NULL OR NEW.id_servicio = '' THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Falta la identificación del servicio.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM personas WHERE id = NEW.id_proveedor AND es_proveedor = TRUE) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'El proveedor indicado no es válido: debe ser una persona registrada como proveedor.';
    END IF;
    SET v_error = fn_internet_red_error(NEW.direccion_red, NEW.mascara_red, NEW.gateway_red, NEW.broadcast_red);
    IF v_error IS NOT NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = v_error;
    END IF;
    SET NEW.direccion_red = CONCAT(INET_NTOA(INET_ATON(SUBSTRING_INDEX(NEW.direccion_red, '/', 1))),
                                   '/', CAST(SUBSTRING_INDEX(NEW.direccion_red, '/', -1) AS UNSIGNED));
    SET NEW.mascara_red = INET_NTOA(INET_ATON(NEW.mascara_red));
    SET NEW.gateway_red = INET_NTOA(INET_ATON(NEW.gateway_red));
    SET NEW.broadcast_red = INET_NTOA(INET_ATON(NEW.broadcast_red));
END$$
DROP TRIGGER IF EXISTS trg_valida_internet_servicios_upd$$
CREATE TRIGGER trg_valida_internet_servicios_upd BEFORE UPDATE ON internet_servicios FOR EACH ROW
FOLLOWS trg_mayus_internet_servicios_upd
BEGIN
    DECLARE v_error VARCHAR(255);
    IF NEW.id_servicio IS NULL OR NEW.id_servicio = '' THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Falta la identificación del servicio.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM personas WHERE id = NEW.id_proveedor AND es_proveedor = TRUE) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'El proveedor indicado no es válido: debe ser una persona registrada como proveedor.';
    END IF;
    SET v_error = fn_internet_red_error(NEW.direccion_red, NEW.mascara_red, NEW.gateway_red, NEW.broadcast_red);
    IF v_error IS NOT NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = v_error;
    END IF;
    SET NEW.direccion_red = CONCAT(INET_NTOA(INET_ATON(SUBSTRING_INDEX(NEW.direccion_red, '/', 1))),
                                   '/', CAST(SUBSTRING_INDEX(NEW.direccion_red, '/', -1) AS UNSIGNED));
    SET NEW.mascara_red = INET_NTOA(INET_ATON(NEW.mascara_red));
    SET NEW.gateway_red = INET_NTOA(INET_ATON(NEW.gateway_red));
    SET NEW.broadcast_red = INET_NTOA(INET_ATON(NEW.broadcast_red));
END$$

-- Archivos de los enlaces: la tabla archivos no tiene llave foránea (guarda
-- también los de los equipos), así que estos disparadores revisan que el
-- enlace exista y, si se borra, borran sus archivos sin dejarlos en la
-- auditoría (el borrado del enlace ya queda en ella).
DROP TRIGGER IF EXISTS trg_valida_archivos_internet_ins$$
CREATE TRIGGER trg_valida_archivos_internet_ins BEFORE INSERT ON archivos FOR EACH ROW
BEGIN
    IF NEW.origen = 'INTERNET' AND NOT EXISTS (SELECT 1 FROM internet_servicios WHERE id = NEW.id) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'El enlace de internet no existe.';
    END IF;
END$$
DROP TRIGGER IF EXISTS trg_valida_archivos_internet_upd$$
CREATE TRIGGER trg_valida_archivos_internet_upd BEFORE UPDATE ON archivos FOR EACH ROW
BEGIN
    IF NEW.origen = 'INTERNET' AND NOT EXISTS (SELECT 1 FROM internet_servicios WHERE id = NEW.id) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'El enlace de internet no existe.';
    END IF;
END$$
DROP TRIGGER IF EXISTS trg_borrar_archivos_internet_servicios_del$$
CREATE TRIGGER trg_borrar_archivos_internet_servicios_del AFTER DELETE ON internet_servicios FOR EACH ROW
BEGIN
    DECLARE v_sin_auditoria INT DEFAULT @muni_sin_auditoria;
    SET @muni_sin_auditoria = 1;
    DELETE FROM archivos WHERE origen = 'INTERNET' AND id = OLD.id;
    SET @muni_sin_auditoria = v_sin_auditoria;
END$$

-- =====================================================================
-- 3. DISPARADORES: AUDITORÍA (insertar, actualizar, eliminar)
-- =====================================================================

-- --------------------------------------------------------- internet_servicios
DROP TRIGGER IF EXISTS trg_aud_internet_servicios_ins$$
CREATE TRIGGER trg_aud_internet_servicios_ins AFTER INSERT ON internet_servicios FOR EACH ROW
BEGIN
    IF COALESCE(@muni_sin_auditoria, 0) = 0 THEN
        INSERT INTO aud_auditorias (id_usuario, nombre_usuario, ip, accion, tabla, llave, id_persona, descripcion, datos_despues)
        VALUES (@muni_usuario_id, @muni_usuario_nombre, @muni_ip, 'INSERTAR', 'internet_servicios',
                NEW.id, NULL, LEFT(CONCAT_WS(' · ', CONCAT('SERVICIO ', NEW.id_servicio), NEW.direccion_red), 255),
                JSON_OBJECT('id', NEW.id, 'id_servicio', NEW.id_servicio, 'id_proveedor', NEW.id_proveedor, 'id_suscriptor', NEW.id_suscriptor, 'direccion_red', NEW.direccion_red, 'mascara_red', NEW.mascara_red, 'gateway_red', NEW.gateway_red, 'broadcast_red', NEW.broadcast_red, 'id_predio', NEW.id_predio, 'ubicacion', NEW.ubicacion));
    END IF;
END$$
DROP TRIGGER IF EXISTS trg_aud_internet_servicios_upd$$
CREATE TRIGGER trg_aud_internet_servicios_upd AFTER UPDATE ON internet_servicios FOR EACH ROW
BEGIN
    DECLARE v_antes LONGTEXT;
    DECLARE v_despues LONGTEXT;
    IF COALESCE(@muni_sin_auditoria, 0) = 0 THEN
        SET v_antes = JSON_OBJECT('id', OLD.id, 'id_servicio', OLD.id_servicio, 'id_proveedor', OLD.id_proveedor, 'id_suscriptor', OLD.id_suscriptor, 'direccion_red', OLD.direccion_red, 'mascara_red', OLD.mascara_red, 'gateway_red', OLD.gateway_red, 'broadcast_red', OLD.broadcast_red, 'id_predio', OLD.id_predio, 'ubicacion', OLD.ubicacion);
        SET v_despues = JSON_OBJECT('id', NEW.id, 'id_servicio', NEW.id_servicio, 'id_proveedor', NEW.id_proveedor, 'id_suscriptor', NEW.id_suscriptor, 'direccion_red', NEW.direccion_red, 'mascara_red', NEW.mascara_red, 'gateway_red', NEW.gateway_red, 'broadcast_red', NEW.broadcast_red, 'id_predio', NEW.id_predio, 'ubicacion', NEW.ubicacion);
        IF NOT (v_antes <=> v_despues) THEN
            INSERT INTO aud_auditorias (id_usuario, nombre_usuario, ip, accion, tabla, llave, id_persona, descripcion, datos_antes, datos_despues)
            VALUES (@muni_usuario_id, @muni_usuario_nombre, @muni_ip, 'ACTUALIZAR', 'internet_servicios',
                    NEW.id, NULL, LEFT(CONCAT_WS(' · ', CONCAT('SERVICIO ', NEW.id_servicio), NEW.direccion_red), 255),
                    v_antes, v_despues);
        END IF;
    END IF;
END$$
DROP TRIGGER IF EXISTS trg_aud_internet_servicios_del$$
CREATE TRIGGER trg_aud_internet_servicios_del AFTER DELETE ON internet_servicios FOR EACH ROW
BEGIN
    IF COALESCE(@muni_sin_auditoria, 0) = 0 THEN
        INSERT INTO aud_auditorias (id_usuario, nombre_usuario, ip, accion, tabla, llave, id_persona, descripcion, datos_antes)
        VALUES (@muni_usuario_id, @muni_usuario_nombre, @muni_ip, 'ELIMINAR', 'internet_servicios',
                OLD.id, NULL, LEFT(CONCAT_WS(' · ', CONCAT('SERVICIO ', OLD.id_servicio), OLD.direccion_red), 255),
                JSON_OBJECT('id', OLD.id, 'id_servicio', OLD.id_servicio, 'id_proveedor', OLD.id_proveedor, 'id_suscriptor', OLD.id_suscriptor, 'direccion_red', OLD.direccion_red, 'mascara_red', OLD.mascara_red, 'gateway_red', OLD.gateway_red, 'broadcast_red', OLD.broadcast_red, 'id_predio', OLD.id_predio, 'ubicacion', OLD.ubicacion));
    END IF;
END$$

DELIMITER ;
