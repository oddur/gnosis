-- Synthetic fixture: the PR's migration. Seals entries into day ranges.
ALTER TABLE wallet.entry ADD COLUMN sealed_at timestamptz;
ALTER TABLE wallet.entry ADD COLUMN range_id bigint;
ALTER TABLE wallet.entry ALTER COLUMN note TYPE varchar(100);
ALTER TABLE wallet.entry DROP COLUMN legacy_ref;
ALTER TABLE wallet.entry RENAME COLUMN amount TO amount_minor;

CREATE INDEX CONCURRENTLY entry_unsealed_idx ON wallet.entry (created_at) WHERE sealed_at IS NULL;

ALTER TABLE wallet.entry
  ADD CONSTRAINT entry_account_currency_check CHECK (amount_minor <> 0) NOT VALID;

ALTER TYPE wallet.entry_kind ADD VALUE 'reversal';

CREATE TABLE wallet.seal (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entry_id bigint NOT NULL REFERENCES wallet.entry (id),
  sealed_by uuid NOT NULL,
  sealed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX seal_entry_idx ON wallet.seal (entry_id);

DROP TABLE wallet.legacy_balance;

CREATE OR REPLACE PROCEDURE wallet.seal_ranges(p_sealed int)
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE wallet.entry SET sealed_at = now() WHERE id <= p_sealed AND sealed_at IS NULL;
END $$;

UPDATE wallet.entry SET sealed_at = created_at WHERE created_at < '2026-01-01';
UPDATE wallet.entry SET range_id = 0 WHERE range_id IS NULL AND created_at >= '2026-01-01';

DO $$
BEGIN
  RAISE NOTICE 'sealed entries';
END $$;
