-- Safe to run repeatedly: existing tables are left alone.

CREATE TABLE IF NOT EXISTS users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL,
  name          text NOT NULL,
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS users_email_key ON users (lower(email));

-- Only a SHA-256 of each bearer token is stored, never the token itself.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash bytea PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions (user_id);

CREATE TABLE IF NOT EXISTS clients (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name              text NOT NULL,
  email             text NOT NULL,
  phone             text NOT NULL,
  postcode          text NOT NULL,
  notes             text,
  payment_term_days integer NOT NULL DEFAULT 30 CHECK (payment_term_days >= 0),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, id)
);

CREATE TABLE IF NOT EXISTS invoices (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  client_id  uuid NOT NULL,
  status     text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'paid')),
  due_date   date NOT NULL,
  notes      text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- Including user_id guarantees an invoice's client has the same owner.
  FOREIGN KEY (user_id, client_id) REFERENCES clients (user_id, id)
);
CREATE INDEX IF NOT EXISTS invoices_user_created_idx ON invoices (user_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS invoices_user_client_idx ON invoices (user_id, client_id);

CREATE TABLE IF NOT EXISTS invoice_line_items (
  invoice_id       uuid NOT NULL REFERENCES invoices (id) ON DELETE CASCADE,
  position         integer NOT NULL,
  description      text NOT NULL,
  quantity         integer NOT NULL CHECK (quantity > 0),
  unit_price_cents integer NOT NULL CHECK (unit_price_cents >= 0),
  PRIMARY KEY (invoice_id, position)
);
