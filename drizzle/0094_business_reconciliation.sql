-- Immutable external evidence. Financial acceptance is a separate transaction.
CREATE TABLE erp_facts (
 id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN('sale','return','settlement')),
 source_key TEXT NOT NULL, revision INTEGER NOT NULL, fingerprint TEXT NOT NULL,
 shop_id TEXT REFERENCES qianyi_shops(id), site TEXT NOT NULL, channel TEXT NOT NULL,
 business_date TEXT NOT NULL, order_id TEXT NOT NULL DEFAULT '', line_id TEXT NOT NULL DEFAULT '',
 payload_json TEXT NOT NULL, run_id TEXT NOT NULL REFERENCES qianyi_runs(id), created_at TEXT NOT NULL,
 UNIQUE(kind,source_key,revision)
);
CREATE INDEX erp_fact_latest ON erp_facts(kind,source_key,revision DESC);
CREATE INDEX erp_fact_scope ON erp_facts(shop_id,business_date,kind);
CREATE VIEW erp_latest_facts AS SELECT f.* FROM erp_facts f WHERE revision=(SELECT MAX(x.revision) FROM erp_facts x WHERE x.kind=f.kind AND x.source_key=f.source_key);
CREATE TABLE erp_sale_links (
 fact_id TEXT NOT NULL REFERENCES erp_facts(id), sales_record_id TEXT NOT NULL REFERENCES sales_records(id),
 created_at TEXT NOT NULL, PRIMARY KEY(fact_id,sales_record_id)
);
CREATE TABLE erp_finance_links (
 fact_id TEXT NOT NULL REFERENCES erp_facts(id), document_id TEXT NOT NULL REFERENCES finance_documents(id),
 created_at TEXT NOT NULL, PRIMARY KEY(fact_id,document_id)
);
CREATE TABLE business_directory_versions (
 id TEXT PRIMARY KEY, revision INTEGER NOT NULL UNIQUE, effective_date TEXT NOT NULL,
 payload_json TEXT NOT NULL, evidence TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL
);
CREATE INDEX business_directory_date ON business_directory_versions(effective_date,revision DESC);
CREATE TABLE reconciliation_cases (
 case_key TEXT PRIMARY KEY, kind TEXT NOT NULL, scope_json TEXT NOT NULL, source_version TEXT NOT NULL,
 issue TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN('open','working','waiting_source','recheck','resolved')),
 owner_id TEXT REFERENCES users(id), review_date TEXT, evidence TEXT NOT NULL DEFAULT '',
 version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX reconciliation_case_queue ON reconciliation_cases(state,owner_id,review_date);
CREATE TABLE reconciliation_events (
 id TEXT PRIMARY KEY, case_key TEXT NOT NULL REFERENCES reconciliation_cases(case_key),
 version INTEGER NOT NULL, data_json TEXT NOT NULL, actor_id TEXT REFERENCES users(id), created_at TEXT NOT NULL,
 UNIQUE(case_key,version)
);
CREATE TABLE reconciliation_clock(id TEXT PRIMARY KEY CHECK(id='global'),version INTEGER NOT NULL);
INSERT INTO reconciliation_clock VALUES('global',0);

CREATE TRIGGER maintenance_erp_facts_insert BEFORE INSERT ON erp_facts WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_erp_facts_insert AFTER INSERT ON erp_facts BEGIN UPDATE reconciliation_clock SET version=version+1; UPDATE finance_clock SET version=version+1; END;

CREATE TRIGGER maintenance_erp_facts_update BEFORE UPDATE ON erp_facts WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_erp_facts_update AFTER UPDATE ON erp_facts BEGIN UPDATE reconciliation_clock SET version=version+1; UPDATE finance_clock SET version=version+1; END;

CREATE TRIGGER maintenance_erp_facts_delete BEFORE DELETE ON erp_facts WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_erp_facts_delete AFTER DELETE ON erp_facts BEGIN UPDATE reconciliation_clock SET version=version+1; UPDATE finance_clock SET version=version+1; END;
CREATE TRIGGER immutable_erp_facts_update BEFORE UPDATE ON erp_facts BEGIN SELECT RAISE(ABORT,'immutable evidence'); END;
CREATE TRIGGER immutable_erp_facts_delete BEFORE DELETE ON erp_facts BEGIN SELECT RAISE(ABORT,'immutable evidence'); END;

CREATE TRIGGER maintenance_erp_sale_links_insert BEFORE INSERT ON erp_sale_links WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_erp_sale_links_insert AFTER INSERT ON erp_sale_links BEGIN UPDATE reconciliation_clock SET version=version+1; UPDATE finance_clock SET version=version+1; END;

