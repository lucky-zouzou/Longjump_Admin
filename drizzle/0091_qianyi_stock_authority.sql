ALTER TABLE qianyi_settings ADD COLUMN stock_source TEXT NOT NULL DEFAULT 'local' CHECK(stock_source IN('local','qianyi'));
ALTER TABLE qianyi_settings ADD COLUMN warehouse_rules_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE qianyi_settings ADD COLUMN excluded_skus_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE sales_imports ADD COLUMN inventory_effect TEXT NOT NULL DEFAULT 'deduct' CHECK(inventory_effect IN('deduct','external'));
CREATE TABLE qianyi_stock_pools (
 site TEXT NOT NULL,sku TEXT NOT NULL,
 total INTEGER NOT NULL,available INTEGER NOT NULL,allocated INTEGER NOT NULL,unavailable INTEGER NOT NULL,
 tiktok_qty INTEGER NOT NULL,shopee_qty INTEGER NOT NULL,
 movement_cursor INTEGER NOT NULL DEFAULT 0,snapshot_run_id TEXT NOT NULL,
 applied_at TEXT NOT NULL DEFAULT '',external_allocated INTEGER NOT NULL DEFAULT 0,external_unavailable INTEGER NOT NULL DEFAULT 0,status TEXT NOT NULL,issue TEXT NOT NULL DEFAULT '',
 PRIMARY KEY(site,sku)
);
CREATE TABLE qianyi_stock_confirmations (
 id TEXT PRIMARY KEY,site TEXT NOT NULL,sku TEXT NOT NULL,snapshot_run_id TEXT NOT NULL,
 movement_cursor INTEGER NOT NULL,evidence TEXT NOT NULL,actor_id TEXT NOT NULL REFERENCES users(id),created_at TEXT NOT NULL
);
CREATE INDEX qianyi_stock_confirmation_scope ON qianyi_stock_confirmations(site,sku,created_at);
CREATE INDEX inventory_movement_stock_scope ON inventory_movements(site,sku,created_at);
CREATE TRIGGER maintenance_qianyi_stock_pools_insert BEFORE INSERT ON qianyi_stock_pools WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER maintenance_qianyi_stock_pools_update BEFORE UPDATE ON qianyi_stock_pools WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER maintenance_qianyi_stock_pools_delete BEFORE DELETE ON qianyi_stock_pools WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER maintenance_qianyi_stock_confirmations_insert BEFORE INSERT ON qianyi_stock_confirmations WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER maintenance_qianyi_stock_confirmations_update BEFORE UPDATE ON qianyi_stock_confirmations WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER maintenance_qianyi_stock_confirmations_delete BEFORE DELETE ON qianyi_stock_confirmations WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TABLE qianyi_stock_reads (run_id TEXT PRIMARY KEY REFERENCES qianyi_runs(id),movement_cursor INTEGER NOT NULL,started_at TEXT NOT NULL);
CREATE TRIGGER maintenance_qianyi_stock_reads_insert BEFORE INSERT ON qianyi_stock_reads WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER maintenance_qianyi_stock_reads_update BEFORE UPDATE ON qianyi_stock_reads WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER maintenance_qianyi_stock_reads_delete BEFORE DELETE ON qianyi_stock_reads WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
