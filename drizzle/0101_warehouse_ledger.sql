-- Source-linked physical ledger. No legacy stock is copied or guessed here.
CREATE TABLE warehouse_owners (
 id TEXT PRIMARY KEY,code TEXT NOT NULL UNIQUE,name TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN('company','supplier')),evidence TEXT NOT NULL,
 actor_id TEXT NOT NULL REFERENCES users(id),created_at TEXT NOT NULL
);
CREATE TABLE warehouse_ledger_mappings (
 id TEXT PRIMARY KEY,source_key TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),
 status TEXT NOT NULL CHECK(status IN('pending','approved','rejected')),
 source_fingerprint TEXT NOT NULL,source_json TEXT NOT NULL,allocations_json TEXT NOT NULL,
 evidence TEXT NOT NULL,actor_id TEXT NOT NULL REFERENCES users(id),reviewer_id TEXT REFERENCES users(id),
 review_reason TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL,reviewed_at TEXT NOT NULL DEFAULT '',
 UNIQUE(source_key,revision),CHECK(reviewer_id IS NULL OR reviewer_id<>actor_id)
);
CREATE UNIQUE INDEX warehouse_mapping_pending ON warehouse_ledger_mappings(source_key) WHERE status='pending';
CREATE TABLE warehouse_return_receipts (
 id TEXT PRIMARY KEY,reference TEXT NOT NULL UNIQUE,source_key TEXT NOT NULL,source_json TEXT NOT NULL,
 source_kind TEXT NOT NULL CHECK(source_kind IN('wholesale','erp')),source_id TEXT NOT NULL,
 site TEXT NOT NULL,channel TEXT NOT NULL,sku TEXT NOT NULL,
 owner_id TEXT NOT NULL REFERENCES warehouse_owners(id),warehouse_key TEXT NOT NULL,lot_code TEXT NOT NULL,
 mode TEXT NOT NULL CHECK(mode IN('local','qianyi')),qty INTEGER NOT NULL CHECK(qty>0),
 inspected_qty INTEGER NOT NULL DEFAULT 0,released_qty INTEGER NOT NULL DEFAULT 0,
 quarantine_qty INTEGER NOT NULL DEFAULT 0,written_off_qty INTEGER NOT NULL DEFAULT 0,local_hold_qty INTEGER NOT NULL DEFAULT 0,
 status TEXT NOT NULL DEFAULT 'inspection' CHECK(status IN('inspection','quarantine','external_pending','completed')),
 version INTEGER NOT NULL DEFAULT 1,business_date TEXT NOT NULL,evidence TEXT NOT NULL,
 actor_id TEXT NOT NULL REFERENCES users(id),created_at TEXT NOT NULL,updated_at TEXT NOT NULL,
 CHECK(inspected_qty=released_qty+quarantine_qty+written_off_qty AND inspected_qty<=qty),
 CHECK(released_qty>=0 AND quarantine_qty>=0 AND written_off_qty>=0 AND local_hold_qty>=0 AND local_hold_qty<=qty),
 CHECK(mode='local' OR local_hold_qty=0)
);
CREATE INDEX warehouse_return_source ON warehouse_return_receipts(source_key);
CREATE INDEX warehouse_return_scope ON warehouse_return_receipts(site,channel,sku);
CREATE TABLE warehouse_return_events (
 id TEXT PRIMARY KEY,receipt_id TEXT NOT NULL REFERENCES warehouse_return_receipts(id),
 action TEXT NOT NULL,business_date TEXT NOT NULL,data_json TEXT NOT NULL,
 actor_id TEXT NOT NULL REFERENCES users(id),created_at TEXT NOT NULL
);
CREATE TABLE warehouse_ledger_operations (
 id TEXT PRIMARY KEY,actor_id TEXT NOT NULL REFERENCES users(id),payload_json TEXT NOT NULL,result_id TEXT NOT NULL,created_at TEXT NOT NULL
);
-- A legacy return and a unified warehouse receipt cannot both consume the same shipped unit.
CREATE TRIGGER warehouse_return_wholesale_cap BEFORE INSERT ON warehouse_return_receipts WHEN NEW.source_kind='wholesale'
BEGIN
 SELECT CASE WHEN NEW.qty+COALESCE((SELECT SUM(qty) FROM warehouse_return_receipts WHERE source_kind='wholesale' AND source_id=NEW.source_id),0)+COALESCE((SELECT SUM(qty) FROM wholesale_returns WHERE order_item_id=NEW.source_id),0)>COALESCE((SELECT shipped_qty FROM wholesale_order_items WHERE id=NEW.source_id),0) THEN RAISE(ABORT,'guard_warehouse_return_exceeds_shipped') END;
