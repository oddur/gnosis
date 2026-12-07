-- Synthetic fixture: the PR's MySQL migration.
ALTER TABLE `orders` ADD COLUMN `total_cents` INT NOT NULL;
ALTER TABLE `orders` MODIFY COLUMN `note` VARCHAR(100) NULL;
ALTER TABLE `orders` DROP COLUMN `status`;
CREATE INDEX `orders_total_idx` ON `orders` (`total_cents`);
UPDATE `orders` SET `total_cents` = 0;
