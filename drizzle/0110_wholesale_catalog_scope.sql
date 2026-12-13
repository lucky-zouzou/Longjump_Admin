-- Explicit wholesale membership follows catalog decisions, never online sales or stock.
-- Existing prices and historical orders retain their original validity.
CREATE TABLE wholesale_catalog_scope (
 sku TEXT NOT NULL REFERENCES sku_settings(sku),
 version INTEGER NOT NULL CHECK(version>0),
 listed INTEGER NOT NULL CHECK(listed IN(0,1)),
 reason TEXT NOT NULL,
 actor_id TEXT NOT NULL,
 created_at TEXT NOT NULL,
 PRIMARY KEY(sku,version)
);
CREATE TRIGGER wholesale_catalog_scope_no_update BEFORE UPDATE ON wholesale_catalog_scope BEGIN SELECT RAISE(ABORT,'immutable wholesale catalog scope'); END;
CREATE TRIGGER wholesale_catalog_scope_no_delete BEFORE DELETE ON wholesale_catalog_scope BEGIN SELECT RAISE(ABORT,'immutable wholesale catalog scope'); END;
CREATE TRIGGER maintenance_wholesale_catalog_scope_insert BEFORE INSERT ON wholesale_catalog_scope
WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_wholesale_scope AFTER INSERT ON wholesale_catalog_scope BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
-- Pending orders and special-price requests can create or remove demand.
CREATE TRIGGER closure_clock_wholesale_pending AFTER INSERT ON wholesale_order_items BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER closure_clock_wholesale_decided AFTER UPDATE OF status ON wholesale_orders WHEN OLD.status<>NEW.status BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER closure_clock_wholesale_request AFTER INSERT ON wholesale_price_requests BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER closure_clock_wholesale_request_decided AFTER UPDATE OF status ON wholesale_price_requests WHEN OLD.status<>NEW.status BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
