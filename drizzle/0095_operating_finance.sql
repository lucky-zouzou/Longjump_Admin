CREATE TABLE operating_finance_versions (
 id TEXT PRIMARY KEY,
 month TEXT NOT NULL,
 through_date TEXT NOT NULL,
 shop_id TEXT NOT NULL,
 basis TEXT NOT NULL CHECK(basis IN ('estimate','actual')),
 revision INTEGER NOT NULL CHECK(revision>0),
 source_hash TEXT NOT NULL,
 values_json TEXT NOT NULL,
 snapshot_json TEXT NOT NULL,
 evidence TEXT NOT NULL,
 actor_id TEXT NOT NULL REFERENCES users(id),
 created_at TEXT NOT NULL,
 UNIQUE(month,through_date,shop_id,basis,revision)
);
CREATE INDEX operating_finance_period ON operating_finance_versions(month,through_date,shop_id);
CREATE TRIGGER operating_finance_immutable_update BEFORE UPDATE ON operating_finance_versions BEGIN SELECT RAISE(ABORT,'immutable operating finance'); END;
CREATE TRIGGER operating_finance_immutable_delete BEFORE DELETE ON operating_finance_versions BEGIN SELECT RAISE(ABORT,'immutable operating finance'); END;
CREATE TRIGGER operating_finance_open BEFORE INSERT ON operating_finance_versions WHEN EXISTS(SELECT 1 FROM finance_period_events p WHERE p.month>=NEW.month AND p.status='closed' AND p.revision=(SELECT MAX(x.revision) FROM finance_period_events x WHERE x.month=p.month)) BEGIN SELECT RAISE(ABORT,'closed finance period'); END;
CREATE TRIGGER operating_finance_maintenance BEFORE INSERT ON operating_finance_versions WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER operating_finance_clock AFTER INSERT ON operating_finance_versions BEGIN UPDATE finance_clock SET version=version+1 WHERE id='global'; END;
