-- Synthetic fixture: the wallet schema's first migration.
CREATE SCHEMA IF NOT EXISTS wallet;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TYPE wallet.entry_kind AS ENUM ('credit', 'debit');

CREATE TABLE wallet.account (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id uuid NOT NULL,
  currency char(3) NOT NULL DEFAULT 'EUR',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE wallet.entry (
  id bigserial PRIMARY KEY,
  account_id bigint NOT NULL REFERENCES wallet.account (id),
  kind wallet.entry_kind NOT NULL,
  amount numeric(12, 2) NOT NULL,
  note varchar(200),
  legacy_ref text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX entry_account_idx ON wallet.entry (account_id);

CREATE TABLE wallet.legacy_balance (
  account_id bigint PRIMARY KEY REFERENCES wallet.account (id),
  balance numeric(14, 2) NOT NULL
);
