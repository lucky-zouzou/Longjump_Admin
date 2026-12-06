-- Business assignments never change login credentials or personal attendance profiles.
CREATE TABLE operator_shop_assignments (
 shop_id TEXT PRIMARY KEY REFERENCES qianyi_shops(id),
 user_id TEXT NOT NULL REFERENCES users(id),
 source TEXT NOT NULL, assigned_by TEXT NOT NULL REFERENCES users(id), updated_at TEXT NOT NULL
);
CREATE INDEX operator_shop_user ON operator_shop_assignments(user_id);
CREATE TABLE operator_workspace_clock (id TEXT PRIMARY KEY CHECK(id='global'), version INTEGER NOT NULL);
INSERT INTO operator_workspace_clock VALUES('global',0);
CREATE TRIGGER operator_shop_insert AFTER INSERT ON operator_shop_assignments BEGIN UPDATE operator_workspace_clock SET version=version+1; UPDATE creator_clock SET version=version+1; END;
CREATE TRIGGER operator_shop_update AFTER UPDATE ON operator_shop_assignments BEGIN UPDATE operator_workspace_clock SET version=version+1; UPDATE creator_clock SET version=version+1; END;
CREATE TRIGGER operator_shop_delete AFTER DELETE ON operator_shop_assignments BEGIN UPDATE operator_workspace_clock SET version=version+1; UPDATE creator_clock SET version=version+1; END;
CREATE TRIGGER operator_shop_directory_update AFTER UPDATE OF name,site,channel,active ON qianyi_shops WHEN OLD.name IS NOT NEW.name OR OLD.site IS NOT NEW.site OR OLD.channel IS NOT NEW.channel OR OLD.active IS NOT NEW.active BEGIN UPDATE operator_workspace_clock SET version=version+1; UPDATE creator_clock SET version=version+1; END;
CREATE TRIGGER operator_shop_directory_insert AFTER INSERT ON qianyi_shops BEGIN UPDATE operator_workspace_clock SET version=version+1; UPDATE creator_clock SET version=version+1; END;
CREATE TRIGGER operator_shop_directory_delete AFTER DELETE ON qianyi_shops BEGIN UPDATE operator_workspace_clock SET version=version+1; UPDATE creator_clock SET version=version+1; END;
-- Used for business-owner eligibility only. Personal identity remains in users.
CREATE VIEW operator_business_users AS
 SELECT id,email,name,role,site,channel,active,created_at,updated_at,responsibility_unit FROM users
 UNION
 SELECT u.id,u.email,u.name,u.role,s.site,s.channel,u.active,u.created_at,u.updated_at,u.responsibility_unit FROM users u
 JOIN operator_shop_assignments a ON a.user_id=u.id JOIN qianyi_shops s ON s.id=a.shop_id
 WHERE u.role='运营' AND s.active=1;

CREATE TRIGGER maintenance_operator_shop_insert BEFORE INSERT ON operator_shop_assignments WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;

CREATE TRIGGER maintenance_operator_shop_update BEFORE UPDATE ON operator_shop_assignments WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;

CREATE TRIGGER maintenance_operator_shop_delete BEFORE DELETE ON operator_shop_assignments WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
