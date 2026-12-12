-- Synthetic fixture: day ranges, partitioned by day.
CREATE TABLE wallet.range (
  id bigint NOT NULL,
  day date NOT NULL,
  account_id bigint NOT NULL,
  total numeric(14, 2) NOT NULL DEFAULT 0,
  PRIMARY KEY (id, day)
) PARTITION BY RANGE (day);

CREATE TABLE wallet.range_2026_02 PARTITION OF wallet.range FOR VALUES FROM ('2026-02-01') TO ('2026-03-01');

CREATE OR REPLACE FUNCTION wallet.touch_updated() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

ALTER TABLE wallet.account ADD COLUMN status text;
ALTER TABLE wallet.account ADD COLUMN updated_at timestamptz;
