-- Keep existing immutable receipts intact. Legacy receipts represent line one.
-- proof_ref remains unique per lot, original_proof_ref preserves multi-line input.
ALTER TABLE wholesale_offsite_receipts ADD COLUMN original_proof_ref TEXT;
ALTER TABLE wholesale_offsite_receipts ADD COLUMN proof_key TEXT;
ALTER TABLE wholesale_offsite_receipts ADD COLUMN proof_line INTEGER NOT NULL DEFAULT 1 CHECK(proof_line BETWEEN 1 AND 1000000000);
CREATE UNIQUE INDEX uq_offsite_proof ON wholesale_offsite_receipts(return_id,proof_key,proof_line) WHERE proof_key IS NOT NULL;

-- One bank movement across both refund entry points. The existing finance
-- entries/bank events remain the only money postings, including reversals.
CREATE TABLE wholesale_refund_claims (
 reference_key TEXT PRIMARY KEY NOT NULL CHECK(length(reference_key)>0),
 reference TEXT NOT NULL,customer_id TEXT NOT NULL REFERENCES wholesale_customers(id),
 amount INTEGER NOT NULL CHECK(amount>0),business_date TEXT NOT NULL,
 parts_json TEXT NOT NULL CHECK(json_valid(parts_json) AND json_type(parts_json)='array' AND json_array_length(parts_json) BETWEEN 1 AND 50),
 actor_id TEXT NOT NULL REFERENCES users(id),created_at TEXT NOT NULL
);
CREATE TRIGGER guard_refund_claim BEFORE INSERT ON wholesale_refund_claims
 WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
 OR NEW.amount IS NOT (SELECT sum(json_extract(value,'$.amount')) FROM json_each(NEW.parts_json))
 OR EXISTS(SELECT 1 FROM json_each(NEW.parts_json) WHERE json_type(value,'$.amount') IS NOT 'integer' OR json_extract(value,'$.amount')<=0)
 BEGIN SELECT RAISE(ABORT,'guard_refund_claim'); END;
CREATE TRIGGER immutable_refund_claim_update BEFORE UPDATE ON wholesale_refund_claims BEGIN SELECT RAISE(ABORT,'immutable refund claim'); END;
CREATE TRIGGER immutable_refund_claim_delete BEFORE DELETE ON wholesale_refund_claims BEGIN SELECT RAISE(ABORT,'immutable refund claim'); END;
