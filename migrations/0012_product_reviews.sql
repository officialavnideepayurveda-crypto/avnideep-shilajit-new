-- Product reviews submitted from the storefront (Shilajit / Pain Oil PDPs).
-- Every submission starts as 'pending' and only becomes public after an
-- admin approves it in the admin panel (see admin-api-worker handlers/reviews.js).
-- Additive only: no existing table is altered.

CREATE TABLE IF NOT EXISTS product_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_key TEXT NOT NULL CHECK (product_key IN ('shilajit', 'pain_oil')),
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  reviewer_name TEXT NOT NULL,
  city TEXT DEFAULT '',
  review_text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  source TEXT NOT NULL DEFAULT 'website',
  reviewed_at TEXT DEFAULT '',
  reviewed_by TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_reviews_product_status_created
  ON product_reviews (product_key, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_reviews_status_created
  ON product_reviews (status, created_at DESC);
