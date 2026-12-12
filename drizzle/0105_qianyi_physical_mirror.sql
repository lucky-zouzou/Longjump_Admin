-- Physical observations are independent of channel quota and workflow checks.
CREATE TABLE qianyi_physical_stock (
 site TEXT NOT NULL, sku TEXT NOT NULL,
 total INTEGER NOT NULL, available INTEGER NOT NULL, allocated INTEGER NOT NULL, unavailable INTEGER NOT NULL,
 last_seen_at TEXT NOT NULL, last_seen_run TEXT NOT NULL,
 checked_at TEXT NOT NULL, checked_run TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('current','missing')),
 PRIMARY KEY(site,sku)
);
CREATE TABLE qianyi_quota_state (
 site TEXT NOT NULL, sku TEXT NOT NULL, channel TEXT NOT NULL,
 allocated_qty INTEGER NOT NULL CHECK(allocated_qty>=0), pending_outbound_qty INTEGER NOT NULL CHECK(pending_outbound_qty>=0),
 issue TEXT NOT NULL DEFAULT '', source_run TEXT NOT NULL, updated_at TEXT NOT NULL,
 PRIMARY KEY(site,sku,channel)
);
CREATE TABLE qianyi_inventory_logs (
 source_key TEXT PRIMARY KEY, warehouse_id TEXT NOT NULL, warehouse_name TEXT NOT NULL,
 site TEXT NOT NULL, sku TEXT NOT NULL, bill_number TEXT NOT NULL,
 qty_delta INTEGER NOT NULL, operated_at TEXT NOT NULL, source_hash TEXT NOT NULL,
 payload_json TEXT NOT NULL, run_id TEXT NOT NULL, fetched_at TEXT NOT NULL
);
CREATE INDEX qianyi_inventory_logs_bill ON qianyi_inventory_logs(site,bill_number,sku);
CREATE TABLE qianyi_outbound_matches (
 shipment_key TEXT PRIMARY KEY, local_hash TEXT NOT NULL, source_hash TEXT NOT NULL,
 log_keys_json TEXT NOT NULL, movement_ids_json TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('matched','changed')), matched_at TEXT NOT NULL, run_id TEXT NOT NULL
);
CREATE TABLE qianyi_outbound_claims (
 source_key TEXT PRIMARY KEY REFERENCES qianyi_inventory_logs(source_key),
 shipment_key TEXT NOT NULL REFERENCES qianyi_outbound_matches(shipment_key)
);
ALTER TABLE marketing_sample_shipments ADD COLUMN erp_bill_number TEXT NOT NULL DEFAULT '';
ALTER TABLE marketing_sample_shipments ADD COLUMN erp_warehouse TEXT NOT NULL DEFAULT '';
ALTER TABLE wholesale_shipments ADD COLUMN erp_bill_number TEXT NOT NULL DEFAULT '';
ALTER TABLE wholesale_shipments ADD COLUMN erp_warehouse TEXT NOT NULL DEFAULT '';
-- Historical balances remain inspectable but cannot authorize a new reservation
-- or dispatch after a complete ERP read explicitly marks the SKU absent.
CREATE TRIGGER qianyi_missing_stock_guard BEFORE UPDATE ON inventory_balances
WHEN EXISTS(SELECT 1 FROM qianyi_settings WHERE id=1 AND stock_source='qianyi')
 AND NOT EXISTS(SELECT 1 FROM qianyi_physical_stock p WHERE p.site=OLD.site AND p.sku=OLD.sku AND p.state='current')
 AND (NEW.reserved_qty>OLD.reserved_qty OR NEW.qty<OLD.qty)
BEGIN SELECT RAISE(ABORT,'guard_qianyi_source_missing'); END;

CREATE TABLE qianyi_warehouse_stock_seen (
 warehouse_id TEXT NOT NULL,site TEXT NOT NULL,sku TEXT NOT NULL,last_seen_run TEXT NOT NULL,
 PRIMARY KEY(warehouse_id,sku)
);
CREATE TRIGGER qianyi_missing_stock_insert BEFORE INSERT ON inventory_balances
WHEN EXISTS(SELECT 1 FROM qianyi_settings WHERE id=1 AND stock_source='qianyi')
 AND NOT EXISTS(SELECT 1 FROM qianyi_physical_stock p WHERE p.site=NEW.site AND p.sku=NEW.sku AND p.state='current')
 AND (NEW.reserved_qty>0 OR NEW.qty<0)
