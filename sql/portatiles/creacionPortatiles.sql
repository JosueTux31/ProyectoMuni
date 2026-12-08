-- =====================================================================
--  creacionPortatiles.sql - módulo de ubicación de portátiles
--  gestion_redes (MariaDB 10.3 o superior)
-- ---------------------------------------------------------------------
--  Paso 1 de 3. Crea las tablas del módulo:
--    - smss_configuracion  la carpeta de donde se leen los mensajes SMS
--                          (/var/spool/sms/incoming) y la última lectura
--    - smss                cada mensaje leído: número celular con su
--                          código de país, fecha y hora de envío y de
--                          recibido, IMEI, la portátil y sus coordenadas
--    - smss_errores        archivos de la carpeta que no se pudieron leer
--  La portátil se vincula con la tabla equipos del módulo de equipos: por
--  el número de su línea (num_moviles) o por su nombre en la red
--  (nombre_equipo).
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

/********************************************************************************/
/*                                                                              */
/*                      Crear la tabla smss_configuracion                       */
/*                                                                              */
/********************************************************************************/
-- Una sola fila (id = 1): la carpeta de donde se leen los mensajes, si se
-- leen solos cada minuto, y cómo fue la última lectura.
/* Si la tabla existe se avisa; si no, se crea con sus llaves */
DELIMITER $$
BEGIN NOT ATOMIC
  IF EXISTS (SELECT 1 FROM information_schema.TABLES
              WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'smss_configuracion') THEN
    SELECT '***********************************************************************************************' AS ''
     UNION ALL SELECT '¡La tabla smss_configuracion ya existe!'
     UNION ALL SELECT '***********************************************************************************************';
  ELSE
    CREATE TABLE smss_configuracion (
      id                      TINYINT NOT NULL,                  -- siempre 1: hay una sola configuración
      ruta                    VARCHAR(255) NOT NULL,             -- carpeta de los mensajes: /var/spool/sms/incoming
      lectura_automatica      BOOLEAN NOT NULL DEFAULT 1,        -- 1 = se leen solos cada minuto
      ultima_lectura          DATETIME NULL,                     -- cuándo se leyó la carpeta por última vez
      ultima_lectura_archivos INT NULL,                          -- archivos que había en la carpeta
      ultima_lectura_nuevos   INT NULL,                          -- mensajes nuevos que se guardaron
      ultima_lectura_error    VARCHAR(255) NULL,                 -- por qué no se pudo leer la carpeta (NULL = bien)
      actualizado_en          TIMESTAMP NULL                     -- cuándo se cambió la ruta o la lectura automática
    ) ENGINE=InnoDB;
    SELECT '***********************************************************************************************' AS ''
     UNION ALL SELECT '¡La tabla smss_configuracion se creó correctamente!'
     UNION ALL SELECT '***********************************************************************************************';

    /* Llave primaria de la tabla smss_configuracion */
    ALTER TABLE smss_configuracion
      ADD CONSTRAINT pk_smss_configuracion PRIMARY KEY (id);
    SELECT '***********************************************************************************************' AS ''
     UNION ALL SELECT '¡La llave primaria pk_smss_configuracion se creó correctamente!'
     UNION ALL SELECT '***********************************************************************************************';

    /* Revisión ck_smss_configuracion_id: una sola fila */
    ALTER TABLE smss_configuracion
      ADD CONSTRAINT ck_smss_configuracion_id CHECK (id = 1);
    SELECT '***********************************************************************************************' AS ''
     UNION ALL SELECT '¡La revisión ck_smss_configuracion_id se creó correctamente!'
     UNION ALL SELECT '***********************************************************************************************';
  END IF;
END $$
DELIMITER ;

