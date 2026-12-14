-- Outbound correspondence only. Never change the original shipment, quota rule or ERP stock.
CREATE TABLE qianyi_warehouse_aliases (
 alias_key TEXT PRIMARY KEY, alias TEXT NOT NULL, warehouse_id TEXT NOT NULL, warehouse_name TEXT NOT NULL,
 revision TEXT NOT NULL, previous_run TEXT NOT NULL,
 actor_id TEXT NOT NULL REFERENCES users(id), updated_at TEXT NOT NULL
);
CREATE TABLE qianyi_outbound_refs (
 shipment_key TEXT PRIMARY KEY, original_hash TEXT NOT NULL, warehouse_id TEXT NOT NULL, warehouse_name TEXT NOT NULL,
 bill_number TEXT NOT NULL, log_date TEXT NOT NULL DEFAULT '', previous_run TEXT NOT NULL,
 origin TEXT NOT NULL CHECK(origin IN ('alias','manual')), revision TEXT NOT NULL,
 actor_id TEXT NOT NULL REFERENCES users(id), updated_at TEXT NOT NULL
);
CREATE INDEX qianyi_log_by_window ON qianyi_inventory_logs(warehouse_id,substr(operated_at,1,10));
CREATE TRIGGER maintenance_qianyi_warehouse_aliases_insert BEFORE INSERT ON qianyi_warehouse_aliases WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_qianyi_warehouse_aliases_insert AFTER INSERT ON qianyi_warehouse_aliases BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER maintenance_qianyi_warehouse_aliases_update BEFORE UPDATE ON qianyi_warehouse_aliases WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_qianyi_warehouse_aliases_update AFTER UPDATE ON qianyi_warehouse_aliases BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER maintenance_qianyi_warehouse_aliases_delete BEFORE DELETE ON qianyi_warehouse_aliases WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_qianyi_warehouse_aliases_delete AFTER DELETE ON qianyi_warehouse_aliases BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER maintenance_qianyi_outbound_refs_insert BEFORE INSERT ON qianyi_outbound_refs WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_qianyi_outbound_refs_insert AFTER INSERT ON qianyi_outbound_refs BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER maintenance_qianyi_outbound_refs_update BEFORE UPDATE ON qianyi_outbound_refs WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_qianyi_outbound_refs_update AFTER UPDATE ON qianyi_outbound_refs BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER maintenance_qianyi_outbound_refs_delete BEFORE DELETE ON qianyi_outbound_refs WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_qianyi_outbound_refs_delete AFTER DELETE ON qianyi_outbound_refs BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