CREATE TRIGGER maintenance_erp_sale_links_update BEFORE UPDATE ON erp_sale_links WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_erp_sale_links_update AFTER UPDATE ON erp_sale_links BEGIN UPDATE reconciliation_clock SET version=version+1; UPDATE finance_clock SET version=version+1; END;

CREATE TRIGGER maintenance_erp_sale_links_delete BEFORE DELETE ON erp_sale_links WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_erp_sale_links_delete AFTER DELETE ON erp_sale_links BEGIN UPDATE reconciliation_clock SET version=version+1; UPDATE finance_clock SET version=version+1; END;
CREATE TRIGGER immutable_erp_sale_links_update BEFORE UPDATE ON erp_sale_links BEGIN SELECT RAISE(ABORT,'immutable evidence'); END;
CREATE TRIGGER immutable_erp_sale_links_delete BEFORE DELETE ON erp_sale_links BEGIN SELECT RAISE(ABORT,'immutable evidence'); END;

CREATE TRIGGER maintenance_erp_finance_links_insert BEFORE INSERT ON erp_finance_links WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_erp_finance_links_insert AFTER INSERT ON erp_finance_links BEGIN UPDATE reconciliation_clock SET version=version+1; UPDATE finance_clock SET version=version+1; END;

CREATE TRIGGER maintenance_erp_finance_links_update BEFORE UPDATE ON erp_finance_links WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_erp_finance_links_update AFTER UPDATE ON erp_finance_links BEGIN UPDATE reconciliation_clock SET version=version+1; UPDATE finance_clock SET version=version+1; END;

CREATE TRIGGER maintenance_erp_finance_links_delete BEFORE DELETE ON erp_finance_links WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_erp_finance_links_delete AFTER DELETE ON erp_finance_links BEGIN UPDATE reconciliation_clock SET version=version+1; UPDATE finance_clock SET version=version+1; END;
CREATE TRIGGER immutable_erp_finance_links_update BEFORE UPDATE ON erp_finance_links BEGIN SELECT RAISE(ABORT,'immutable evidence'); END;
CREATE TRIGGER immutable_erp_finance_links_delete BEFORE DELETE ON erp_finance_links BEGIN SELECT RAISE(ABORT,'immutable evidence'); END;

CREATE TRIGGER maintenance_business_directory_versions_insert BEFORE INSERT ON business_directory_versions WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_business_directory_versions_insert AFTER INSERT ON business_directory_versions BEGIN UPDATE reconciliation_clock SET version=version+1; UPDATE finance_clock SET version=version+1; END;

CREATE TRIGGER maintenance_business_directory_versions_update BEFORE UPDATE ON business_directory_versions WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_business_directory_versions_update AFTER UPDATE ON business_directory_versions BEGIN UPDATE reconciliation_clock SET version=version+1; UPDATE finance_clock SET version=version+1; END;

CREATE TRIGGER maintenance_business_directory_versions_delete BEFORE DELETE ON business_directory_versions WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_business_directory_versions_delete AFTER DELETE ON business_directory_versions BEGIN UPDATE reconciliation_clock SET version=version+1; UPDATE finance_clock SET version=version+1; END;
CREATE TRIGGER immutable_business_directory_versions_update BEFORE UPDATE ON business_directory_versions BEGIN SELECT RAISE(ABORT,'immutable evidence'); END;
CREATE TRIGGER immutable_business_directory_versions_delete BEFORE DELETE ON business_directory_versions BEGIN SELECT RAISE(ABORT,'immutable evidence'); END;

CREATE TRIGGER maintenance_reconciliation_cases_insert BEFORE INSERT ON reconciliation_cases WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_reconciliation_cases_insert AFTER INSERT ON reconciliation_cases BEGIN UPDATE reconciliation_clock SET version=version+1; UPDATE finance_clock SET version=version+1; END;

CREATE TRIGGER maintenance_reconciliation_cases_update BEFORE UPDATE ON reconciliation_cases WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_reconciliation_cases_update AFTER UPDATE ON reconciliation_cases BEGIN UPDATE reconciliation_clock SET version=version+1; UPDATE finance_clock SET version=version+1; END;

CREATE TRIGGER maintenance_reconciliation_cases_delete BEFORE DELETE ON reconciliation_cases WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_reconciliation_cases_delete AFTER DELETE ON reconciliation_cases BEGIN UPDATE reconciliation_clock SET version=version+1; UPDATE finance_clock SET version=version+1; END;

CREATE TRIGGER maintenance_reconciliation_events_insert BEFORE INSERT ON reconciliation_events WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_reconciliation_events_insert AFTER INSERT ON reconciliation_events BEGIN UPDATE reconciliation_clock SET version=version+1; UPDATE finance_clock SET version=version+1; END;