/********************************************************************************/
/*                                                                              */
/*                             Crear la tabla smss                              */
/*                                                                              */
/********************************************************************************/
-- Mensajes SMS con la ubicación de las portátiles. Cada archivo de la
-- carpeta se guarda una sola vez (archivo es único). coordenadas_gps es el
-- texto como viene en el mensaje; latitud y longitud son los mismos
-- números para dibujar el mapa y buscar.
/* Si la tabla existe se avisa; si no, se crea con sus llaves */
DELIMITER $$
BEGIN NOT ATOMIC
  IF EXISTS (SELECT 1 FROM information_schema.TABLES
              WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'smss') THEN
    SELECT '***********************************************************************************************' AS ''
     UNION ALL SELECT '¡La tabla smss ya existe!'
     UNION ALL SELECT '***********************************************************************************************';
  ELSE
    CREATE TABLE smss (
      id                  INT NOT NULL,                          -- código del mensaje
      cod_pais            VARCHAR(4) NULL,                       -- código de país del celular: 506
      num_celular         VARCHAR(20) NOT NULL,                  -- número sin el código de país: 88200103
      fecha_hora_envio    DATETIME NOT NULL,                     -- cuándo lo envió la portátil (Sent)
      fecha_hora_recibido DATETIME NULL,                         -- cuándo lo recibió el módem (Received)
      imei                VARCHAR(20) NULL,                      -- IMEI que trae el mensaje
      id_equipo           INT NULL,                              -- tabla equipos: la portátil registrada (NULL = sin registrar)
      nom_equipo          VARCHAR(100) NOT NULL,                 -- nombre de la portátil que trae el mensaje: LAP-TI-02
      coordenadas_gps     VARCHAR(60) NOT NULL,                  -- como viene: 10.0741820, -84.3109640
      latitud             DECIMAL(10,7) NOT NULL,
      longitud            DECIMAL(10,7) NOT NULL,
      mensaje             VARCHAR(500) NULL,                     -- texto que viene después de las coordenadas
      texto               VARCHAR(1000) NULL,                    -- el mensaje completo, como llegó
      archivo             VARCHAR(255) NOT NULL,                 -- nombre del archivo en la carpeta: GSM1.EJ0001
      fecha_archivo       DATETIME NULL,                         -- fecha del archivo en la carpeta (ls -lt)
      creado_en           TIMESTAMP DEFAULT CURRENT_TIMESTAMP    -- cuándo se leyó
    ) ENGINE=InnoDB;
    SELECT '***********************************************************************************************' AS ''
     UNION ALL SELECT '¡La tabla smss se creó correctamente!'
     UNION ALL SELECT '***********************************************************************************************';

    /* Llave primaria de la tabla smss */
    ALTER TABLE smss
      ADD CONSTRAINT pk_smss PRIMARY KEY (id),
      MODIFY id INT NOT NULL AUTO_INCREMENT;
    SELECT '***********************************************************************************************' AS ''
     UNION ALL SELECT '¡La llave primaria pk_smss se creó correctamente!'
     UNION ALL SELECT '***********************************************************************************************';

    /* Índice único uk_smss_archivo: cada archivo se lee una sola vez */
    ALTER TABLE smss
      ADD CONSTRAINT uk_smss_archivo UNIQUE (archivo);
    SELECT '***********************************************************************************************' AS ''
     UNION ALL SELECT '¡El índice único uk_smss_archivo se creó correctamente!'
     UNION ALL SELECT '***********************************************************************************************';

    /* Índice idx_smss_portatil: el recorrido de una portátil en orden */
    ALTER TABLE smss
      ADD INDEX idx_smss_portatil (nom_equipo, fecha_hora_envio);
    SELECT '***********************************************************************************************' AS ''
     UNION ALL SELECT '¡El índice idx_smss_portatil se creó correctamente!'
     UNION ALL SELECT '***********************************************************************************************';

    /* Índice idx_smss_envio */
    ALTER TABLE smss
      ADD INDEX idx_smss_envio (fecha_hora_envio);
    SELECT '***********************************************************************************************' AS ''
     UNION ALL SELECT '¡El índice idx_smss_envio se creó correctamente!'
     UNION ALL SELECT '***********************************************************************************************';

    /* Índice idx_smss_fecha_archivo */
    ALTER TABLE smss
      ADD INDEX idx_smss_fecha_archivo (fecha_archivo);
    SELECT '***********************************************************************************************' AS ''
     UNION ALL SELECT '¡El índice idx_smss_fecha_archivo se creó correctamente!'
     UNION ALL SELECT '***********************************************************************************************';

    /* Llave foránea fk_smss_equipo: si se borra el equipo, el mensaje queda sin vincular */
    ALTER TABLE smss
      ADD CONSTRAINT fk_smss_equipo FOREIGN KEY (id_equipo) REFERENCES equipos(id) ON DELETE SET NULL;
    SELECT '***********************************************************************************************' AS ''
     UNION ALL SELECT '¡La llave foránea fk_smss_equipo se creó correctamente!'
     UNION ALL SELECT '***********************************************************************************************';
  END IF;
END $$
DELIMITER ;

/********************************************************************************/
/*                                                                              */
/*                         Crear la tabla smss_errores                          */
/*                                                                              */
/********************************************************************************/
-- Archivos de la carpeta que no se pudieron leer (sin coordenadas, sin el
-- nombre de la portátil, fecha inválida...). Quedan aquí para no
-- intentarlos cada minuto; si se borran de esta tabla se vuelven a leer.
/* Si la tabla existe se avisa; si no, se crea con sus llaves */
DELIMITER $$
BEGIN NOT ATOMIC
  IF EXISTS (SELECT 1 FROM information_schema.TABLES
              WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'smss_errores') THEN
    SELECT '***********************************************************************************************' AS ''
     UNION ALL SELECT '¡La tabla smss_errores ya existe!'
     UNION ALL SELECT '***********************************************************************************************';
  ELSE
    CREATE TABLE smss_errores (
      archivo       VARCHAR(255) NOT NULL,                       -- nombre del archivo en la carpeta
      fecha_archivo DATETIME NULL,                               -- fecha del archivo en la carpeta
      motivo        VARCHAR(255) NOT NULL,                       -- por qué no se pudo leer
      creado_en     TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB;
    SELECT '***********************************************************************************************' AS ''
     UNION ALL SELECT '¡La tabla smss_errores se creó correctamente!'
     UNION ALL SELECT '***********************************************************************************************';

    /* Llave primaria de la tabla smss_errores */
    ALTER TABLE smss_errores
      ADD CONSTRAINT pk_smss_errores PRIMARY KEY (archivo);
    SELECT '***********************************************************************************************' AS ''
     UNION ALL SELECT '¡La llave primaria pk_smss_errores se creó correctamente!'
     UNION ALL SELECT '***********************************************************************************************';

    /* Índice idx_smss_errores_fecha_archivo */
    ALTER TABLE smss_errores
      ADD INDEX idx_smss_errores_fecha_archivo (fecha_archivo);
    SELECT '***********************************************************************************************' AS ''
     UNION ALL SELECT '¡El índice idx_smss_errores_fecha_archivo se creó correctamente!'
     UNION ALL SELECT '***********************************************************************************************';
  END IF;
END $$
DELIMITER ;
