-- Existing returns are immutable. Their original reference is compared in the
-- application with the same normalization as new rows, and a default line of 1.
ALTER TABLE wholesale_returns ADD COLUMN proof_key TEXT;
ALTER TABLE wholesale_returns ADD COLUMN proof_line INTEGER NOT NULL DEFAULT 1
 CHECK(typeof(proof_line)='integer' AND proof_line BETWEEN 1 AND 1000000000);
CREATE UNIQUE INDEX uq_wh_return_proof ON wholesale_returns(order_item_id,proof_key,proof_line)
 WHERE proof_key IS NOT NULL;
