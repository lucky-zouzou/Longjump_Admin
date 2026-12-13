-- No blanket owner or lot is seeded. Rules take effect after independent review.
CREATE TABLE warehouse_ownership_rules (
 id TEXT PRIMARY KEY,
 warehouse_key TEXT NOT NULL, warehouse_json TEXT NOT NULL CHECK(json_valid(warehouse_json)),
 owner_scope TEXT NOT NULL CHECK(owner_scope IN ('exclusive','company','supplier')),
 revision INTEGER NOT NULL CHECK(revision>0),
 owner_id TEXT REFERENCES warehouse_owners(id), -- NULL records an explicit suspension
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN('pending','approved','rejected')),
 evidence TEXT NOT NULL CHECK(length(trim(evidence))>0),
 actor_id TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL,
 reviewer_id TEXT REFERENCES users(id), review_reason TEXT NOT NULL DEFAULT '', reviewed_at TEXT NOT NULL DEFAULT '',
 UNIQUE(warehouse_key,owner_scope,revision),
 CHECK((status='pending' AND reviewer_id IS NULL AND review_reason='' AND reviewed_at='') OR
       (status<>'pending' AND reviewer_id IS NOT NULL AND reviewer_id<>actor_id AND length(trim(review_reason))>0 AND reviewed_at<>''))
);
CREATE UNIQUE INDEX warehouse_rule_pending ON warehouse_ownership_rules(warehouse_key,owner_scope) WHERE status='pending';
CREATE TRIGGER warehouse_rule_no_delete BEFORE DELETE ON warehouse_ownership_rules
 BEGIN SELECT RAISE(ABORT,'immutable warehouse owner rule'); END;
CREATE TRIGGER warehouse_rule_review_only BEFORE UPDATE ON warehouse_ownership_rules
 WHEN OLD.status<>'pending' OR NEW.status='pending' OR NEW.id<>OLD.id OR NEW.warehouse_key<>OLD.warehouse_key
 OR NEW.warehouse_json<>OLD.warehouse_json OR NEW.owner_scope<>OLD.owner_scope OR NEW.owner_id IS NOT OLD.owner_id
 OR NEW.revision<>OLD.revision OR NEW.actor_id<>OLD.actor_id OR NEW.created_at<>OLD.created_at OR NEW.evidence<>OLD.evidence
 BEGIN SELECT RAISE(ABORT,'immutable warehouse owner rule evidence'); END;
CREATE TRIGGER maintenance_warehouse_ownership_rules_insert BEFORE INSERT ON warehouse_ownership_rules
 WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
 BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER maintenance_warehouse_ownership_rules_update BEFORE UPDATE ON warehouse_ownership_rules
 WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
 BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_warehouse_ownership_rules_insert AFTER INSERT ON warehouse_ownership_rules BEGIN
 UPDATE finance_clock SET version=version+1 WHERE id='global';
 UPDATE closure_source_clock SET version=version+1 WHERE id='global';
END;
CREATE TRIGGER clock_warehouse_ownership_rules_update AFTER UPDATE ON warehouse_ownership_rules BEGIN
 UPDATE finance_clock SET version=version+1 WHERE id='global';
 UPDATE closure_source_clock SET version=version+1 WHERE id='global';
END;
