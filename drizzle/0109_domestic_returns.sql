-- Original shipment, contract, receipts and cash entries stay immutable.
CREATE TABLE domestic_returns (
 id TEXT PRIMARY KEY,order_id TEXT NOT NULL REFERENCES domestic_orders(id),line_id TEXT NOT NULL REFERENCES domestic_shipment_lines(id),
 qty INTEGER NOT NULL CHECK(qty>0),unsigned_qty INTEGER NOT NULL CHECK(unsigned_qty BETWEEN 0 AND qty),
 proof_id TEXT NOT NULL REFERENCES domestic_files(id),reason TEXT NOT NULL,
 actor_id TEXT NOT NULL REFERENCES users(id),created_at TEXT NOT NULL,UNIQUE(line_id,proof_id)
);
CREATE INDEX domestic_return_order ON domestic_returns(order_id);
CREATE TABLE domestic_return_receipts (
 return_id TEXT PRIMARY KEY REFERENCES domestic_returns(id),qc TEXT NOT NULL CHECK(qc IN ('accepted','damaged','rejected')),
 business_date TEXT NOT NULL,proof_id TEXT NOT NULL REFERENCES domestic_files(id),reason TEXT NOT NULL,
 actor_id TEXT NOT NULL REFERENCES users(id),created_at TEXT NOT NULL
);
CREATE TABLE domestic_return_credits (
 return_id TEXT PRIMARY KEY REFERENCES domestic_return_receipts(return_id),sold_qty INTEGER NOT NULL CHECK(sold_qty>=0),
 business_date TEXT NOT NULL,proof_id TEXT NOT NULL REFERENCES domestic_files(id),reason TEXT NOT NULL,
 actor_id TEXT NOT NULL REFERENCES users(id),created_at TEXT NOT NULL
);
CREATE VIEW domestic_return_status AS
 SELECT r.*,l.item_id,i.sku,s.shipment_no,s.business_date ship_date,b.qc,b.business_date received_date,b.reason receipt_note,b.proof_id receipt_proof,b.actor_id receiver,
 c.business_date credit_date,c.sold_qty,c.reason credit_note,c.proof_id credit_proof,c.actor_id reviewer,
 CASE WHEN b.qc='rejected' THEN 'rejected' WHEN c.return_id IS NOT NULL THEN 'credited' WHEN b.return_id IS NOT NULL THEN 'received' ELSE 'requested' END state
 FROM domestic_returns r JOIN domestic_shipment_lines l ON l.id=r.line_id JOIN domestic_order_items i ON i.id=l.item_id
 JOIN domestic_shipments s ON s.id=l.shipment_id LEFT JOIN domestic_return_receipts b ON b.return_id=r.id LEFT JOIN domestic_return_credits c ON c.return_id=r.id;
CREATE VIEW domestic_net_items AS
 SELECT i.*,COALESCE(r.qty,0) returned_qty,COALESCE(r.unsigned,0) unsigned_returned,COALESCE(r.sold,0) sold_returned
 FROM domestic_order_items i LEFT JOIN (
 SELECT item_id,SUM(qty) qty,SUM(unsigned_qty) unsigned,SUM(sold_qty) sold FROM domestic_return_status WHERE state='credited' GROUP BY item_id
 ) r ON r.item_id=i.id;
CREATE VIEW domestic_returnable_lines AS
 SELECT l.*,l.qty-COALESCE(r.qty,0) returnable_qty,l.qty-l.received_qty-COALESCE(r.unsigned,0) unsigned_remaining
 FROM domestic_shipment_lines l LEFT JOIN (
 SELECT line_id,SUM(qty) qty,SUM(unsigned_qty) unsigned FROM domestic_return_status WHERE state<>'rejected' GROUP BY line_id
 ) r ON r.line_id=l.id;
CREATE TRIGGER period_domestic_return_credit BEFORE INSERT ON domestic_return_credits
 WHEN EXISTS(SELECT 1 FROM finance_period_events p WHERE p.revision=(SELECT MAX(x.revision) FROM finance_period_events x WHERE x.month=p.month) AND p.status='closed' AND substr(NEW.business_date,1,7)<=p.month)
 BEGIN SELECT RAISE(ABORT,'closed finance period'); END;
CREATE TRIGGER finance_domestic_returns_insert AFTER INSERT ON domestic_returns BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER immutable_domestic_returns_update BEFORE UPDATE ON domestic_returns BEGIN SELECT RAISE(ABORT,'immutable_domestic_fact'); END;
CREATE TRIGGER immutable_domestic_returns_delete BEFORE DELETE ON domestic_returns BEGIN SELECT RAISE(ABORT,'immutable_domestic_fact'); END;
CREATE TRIGGER guard_maintenance_domestic_returns_insert BEFORE INSERT ON domestic_returns WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER finance_domestic_return_receipts_insert AFTER INSERT ON domestic_return_receipts BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER immutable_domestic_return_receipts_update BEFORE UPDATE ON domestic_return_receipts BEGIN SELECT RAISE(ABORT,'immutable_domestic_fact'); END;
CREATE TRIGGER immutable_domestic_return_receipts_delete BEFORE DELETE ON domestic_return_receipts BEGIN SELECT RAISE(ABORT,'immutable_domestic_fact'); END;
CREATE TRIGGER guard_maintenance_domestic_return_receipts_insert BEFORE INSERT ON domestic_return_receipts WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER finance_domestic_return_credits_insert AFTER INSERT ON domestic_return_credits BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER immutable_domestic_return_credits_update BEFORE UPDATE ON domestic_return_credits BEGIN SELECT RAISE(ABORT,'immutable_domestic_fact'); END;
CREATE TRIGGER immutable_domestic_return_credits_delete BEFORE DELETE ON domestic_return_credits BEGIN SELECT RAISE(ABORT,'immutable_domestic_fact'); END;
CREATE TRIGGER guard_maintenance_domestic_return_credits_insert BEFORE INSERT ON domestic_return_credits WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
