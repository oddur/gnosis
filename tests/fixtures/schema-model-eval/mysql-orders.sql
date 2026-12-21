-- Synthetic eval case: MySQL alters on an orders table.
ALTER TABLE `orders` ADD COLUMN `shipped_at` DATETIME NULL;
ALTER TABLE `orders` MODIFY COLUMN `note` VARCHAR(100) NOT NULL;
ALTER TABLE `orders` RENAME COLUMN `cust_id` TO `customer_id`;
ALTER TABLE `orders` DROP COLUMN `legacy_flag`;
CREATE INDEX `orders_shipped_idx` ON `orders` (`shipped_at`);
UPDATE `orders` SET `note` = '' WHERE `note` IS NULL;
