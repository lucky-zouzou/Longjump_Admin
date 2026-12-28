-- Append a compensating cash event, never rewrite the original bank proof.
ALTER TABLE wholesale_bank_events ADD COLUMN reverses_id TEXT REFERENCES wholesale_bank_events(id);
CREATE UNIQUE INDEX uq_bank_refund_reversal ON wholesale_bank_events(reverses_id) WHERE reverses_id IS NOT NULL;
CREATE TRIGGER guard_bank_refund_reversal BEFORE INSERT ON wholesale_bank_events
WHEN (NEW.kind='refund_void' AND NOT EXISTS (
  SELECT 1 FROM wholesale_bank_events b WHERE b.id=NEW.reverses_id AND b.kind='refund'
  AND b.receipt_id=NEW.receipt_id AND b.amount=NEW.amount AND b.business_date<=NEW.business_date
)) OR (NEW.kind<>'refund_void' AND NEW.reverses_id IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'guard_bank_refund_reversal'); END;