CREATE TRIGGER maintenance_reconciliation_events_update BEFORE UPDATE ON reconciliation_events WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_reconciliation_events_update AFTER UPDATE ON reconciliation_events BEGIN UPDATE reconciliation_clock SET version=version+1; UPDATE finance_clock SET version=version+1; END;

CREATE TRIGGER maintenance_reconciliation_events_delete BEFORE DELETE ON reconciliation_events WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_reconciliation_events_delete AFTER DELETE ON reconciliation_events BEGIN UPDATE reconciliation_clock SET version=version+1; UPDATE finance_clock SET version=version+1; END;
CREATE TRIGGER immutable_reconciliation_events_update BEFORE UPDATE ON reconciliation_events BEGIN SELECT RAISE(ABORT,'immutable evidence'); END;
CREATE TRIGGER immutable_reconciliation_events_delete BEFORE DELETE ON reconciliation_events BEGIN SELECT RAISE(ABORT,'immutable evidence'); END;

CREATE TABLE erp_sales_acceptances (
 id TEXT PRIMARY KEY, business_date TEXT NOT NULL, site TEXT NOT NULL, channel TEXT NOT NULL,
 revision INTEGER NOT NULL, fingerprint TEXT NOT NULL, import_id TEXT NOT NULL REFERENCES sales_imports(id),
 fact_ids_json TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES users(id), evidence TEXT NOT NULL, created_at TEXT NOT NULL,
 UNIQUE(business_date,site,channel,revision)
);
CREATE TRIGGER maintenance_erp_sales_acceptances_insert BEFORE INSERT ON erp_sales_acceptances WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_erp_sales_acceptances_insert AFTER INSERT ON erp_sales_acceptances BEGIN UPDATE reconciliation_clock SET version=version+1; UPDATE finance_clock SET version=version+1; END;
CREATE TRIGGER maintenance_erp_sales_acceptances_update BEFORE UPDATE ON erp_sales_acceptances WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_erp_sales_acceptances_update AFTER UPDATE ON erp_sales_acceptances BEGIN UPDATE reconciliation_clock SET version=version+1; UPDATE finance_clock SET version=version+1; END;
CREATE TRIGGER immutable_erp_sales_acceptances_update BEFORE UPDATE ON erp_sales_acceptances BEGIN SELECT RAISE(ABORT,'immutable evidence'); END;
CREATE TRIGGER maintenance_erp_sales_acceptances_delete BEFORE DELETE ON erp_sales_acceptances WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_erp_sales_acceptances_delete AFTER DELETE ON erp_sales_acceptances BEGIN UPDATE reconciliation_clock SET version=version+1; UPDATE finance_clock SET version=version+1; END;
CREATE TRIGGER immutable_erp_sales_acceptances_delete BEFORE DELETE ON erp_sales_acceptances BEGIN SELECT RAISE(ABORT,'immutable evidence'); END;

CREATE TABLE erp_source_decisions (
 id TEXT PRIMARY KEY, fact_id TEXT NOT NULL REFERENCES erp_facts(id), revision INTEGER NOT NULL,
 disposition TEXT NOT NULL CHECK(disposition IN ('not_financial','reopen')), category TEXT NOT NULL,
 evidence TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL,
 UNIQUE(fact_id,revision)
);
CREATE TRIGGER maintenance_erp_source_decisions_insert BEFORE INSERT ON erp_source_decisions WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_erp_source_decisions_insert AFTER INSERT ON erp_source_decisions BEGIN UPDATE reconciliation_clock SET version=version+1; UPDATE finance_clock SET version=version+1; END;
CREATE TRIGGER maintenance_erp_source_decisions_update BEFORE UPDATE ON erp_source_decisions WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_erp_source_decisions_update AFTER UPDATE ON erp_source_decisions BEGIN UPDATE reconciliation_clock SET version=version+1; UPDATE finance_clock SET version=version+1; END;
CREATE TRIGGER immutable_erp_source_decisions_update BEFORE UPDATE ON erp_source_decisions BEGIN SELECT RAISE(ABORT,'immutable evidence'); END;
CREATE TRIGGER maintenance_erp_source_decisions_delete BEFORE DELETE ON erp_source_decisions WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER clock_erp_source_decisions_delete AFTER DELETE ON erp_source_decisions BEGIN UPDATE reconciliation_clock SET version=version+1; UPDATE finance_clock SET version=version+1; END;
CREATE TRIGGER immutable_erp_source_decisions_delete BEFORE DELETE ON erp_source_decisions BEGIN SELECT RAISE(ABORT,'immutable evidence'); END;