BEGIN SELECT RAISE(ABORT,'guard_qianyi_source_missing'); END;
CREATE TRIGGER maintenance_qianyi_physical_stock_insert BEFORE INSERT ON qianyi_physical_stock WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_qianyi_physical_stock_insert AFTER INSERT ON qianyi_physical_stock BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER clock_qianyi_physical_stock_insert AFTER INSERT ON qianyi_physical_stock BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER maintenance_qianyi_physical_stock_update BEFORE UPDATE ON qianyi_physical_stock WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_qianyi_physical_stock_update AFTER UPDATE ON qianyi_physical_stock BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER clock_qianyi_physical_stock_update AFTER UPDATE ON qianyi_physical_stock BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER maintenance_qianyi_physical_stock_delete BEFORE DELETE ON qianyi_physical_stock WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_qianyi_physical_stock_delete AFTER DELETE ON qianyi_physical_stock BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER clock_qianyi_physical_stock_delete AFTER DELETE ON qianyi_physical_stock BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER maintenance_qianyi_quota_state_insert BEFORE INSERT ON qianyi_quota_state WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_qianyi_quota_state_insert AFTER INSERT ON qianyi_quota_state BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER maintenance_qianyi_quota_state_update BEFORE UPDATE ON qianyi_quota_state WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_qianyi_quota_state_update AFTER UPDATE ON qianyi_quota_state BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER maintenance_qianyi_quota_state_delete BEFORE DELETE ON qianyi_quota_state WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_qianyi_quota_state_delete AFTER DELETE ON qianyi_quota_state BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER maintenance_qianyi_inventory_logs_insert BEFORE INSERT ON qianyi_inventory_logs WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_qianyi_inventory_logs_insert AFTER INSERT ON qianyi_inventory_logs BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER maintenance_qianyi_inventory_logs_update BEFORE UPDATE ON qianyi_inventory_logs WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_qianyi_inventory_logs_update AFTER UPDATE ON qianyi_inventory_logs BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER maintenance_qianyi_inventory_logs_delete BEFORE DELETE ON qianyi_inventory_logs WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_qianyi_inventory_logs_delete AFTER DELETE ON qianyi_inventory_logs BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER maintenance_qianyi_outbound_matches_insert BEFORE INSERT ON qianyi_outbound_matches WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_qianyi_outbound_matches_insert AFTER INSERT ON qianyi_outbound_matches BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER maintenance_qianyi_outbound_matches_update BEFORE UPDATE ON qianyi_outbound_matches WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_qianyi_outbound_matches_update AFTER UPDATE ON qianyi_outbound_matches BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER maintenance_qianyi_outbound_matches_delete BEFORE DELETE ON qianyi_outbound_matches WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_qianyi_outbound_matches_delete AFTER DELETE ON qianyi_outbound_matches BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER maintenance_qianyi_outbound_claims_insert BEFORE INSERT ON qianyi_outbound_claims WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_qianyi_outbound_claims_insert AFTER INSERT ON qianyi_outbound_claims BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER maintenance_qianyi_outbound_claims_update BEFORE UPDATE ON qianyi_outbound_claims WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_qianyi_outbound_claims_update AFTER UPDATE ON qianyi_outbound_claims BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER maintenance_qianyi_outbound_claims_delete BEFORE DELETE ON qianyi_outbound_claims WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_qianyi_outbound_claims_delete AFTER DELETE ON qianyi_outbound_claims BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER maintenance_qianyi_warehouse_stock_seen_insert BEFORE INSERT ON qianyi_warehouse_stock_seen WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_qianyi_warehouse_stock_seen_insert AFTER INSERT ON qianyi_warehouse_stock_seen BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER maintenance_qianyi_warehouse_stock_seen_update BEFORE UPDATE ON qianyi_warehouse_stock_seen WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_qianyi_warehouse_stock_seen_update AFTER UPDATE ON qianyi_warehouse_stock_seen BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER maintenance_qianyi_warehouse_stock_seen_delete BEFORE DELETE ON qianyi_warehouse_stock_seen WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_qianyi_warehouse_stock_seen_delete AFTER DELETE ON qianyi_warehouse_stock_seen BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;

-- Quota consumption changes immediately after local dispatch; it is not a
-- second physical-stock entry. The next mirror refresh reconciles the hold.
CREATE TRIGGER qianyi_local_outbound_quota AFTER INSERT ON inventory_movements
WHEN NEW.reference_type IN ('营销寄样','线下批发') AND NEW.qty_delta<0
 AND EXISTS(SELECT 1 FROM qianyi_settings WHERE id=1 AND stock_source='qianyi')
BEGIN UPDATE qianyi_quota_state SET pending_outbound_qty=pending_outbound_qty-NEW.qty_delta WHERE site=NEW.site AND sku=NEW.sku AND channel=NEW.channel; END;
CREATE TRIGGER qianyi_manual_transfer_quota AFTER INSERT ON inventory_movements
WHEN NEW.reference_type='渠道库存调拨'
 AND EXISTS(SELECT 1 FROM qianyi_settings WHERE id=1 AND stock_source='qianyi')
BEGIN UPDATE qianyi_quota_state SET allocated_qty=MAX(0,allocated_qty+NEW.qty_delta) WHERE site=NEW.site AND sku=NEW.sku AND channel=NEW.channel; END;

CREATE TRIGGER qianyi_no_local_count BEFORE INSERT ON inventory_movements
WHEN NEW.reference_type IN ('盘点单','盘点差异单') AND EXISTS(SELECT 1 FROM qianyi_settings WHERE id=1 AND stock_source='qianyi')
BEGIN SELECT RAISE(ABORT,'guard_qianyi_no_local_count'); END;

CREATE TABLE qianyi_outbound_reviews (
 shipment_key TEXT NOT NULL,site TEXT NOT NULL,sku TEXT NOT NULL,local_hash TEXT NOT NULL,source_hash TEXT NOT NULL,
 confirmation_id TEXT NOT NULL REFERENCES qianyi_stock_confirmations(id),
 PRIMARY KEY(shipment_key,site,sku)
);
CREATE TRIGGER maintenance_qianyi_outbound_reviews_insert BEFORE INSERT ON qianyi_outbound_reviews WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_qianyi_outbound_reviews_insert AFTER INSERT ON qianyi_outbound_reviews BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER maintenance_qianyi_outbound_reviews_update BEFORE UPDATE ON qianyi_outbound_reviews WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_qianyi_outbound_reviews_update AFTER UPDATE ON qianyi_outbound_reviews BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER maintenance_qianyi_outbound_reviews_delete BEFORE DELETE ON qianyi_outbound_reviews WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_qianyi_outbound_reviews_delete AFTER DELETE ON qianyi_outbound_reviews BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
