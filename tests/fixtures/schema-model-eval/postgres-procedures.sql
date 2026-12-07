-- Synthetic eval case: Postgres with a procedure that builds DDL at run time.
ALTER TABLE ledger.entry ADD COLUMN batch_id bigint;
CREATE OR REPLACE PROCEDURE ledger.add_partition(p_day date)
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('CREATE TABLE ledger.entry_%s PARTITION OF ledger.entry FOR VALUES FROM (%L) TO (%L)', to_char(p_day, 'YYYYMMDD'), p_day, p_day + 1);
END $$;
CALL ledger.add_partition('2026-10-05');
CREATE INDEX CONCURRENTLY entry_batch_idx ON ledger.entry (batch_id);
