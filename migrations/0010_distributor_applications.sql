-- Distributor (B2B bulk/reseller) applications submitted from /distributor.
-- The public endpoint (functions/api/distributor-apply.js) creates the table
-- if it is missing, so the site works before this migration is applied.
CREATE TABLE IF NOT EXISTS distributor_applications (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  name                TEXT NOT NULL,
  phone               TEXT NOT NULL,
  email               TEXT DEFAULT '',
  business_name       TEXT DEFAULT '',
  business_type       TEXT DEFAULT '',
  city                TEXT DEFAULT '',
  state               TEXT DEFAULT '',
  gst                 TEXT DEFAULT '',
  experience          TEXT DEFAULT '',
  monthly_purchase    TEXT DEFAULT '',
  message             TEXT DEFAULT '',
  status              TEXT NOT NULL DEFAULT 'new', -- new | contacted | approved | rejected
  admin_notes         TEXT DEFAULT '',
  source              TEXT DEFAULT '',
  ip_address          TEXT DEFAULT '',
  created_at          TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at          TEXT DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_distributor_status
  ON distributor_applications (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_distributor_phone
  ON distributor_applications (phone);
