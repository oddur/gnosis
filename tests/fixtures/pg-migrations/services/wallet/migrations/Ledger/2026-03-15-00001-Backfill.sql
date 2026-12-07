-- Synthetic fixture: backfill and tighten account status.
UPDATE wallet.account SET status = 'open' WHERE status IS NULL;
ALTER TABLE wallet.account ALTER COLUMN status SET DEFAULT 'open';

ALTER TABLE wallet.account RENAME COLUMN owner_id TO holder_id;

CREATE TABLE wallet.range_2026_03 (LIKE wallet.range INCLUDING DEFAULTS);
ALTER TABLE wallet.range ATTACH PARTITION wallet.range_2026_03 FOR VALUES FROM ('2026-03-01') TO ('2026-04-01');