END;
CREATE TRIGGER warehouse_legacy_return_cap BEFORE INSERT ON wholesale_returns
BEGIN
 SELECT CASE WHEN NEW.qty+COALESCE((SELECT SUM(qty) FROM warehouse_return_receipts WHERE source_kind='wholesale' AND source_id=NEW.order_item_id),0)+COALESCE((SELECT SUM(qty) FROM wholesale_returns WHERE order_item_id=NEW.order_item_id),0)>COALESCE((SELECT shipped_qty FROM wholesale_order_items WHERE id=NEW.order_item_id),0) THEN RAISE(ABORT,'guard_warehouse_return_exceeds_shipped') END;
END;
CREATE TRIGGER warehouse_return_identity_immutable BEFORE UPDATE ON warehouse_return_receipts
WHEN NEW.source_key<>OLD.source_key OR NEW.source_id<>OLD.source_id OR NEW.source_kind<>OLD.source_kind OR NEW.qty<>OLD.qty OR NEW.mode<>OLD.mode OR NEW.site<>OLD.site OR NEW.channel<>OLD.channel OR NEW.sku<>OLD.sku OR NEW.owner_id<>OLD.owner_id OR NEW.warehouse_key<>OLD.warehouse_key OR NEW.lot_code<>OLD.lot_code OR NEW.reference<>OLD.reference OR NEW.business_date<>OLD.business_date OR NEW.evidence<>OLD.evidence OR NEW.actor_id<>OLD.actor_id OR NEW.source_json<>OLD.source_json
BEGIN SELECT RAISE(ABORT,'immutable warehouse return source'); END;
CREATE TRIGGER warehouse_return_no_delete BEFORE DELETE ON warehouse_return_receipts BEGIN SELECT RAISE(ABORT,'immutable warehouse return source'); END;
CREATE TRIGGER warehouse_events_no_update BEFORE UPDATE ON warehouse_return_events BEGIN SELECT RAISE(ABORT,'immutable warehouse return evidence'); END;
CREATE TRIGGER warehouse_events_no_delete BEFORE DELETE ON warehouse_return_events BEGIN SELECT RAISE(ABORT,'immutable warehouse return evidence'); END;

CREATE TRIGGER maintenance_warehouse_owners_insert BEFORE INSERT ON warehouse_owners WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;

CREATE TRIGGER maintenance_warehouse_owners_update BEFORE UPDATE ON warehouse_owners WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;

CREATE TRIGGER maintenance_warehouse_owners_delete BEFORE DELETE ON warehouse_owners WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;

CREATE TRIGGER maintenance_warehouse_ledger_mappings_insert BEFORE INSERT ON warehouse_ledger_mappings WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;

CREATE TRIGGER maintenance_warehouse_ledger_mappings_update BEFORE UPDATE ON warehouse_ledger_mappings WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;

CREATE TRIGGER maintenance_warehouse_ledger_mappings_delete BEFORE DELETE ON warehouse_ledger_mappings WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;

CREATE TRIGGER maintenance_warehouse_return_receipts_insert BEFORE INSERT ON warehouse_return_receipts WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;

CREATE TRIGGER maintenance_warehouse_return_receipts_update BEFORE UPDATE ON warehouse_return_receipts WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;

CREATE TRIGGER maintenance_warehouse_return_receipts_delete BEFORE DELETE ON warehouse_return_receipts WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;

