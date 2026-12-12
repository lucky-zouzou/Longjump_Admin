-- A financial acknowledgement of an existing physical receipt never posts stock.
ALTER TABLE wholesale_returns ADD COLUMN warehouse_receipt_id TEXT REFERENCES warehouse_return_receipts(id);
CREATE UNIQUE INDEX wholesale_return_warehouse_receipt ON wholesale_returns(warehouse_receipt_id) WHERE warehouse_receipt_id IS NOT NULL;
CREATE TABLE warehouse_return_finance (
 id TEXT PRIMARY KEY,receipt_id TEXT NOT NULL REFERENCES warehouse_return_receipts(id),revision INTEGER NOT NULL,
 status TEXT NOT NULL CHECK(status IN('pending','approved','rejected')),business_date TEXT NOT NULL,
 sold_qty INTEGER NOT NULL CHECK(sold_qty>=0),source_hash TEXT NOT NULL,evidence TEXT NOT NULL,
 writer_id TEXT NOT NULL REFERENCES users(id),reviewer_id TEXT REFERENCES users(id),review_evidence TEXT NOT NULL DEFAULT '',
 created_at TEXT NOT NULL,reviewed_at TEXT NOT NULL DEFAULT '',UNIQUE(receipt_id,revision),CHECK(reviewer_id IS NULL OR reviewer_id<>writer_id)
);
CREATE UNIQUE INDEX warehouse_return_finance_pending ON warehouse_return_finance(receipt_id) WHERE status='pending';
CREATE UNIQUE INDEX warehouse_return_finance_approved ON warehouse_return_finance(receipt_id) WHERE status='approved';
CREATE TABLE warehouse_return_refund_links (
 id TEXT PRIMARY KEY,receipt_id TEXT NOT NULL REFERENCES warehouse_return_receipts(id),
 refund_id TEXT NOT NULL REFERENCES wholesale_finance_entries(id),original_receipt_id TEXT NOT NULL REFERENCES wholesale_finance_entries(id),
 amount INTEGER NOT NULL CHECK(amount>0),evidence TEXT NOT NULL,actor_id TEXT NOT NULL REFERENCES users(id),created_at TEXT NOT NULL
);
CREATE TABLE warehouse_return_finance_operations(id TEXT PRIMARY KEY,actor_id TEXT NOT NULL REFERENCES users(id),payload_json TEXT NOT NULL,result_id TEXT NOT NULL);
DROP TRIGGER warehouse_return_wholesale_cap;
CREATE TRIGGER warehouse_return_wholesale_cap BEFORE INSERT ON warehouse_return_receipts WHEN NEW.source_kind='wholesale'
BEGIN
 SELECT CASE WHEN NEW.qty+COALESCE((SELECT SUM(qty) FROM warehouse_return_receipts WHERE source_kind='wholesale' AND source_id=NEW.source_id),0)+COALESCE((SELECT SUM(qty) FROM wholesale_returns WHERE order_item_id=NEW.source_id AND warehouse_receipt_id IS NULL),0)>COALESCE((SELECT shipped_qty FROM wholesale_order_items WHERE id=NEW.source_id),0) THEN RAISE(ABORT,'guard_warehouse_return_exceeds_shipped') END;
END;
DROP TRIGGER warehouse_legacy_return_cap;
CREATE TRIGGER warehouse_legacy_return_cap BEFORE INSERT ON wholesale_returns WHEN NEW.warehouse_receipt_id IS NULL
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM warehouse_return_receipts WHERE source_kind='wholesale' AND source_id=NEW.order_item_id) THEN RAISE(ABORT,'guard_warehouse_return_exceeds_shipped: use warehouse receipt and finance review') END;
 SELECT CASE WHEN NEW.qty+COALESCE((SELECT SUM(qty) FROM warehouse_return_receipts WHERE source_kind='wholesale' AND source_id=NEW.order_item_id),0)+COALESCE((SELECT SUM(qty) FROM wholesale_returns WHERE order_item_id=NEW.order_item_id AND warehouse_receipt_id IS NULL),0)>COALESCE((SELECT shipped_qty FROM wholesale_order_items WHERE id=NEW.order_item_id),0) THEN RAISE(ABORT,'guard_warehouse_return_exceeds_shipped') END;
END;
CREATE TRIGGER warehouse_financial_return_source BEFORE INSERT ON wholesale_returns WHEN NEW.warehouse_receipt_id IS NOT NULL
BEGIN
 SELECT CASE WHEN NEW.allocations_json<>'[]' OR NEW.resellable<>0 OR NOT EXISTS(SELECT 1 FROM warehouse_return_receipts r JOIN wholesale_order_items i ON i.id=r.source_id JOIN warehouse_return_finance f ON f.receipt_id=r.id WHERE r.id=NEW.warehouse_receipt_id AND r.source_kind='wholesale' AND i.id=NEW.order_item_id AND i.order_id=NEW.order_id AND r.qty=NEW.qty AND NEW.amount=r.qty*i.unit_price AND f.status='approved' AND f.business_date=NEW.business_date AND f.sold_qty=NEW.consignment_sold_qty) THEN RAISE(ABORT,'guard_warehouse_financial_return_source') END;
