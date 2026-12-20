-- Reconciliation inbox only. Business ledgers keep their own posting and review rules.
CREATE TABLE finance_feed_entries (
 id TEXT PRIMARY KEY NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('ads','bank','ksher')),
 account_id TEXT NOT NULL,
 external_id TEXT NOT NULL,
 edition INTEGER NOT NULL CHECK(edition>=1),
 business_date TEXT NOT NULL,
 payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
 source TEXT NOT NULL CHECK(source IN ('file','sync')),
 actor_id TEXT REFERENCES users(id),
 created_at TEXT NOT NULL,
 UNIQUE(kind,account_id,external_id,edition)
);
--> statement-breakpoint
CREATE INDEX finance_feed_date ON finance_feed_entries(kind,business_date DESC,created_at DESC);
--> statement-breakpoint
CREATE TABLE finance_feed_decisions (
 entry_id TEXT NOT NULL REFERENCES finance_feed_entries(id),
 revision INTEGER NOT NULL CHECK(revision>=1),
 action TEXT NOT NULL CHECK(action IN ('applied','linked','ignored','reopened')),
 target_id TEXT NOT NULL,
 ledger_id TEXT NOT NULL,
 reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 4 AND 300),
 actor_id TEXT NOT NULL REFERENCES users(id),
 created_at TEXT NOT NULL,
 PRIMARY KEY(entry_id,revision),
 CHECK((action IN ('applied','linked'))=(length(ledger_id)>0))
);
--> statement-breakpoint
CREATE UNIQUE INDEX finance_feed_one_link ON finance_feed_decisions(ledger_id) WHERE ledger_id<>'';
--> statement-breakpoint
CREATE TABLE finance_feed_runs (
 id TEXT PRIMARY KEY NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('ads','bank','ksher')),
 actor_id TEXT REFERENCES users(id),
 created_at TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('ok','conflict','failed','empty')),
 summary_json TEXT NOT NULL CHECK(json_valid(summary_json))
);
--> statement-breakpoint
CREATE INDEX finance_feed_last_run ON finance_feed_runs(kind,created_at DESC);
--> statement-breakpoint
CREATE TRIGGER guard_finance_feed_edition BEFORE INSERT ON finance_feed_entries
WHEN NEW.edition<>1+COALESCE((SELECT MAX(edition) FROM finance_feed_entries WHERE kind=NEW.kind AND account_id=NEW.account_id AND external_id=NEW.external_id),0)
 OR (NEW.edition>1 AND (NEW.source<>'file' OR COALESCE((
 SELECT d.action FROM finance_feed_entries e JOIN finance_feed_decisions d ON d.entry_id=e.id
 WHERE e.kind=NEW.kind AND e.account_id=NEW.account_id AND e.external_id=NEW.external_id AND e.edition=NEW.edition-1 ORDER BY d.revision DESC LIMIT 1),'')<>'ignored'))
BEGIN SELECT RAISE(ABORT,'guard_finance_feed_edition'); END;
--> statement-breakpoint
CREATE TRIGGER guard_finance_feed_decision BEFORE INSERT ON finance_feed_decisions
WHEN NEW.revision<>1+COALESCE((SELECT MAX(revision) FROM finance_feed_decisions WHERE entry_id=NEW.entry_id),0)
 OR COALESCE((SELECT action FROM finance_feed_decisions WHERE entry_id=NEW.entry_id ORDER BY revision DESC LIMIT 1),'') IN ('applied','linked')
 OR (NEW.action='reopened')<>(COALESCE((SELECT action FROM finance_feed_decisions WHERE entry_id=NEW.entry_id ORDER BY revision DESC LIMIT 1),'')='ignored')
 OR EXISTS(SELECT 1 FROM finance_feed_entries e JOIN finance_feed_entries n ON n.kind=e.kind AND n.account_id=e.account_id AND n.external_id=e.external_id AND n.edition>e.edition WHERE e.id=NEW.entry_id)
BEGIN SELECT RAISE(ABORT,'guard_finance_feed_decision'); END;
--> statement-breakpoint
CREATE TRIGGER immutable_finance_feed_entries_update BEFORE UPDATE ON finance_feed_entries BEGIN SELECT RAISE(ABORT,'immutable finance feed'); END;
--> statement-breakpoint
CREATE TRIGGER immutable_finance_feed_entries_delete BEFORE DELETE ON finance_feed_entries BEGIN SELECT RAISE(ABORT,'immutable finance feed'); END;
--> statement-breakpoint
CREATE TRIGGER maintenance_finance_feed_entries_insert BEFORE INSERT ON finance_feed_entries
WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
--> statement-breakpoint
CREATE TRIGGER immutable_finance_feed_decisions_update BEFORE UPDATE ON finance_feed_decisions BEGIN SELECT RAISE(ABORT,'immutable finance feed'); END;
--> statement-breakpoint
CREATE TRIGGER immutable_finance_feed_decisions_delete BEFORE DELETE ON finance_feed_decisions BEGIN SELECT RAISE(ABORT,'immutable finance feed'); END;
--> statement-breakpoint
CREATE TRIGGER maintenance_finance_feed_decisions_insert BEFORE INSERT ON finance_feed_decisions
WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
--> statement-breakpoint
CREATE TRIGGER immutable_finance_feed_runs_update BEFORE UPDATE ON finance_feed_runs BEGIN SELECT RAISE(ABORT,'immutable finance feed'); END;
--> statement-breakpoint
CREATE TRIGGER immutable_finance_feed_runs_delete BEFORE DELETE ON finance_feed_runs BEGIN SELECT RAISE(ABORT,'immutable finance feed'); END;
--> statement-breakpoint
CREATE TRIGGER maintenance_finance_feed_runs_insert BEFORE INSERT ON finance_feed_runs
WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
--> statement-breakpoint
CREATE VIEW finance_active_ads_bindings AS
 SELECT e.account_id account_id,json_extract(e.payload_json,'$.shopId') shop_id FROM finance_feed_entries e
 WHERE e.kind='ads' AND COALESCE((SELECT d.action FROM finance_feed_decisions d WHERE d.entry_id=e.id ORDER BY d.revision DESC LIMIT 1),'')<>'ignored';
--> statement-breakpoint
CREATE TRIGGER guard_feed_ads_mapping BEFORE INSERT ON finance_feed_entries
 WHEN NEW.kind='ads' AND EXISTS(SELECT 1 FROM finance_active_ads_bindings WHERE (account_id=NEW.account_id)<>(shop_id=json_extract(NEW.payload_json,'$.shopId')))
 BEGIN SELECT RAISE(ABORT,'guard_feed_ads_mapping'); END;
--> statement-breakpoint
CREATE TRIGGER guard_feed_ads_reopen BEFORE INSERT ON finance_feed_decisions
 WHEN NEW.action='reopened' AND EXISTS(SELECT 1 FROM finance_feed_entries e JOIN finance_active_ads_bindings b
 ON (b.account_id=e.account_id)<>(b.shop_id=json_extract(e.payload_json,'$.shopId')) WHERE e.id=NEW.entry_id AND e.kind='ads')
 BEGIN SELECT RAISE(ABORT,'guard_feed_ads_mapping'); END;
