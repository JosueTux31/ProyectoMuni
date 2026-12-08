-- =====================================================================
--  creacionInternet.sql - módulo de enlaces de internet
--  gestion_redes (MariaDB 10.3 o superior)
-- ---------------------------------------------------------------------
--  Paso 1 de 3. Crea la tabla internet_servicios: los enlaces de internet
--  de la municipalidad, con el proveedor que da el servicio, la red que
--  asignó (dirección con prefijo, máscara, gateway y broadcast) y el
--  edificio donde llega.
--  Los archivos de cada enlace (configuraciones de red, infografías de la
--  red y notas) van en la tabla archivos del módulo de equipos, con
--  origen = 'INTERNET', y su tipo sale de la tabla catálogo tipo_archivos.
--  Requiere las tablas del sistema (personas) y las del módulo de equipos
--  (edificios, tipo_archivos y archivos con la columna origen).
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

/********************************************************************************/
/*                                                                              */
/*                      Crear la tabla internet_servicios                       */
/*                                                                              */
/********************************************************************************/
-- Enlaces de internet. id es la identificación interna del servicio;
-- id_servicio y id_suscriptor son las que da el proveedor (número de
-- servicio y de cliente o contrato). La red es IPv4: direccion_red lleva
-- el prefijo (200.10.20.8/29) y la máscara, el gateway y el broadcast se
-- guardan aparte; los disparadores revisan que coincidan con la red.
/* Si la tabla existe se avisa; si no, se crea con sus llaves */
DELIMITER $$
BEGIN NOT ATOMIC
  IF EXISTS (SELECT 1 FROM information_schema.TABLES
              WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'internet_servicios') THEN
    SELECT '***********************************************************************************************' AS ''
     UNION ALL SELECT '¡La tabla internet_servicios ya existe!'
     UNION ALL SELECT '***********************************************************************************************';
  ELSE
    CREATE TABLE internet_servicios (
      id             INT NOT NULL,                     -- identificación interna del servicio
      id_servicio    VARCHAR(50) NOT NULL,             -- identificación del servicio que da el proveedor
      id_proveedor   INT NOT NULL,                     -- tabla personas (es_proveedor): quién da el servicio
      id_suscriptor  VARCHAR(50) NULL,                 -- identificación del suscriptor (cliente o contrato)
      direccion_red  VARCHAR(18) NOT NULL,             -- red con prefijo: 200.10.20.8/29
      mascara_red    VARCHAR(15) NOT NULL,             -- 255.255.255.248
      gateway_red    VARCHAR(15) NULL,                 -- 200.10.20.9
      broadcast_red  VARCHAR(15) NULL,                 -- 200.10.20.15 (no hay en /31 ni /32)
      id_predio      INT NOT NULL,                     -- tabla catálogo edificios: dónde llega el enlace
      ubicacion      VARCHAR(255) NULL,                -- dentro del edificio: cuarto de telecomunicaciones, rack
      creado_en      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      actualizado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB;

    SELECT '***********************************************************************************************' AS ''
     UNION ALL SELECT '¡La tabla internet_servicios se creó correctamente!'
     UNION ALL SELECT '***********************************************************************************************';

    /* Llave primaria de la tabla internet_servicios */
    ALTER TABLE internet_servicios
      ADD CONSTRAINT pk_internet_servicios PRIMARY KEY (id),
      MODIFY id INT NOT NULL AUTO_INCREMENT;
    SELECT '***********************************************************************************************' AS ''
     UNION ALL SELECT '¡La llave primaria pk_internet_servicios se creó correctamente!'
     UNION ALL SELECT '***********************************************************************************************';

    /* Índice único uk_internet_servicios_servicio: un proveedor no repite el número de servicio */
    ALTER TABLE internet_servicios
      ADD CONSTRAINT uk_internet_servicios_servicio UNIQUE (id_proveedor, id_servicio);
    SELECT '***********************************************************************************************' AS ''
     UNION ALL SELECT '¡El índice único uk_internet_servicios_servicio se creó correctamente!'
     UNION ALL SELECT '***********************************************************************************************';

    /* Índice idx_internet_servicios_predio */
    ALTER TABLE internet_servicios
      ADD INDEX idx_internet_servicios_predio (id_predio);
    SELECT '***********************************************************************************************' AS ''
     UNION ALL SELECT '¡El índice idx_internet_servicios_predio se creó correctamente!'
     UNION ALL SELECT '***********************************************************************************************';

    /* Índice idx_internet_servicios_red */
    ALTER TABLE internet_servicios
      ADD INDEX idx_internet_servicios_red (direccion_red);
    SELECT '***********************************************************************************************' AS ''
     UNION ALL SELECT '¡El índice idx_internet_servicios_red se creó correctamente!'
     UNION ALL SELECT '***********************************************************************************************';

    /* Llave foránea fk_internet_servicios_proveedor */
    ALTER TABLE internet_servicios
      ADD CONSTRAINT fk_internet_servicios_proveedor FOREIGN KEY (id_proveedor) REFERENCES personas(id);
    SELECT '***********************************************************************************************' AS ''
     UNION ALL SELECT '¡La llave foránea fk_internet_servicios_proveedor se creó correctamente!'
     UNION ALL SELECT '***********************************************************************************************';

    /* Llave foránea fk_internet_servicios_predio */
    ALTER TABLE internet_servicios
      ADD CONSTRAINT fk_internet_servicios_predio FOREIGN KEY (id_predio) REFERENCES edificios(id_predio);
    SELECT '***********************************************************************************************' AS ''
     UNION ALL SELECT '¡La llave foránea fk_internet_servicios_predio se creó correctamente!'
     UNION ALL SELECT '***********************************************************************************************';
  END IF;
END $$
DELIMITER ;
