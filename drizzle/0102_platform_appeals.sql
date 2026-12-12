-- Appeal outcomes and verified recovery references never post cash or inventory.
CREATE TABLE platform_appeals (
 id TEXT PRIMARY KEY, source_key TEXT NOT NULL UNIQUE, fact_id TEXT NOT NULL REFERENCES erp_facts(id),
 reference TEXT NOT NULL, shop_id TEXT NOT NULL REFERENCES qianyi_shops(id), currency TEXT NOT NULL,
 after_sale_id TEXT REFERENCES after_sales(id), business_date TEXT NOT NULL,
 outcome TEXT NOT NULL CHECK(outcome IN('pending','won','lost')), awarded_minor INTEGER NOT NULL CHECK(awarded_minor>=0),
 evidence TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES users(id),
 reviewer_id TEXT REFERENCES users(id), reviewed_version INTEGER, version INTEGER NOT NULL DEFAULT 1,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(shop_id,reference)
);
CREATE TABLE platform_appeal_recoveries (
 id TEXT PRIMARY KEY, appeal_id TEXT NOT NULL REFERENCES platform_appeals(id),
 document_id TEXT NOT NULL REFERENCES finance_documents(id), document_key TEXT NOT NULL,
 amount_minor INTEGER NOT NULL CHECK(amount_minor>0), source_ref TEXT NOT NULL,
 evidence TEXT NOT NULL, business_date TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES users(id),
 voided INTEGER NOT NULL DEFAULT 0 CHECK(voided IN(0,1)), created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX platform_appeal_recovery_ref ON platform_appeal_recoveries(source_ref) WHERE voided=0;
CREATE TABLE platform_appeal_events (
 id TEXT PRIMARY KEY, appeal_id TEXT NOT NULL REFERENCES platform_appeals(id), version INTEGER NOT NULL,
 action TEXT NOT NULL, business_date TEXT NOT NULL, data_json TEXT NOT NULL,
 actor_id TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL, UNIQUE(appeal_id,version)
);
CREATE TRIGGER platform_appeal_event_immutable_update BEFORE UPDATE ON platform_appeal_events BEGIN SELECT RAISE(ABORT,'immutable appeal event'); END;
CREATE TRIGGER platform_appeal_event_immutable_delete BEFORE DELETE ON platform_appeal_events BEGIN SELECT RAISE(ABORT,'immutable appeal event'); END;
CREATE TRIGGER platform_appeal_event_clock AFTER INSERT ON platform_appeal_events BEGIN INSERT INTO finance_clock(id,version) VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER platform_appeal_event_closed BEFORE INSERT ON platform_appeal_events WHEN EXISTS(SELECT 1 FROM finance_period_events p WHERE p.status='closed' AND p.revision=(SELECT MAX(x.revision) FROM finance_period_events x WHERE x.month=p.month) AND substr(NEW.business_date,1,7)<=p.month) BEGIN SELECT RAISE(ABORT,'closed finance period'); END;
CREATE TRIGGER platform_appeal_event_maintenance BEFORE INSERT ON platform_appeal_events WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
