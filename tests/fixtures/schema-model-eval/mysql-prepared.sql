-- Synthetic eval case: MySQL with a statement built at run time.
CREATE TABLE `audit_log` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `actor` VARCHAR(64) NOT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB;
SET @ddl = CONCAT('ALTER TABLE `', @target, '` ADD COLUMN `audited` TINYINT(1) NOT NULL DEFAULT 0');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