CREATE TRIGGER maintenance_warehouse_return_events_insert BEFORE INSERT ON warehouse_return_events WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;

CREATE TRIGGER maintenance_warehouse_return_events_update BEFORE UPDATE ON warehouse_return_events WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;

CREATE TRIGGER maintenance_warehouse_return_events_delete BEFORE DELETE ON warehouse_return_events WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;

CREATE TRIGGER maintenance_warehouse_ledger_operations_insert BEFORE INSERT ON warehouse_ledger_operations WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;

CREATE TRIGGER maintenance_warehouse_ledger_operations_update BEFORE UPDATE ON warehouse_ledger_operations WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;

CREATE TRIGGER maintenance_warehouse_ledger_operations_delete BEFORE DELETE ON warehouse_ledger_operations WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_warehouse_return_receipts_insert AFTER INSERT ON warehouse_return_receipts BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER clock_warehouse_return_receipts_update AFTER UPDATE ON warehouse_return_receipts BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER clock_warehouse_return_receipts_delete AFTER DELETE ON warehouse_return_receipts BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER clock_warehouse_return_events_insert AFTER INSERT ON warehouse_return_events BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER clock_warehouse_return_events_update AFTER UPDATE ON warehouse_return_events BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER clock_warehouse_return_events_delete AFTER DELETE ON warehouse_return_events BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;

CREATE TRIGGER warehouse_owner_no_update BEFORE UPDATE ON warehouse_owners BEGIN SELECT RAISE(ABORT,'immutable warehouse ownership evidence'); END;
CREATE TRIGGER warehouse_owner_no_delete BEFORE DELETE ON warehouse_owners BEGIN SELECT RAISE(ABORT,'immutable warehouse ownership evidence'); END;
CREATE TRIGGER warehouse_mapping_evidence_immutable BEFORE UPDATE ON warehouse_ledger_mappings WHEN OLD.status<>'pending' OR NEW.source_key<>OLD.source_key OR NEW.revision<>OLD.revision OR NEW.source_fingerprint<>OLD.source_fingerprint OR NEW.source_json<>OLD.source_json OR NEW.allocations_json<>OLD.allocations_json OR NEW.actor_id<>OLD.actor_id OR NEW.evidence<>OLD.evidence OR NEW.status NOT IN('approved','rejected') OR NEW.reviewer_id IS NULL OR NEW.review_reason='' BEGIN SELECT RAISE(ABORT,'immutable warehouse mapping evidence'); END;
CREATE TRIGGER warehouse_mapping_no_delete BEFORE DELETE ON warehouse_ledger_mappings BEGIN SELECT RAISE(ABORT,'immutable warehouse mapping evidence'); END;
CREATE TRIGGER warehouse_operation_no_update BEFORE UPDATE ON warehouse_ledger_operations BEGIN SELECT RAISE(ABORT,'immutable warehouse operation'); END;
CREATE TRIGGER warehouse_operation_no_delete BEFORE DELETE ON warehouse_ledger_operations BEGIN SELECT RAISE(ABORT,'immutable warehouse operation'); END;
CREATE TRIGGER clock_warehouse_owners_insert AFTER INSERT ON warehouse_owners BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER clock_warehouse_owners_update AFTER UPDATE ON warehouse_owners BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER clock_warehouse_owners_delete AFTER DELETE ON warehouse_owners BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER clock_warehouse_ledger_mappings_insert AFTER INSERT ON warehouse_ledger_mappings BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER clock_warehouse_ledger_mappings_update AFTER UPDATE ON warehouse_ledger_mappings BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER clock_warehouse_ledger_mappings_delete AFTER DELETE ON warehouse_ledger_mappings BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER clock_warehouse_ledger_operations_insert AFTER INSERT ON warehouse_ledger_operations BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER clock_warehouse_ledger_operations_update AFTER UPDATE ON warehouse_ledger_operations BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER clock_warehouse_ledger_operations_delete AFTER DELETE ON warehouse_ledger_operations BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
