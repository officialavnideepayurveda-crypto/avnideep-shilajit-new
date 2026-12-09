-- 0011_abandoned_carts.sql
-- Abandoned-checkout capture. A visitor who enters a valid name + mobile in
-- the checkout popup but leaves without ordering is stored here so the owner
-- can follow up on WhatsApp. Runtime also bootstraps this table, so applying
-- the migration on an existing database is a no-op (IF NOT EXISTS).

CREATE TABLE IF NOT EXISTS abandoned_carts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone TEXT NOT NULL,
  name TEXT DEFAULT '',
  product TEXT DEFAULT '',
  pack TEXT DEFAULT '',
  amount REAL DEFAULT 0,
  cart_json TEXT DEFAULT '',
  page_url TEXT DEFAULT '',
  method TEXT DEFAULT '',
  utm_source TEXT DEFAULT '',
  utm_medium TEXT DEFAULT '',
  utm_campaign TEXT DEFAULT '',
  visitor_id TEXT DEFAULT '',
  status TEXT DEFAULT 'open',          -- open | notified | recovered
  notified_at TEXT DEFAULT '',
  ip_address TEXT DEFAULT '',
  user_agent TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_abandoned_phone ON abandoned_carts(phone);
CREATE INDEX IF NOT EXISTS idx_abandoned_created ON abandoned_carts(created_at);
