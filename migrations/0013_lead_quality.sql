-- Lead quality feedback loop: dashboard quality update -> Meta CAPI stage event
-- Runtime par functions/api/_lib/lead-quality.js bhi ye columns ensure karta hai,
-- isliye migration miss ho jaye to bhi feature chalta rahega. Ye file D1 par
-- manually apply karne ke liye reference hai:
--   npx wrangler d1 execute avnideep-orders --file=migrations/0013_lead_quality.sql
ALTER TABLE orders ADD COLUMN lead_quality TEXT DEFAULT '';
ALTER TABLE orders ADD COLUMN lead_quality_reason TEXT DEFAULT '';
ALTER TABLE orders ADD COLUMN meta_quality_event TEXT DEFAULT '';
ALTER TABLE orders ADD COLUMN meta_quality_event_id TEXT DEFAULT '';
ALTER TABLE orders ADD COLUMN meta_quality_sent_at TEXT DEFAULT '';
ALTER TABLE orders ADD COLUMN meta_quality_status TEXT DEFAULT '';