END;
CREATE TRIGGER warehouse_finance_evidence_immutable BEFORE UPDATE ON warehouse_return_finance
WHEN OLD.status<>'pending' OR NEW.receipt_id<>OLD.receipt_id OR NEW.revision<>OLD.revision OR NEW.business_date<>OLD.business_date OR NEW.sold_qty<>OLD.sold_qty OR NEW.source_hash<>OLD.source_hash OR NEW.evidence<>OLD.evidence OR NEW.writer_id<>OLD.writer_id OR NEW.status NOT IN('approved','rejected') OR NEW.reviewer_id IS NULL OR NEW.review_evidence=''
BEGIN SELECT RAISE(ABORT,'immutable warehouse return finance'); END;
CREATE TRIGGER warehouse_finance_no_delete BEFORE DELETE ON warehouse_return_finance BEGIN SELECT RAISE(ABORT,'immutable warehouse return finance'); END;
CREATE TRIGGER maintenance_warehouse_return_finance_insert BEFORE INSERT ON warehouse_return_finance WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_warehouse_return_finance_insert AFTER INSERT ON warehouse_return_finance BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER maintenance_warehouse_return_finance_update BEFORE UPDATE ON warehouse_return_finance WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_warehouse_return_finance_update AFTER UPDATE ON warehouse_return_finance BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER maintenance_warehouse_return_finance_delete BEFORE DELETE ON warehouse_return_finance WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_warehouse_return_finance_delete AFTER DELETE ON warehouse_return_finance BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER maintenance_warehouse_return_refund_links_insert BEFORE INSERT ON warehouse_return_refund_links WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_warehouse_return_refund_links_insert AFTER INSERT ON warehouse_return_refund_links BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER maintenance_warehouse_return_refund_links_update BEFORE UPDATE ON warehouse_return_refund_links WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_warehouse_return_refund_links_update AFTER UPDATE ON warehouse_return_refund_links BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER maintenance_warehouse_return_refund_links_delete BEFORE DELETE ON warehouse_return_refund_links WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_warehouse_return_refund_links_delete AFTER DELETE ON warehouse_return_refund_links BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER immutable_warehouse_return_refund_links_update BEFORE UPDATE ON warehouse_return_refund_links BEGIN SELECT RAISE(ABORT,'immutable warehouse return financial evidence'); END;
CREATE TRIGGER immutable_warehouse_return_refund_links_delete BEFORE DELETE ON warehouse_return_refund_links BEGIN SELECT RAISE(ABORT,'immutable warehouse return financial evidence'); END;
CREATE TRIGGER maintenance_warehouse_return_finance_operations_insert BEFORE INSERT ON warehouse_return_finance_operations WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_warehouse_return_finance_operations_insert AFTER INSERT ON warehouse_return_finance_operations BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER maintenance_warehouse_return_finance_operations_update BEFORE UPDATE ON warehouse_return_finance_operations WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_warehouse_return_finance_operations_update AFTER UPDATE ON warehouse_return_finance_operations BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER maintenance_warehouse_return_finance_operations_delete BEFORE DELETE ON warehouse_return_finance_operations WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_warehouse_return_finance_operations_delete AFTER DELETE ON warehouse_return_finance_operations BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER immutable_warehouse_return_finance_operations_update BEFORE UPDATE ON warehouse_return_finance_operations BEGIN SELECT RAISE(ABORT,'immutable warehouse return financial evidence'); END;
CREATE TRIGGER immutable_warehouse_return_finance_operations_delete BEFORE DELETE ON warehouse_return_finance_operations BEGIN SELECT RAISE(ABORT,'immutable warehouse return financial evidence'); END;

-- Both workflows refer to the same posted bank refunds. Without a unique
-- physical-return equivalence, keep the voucher in one allocation workflow.
-- Database guards cover interleaved callers even if either screen is stale.
CREATE TRIGGER warehouse_refund_distribution_exclusive BEFORE INSERT ON warehouse_return_refund_links
WHEN EXISTS(SELECT 1 FROM distributor_refund_allocations WHERE kind='refund' AND source_id=NEW.refund_id)
BEGIN SELECT RAISE(ABORT,'guard_refund_already_allocated_to_distributor'); END;
CREATE TRIGGER distributor_refund_warehouse_exclusive_insert BEFORE INSERT ON distributor_refund_allocations
WHEN NEW.kind='refund' AND EXISTS(SELECT 1 FROM warehouse_return_refund_links WHERE refund_id=NEW.source_id)
BEGIN SELECT RAISE(ABORT,'guard_refund_already_linked_to_warehouse'); END;
CREATE TRIGGER distributor_refund_warehouse_exclusive_update BEFORE UPDATE ON distributor_refund_allocations
WHEN NEW.kind='refund' AND EXISTS(SELECT 1 FROM warehouse_return_refund_links WHERE refund_id=NEW.source_id)
BEGIN SELECT RAISE(ABORT,'guard_refund_already_linked_to_warehouse'); END;
CREATE TRIGGER clock_distributor_refund_allocations_insert AFTER INSERT ON distributor_refund_allocations
BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER clock_distributor_refund_allocations_update AFTER UPDATE ON distributor_refund_allocations
BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER clock_distributor_refund_allocations_delete AFTER DELETE ON distributor_refund_allocations
BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
