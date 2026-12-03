CREATE TABLE execution_grants (
 user_id TEXT NOT NULL REFERENCES users(id), capability TEXT NOT NULL CHECK(capability IN('withdrawals','procurement','advertising','dispatch')),
 granted_by TEXT NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(user_id,capability)
);
-- The user explicitly assigned these responsibilities to this named employee.
-- Ambiguous or absent accounts are left for the administrator to configure.
INSERT INTO execution_grants SELECT u.id,c.capability,'migration:0085','负责人新增职责：店铺提现、辅助采购、广告充值、线下发货',strftime('%Y-%m-%dT%H:%M:%fZ','now')
 FROM users u CROSS JOIN (SELECT 'withdrawals' capability UNION SELECT 'procurement' UNION SELECT 'advertising' UNION SELECT 'dispatch') c
 WHERE u.name='向文桃' AND u.role='海运' AND u.active=1 AND (SELECT COUNT(*) FROM users WHERE name='向文桃' AND role='海运' AND active=1)=1;
CREATE TABLE execution_records (
 id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN('withdrawal','balance','procurement','advertising')),
 reference TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES users(id), site TEXT NOT NULL, channel TEXT NOT NULL,
 currency TEXT NOT NULL, business_date TEXT NOT NULL, status TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
 data_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 UNIQUE(kind,reference)
);
CREATE INDEX execution_scope ON execution_records(kind,site,channel,business_date);
CREATE TABLE execution_events (
 id TEXT PRIMARY KEY, record_id TEXT NOT NULL REFERENCES execution_records(id), action TEXT NOT NULL,
 actor_id TEXT NOT NULL REFERENCES users(id), business_date TEXT NOT NULL, data_json TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE execution_operations (id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, payload_json TEXT NOT NULL, result_id TEXT NOT NULL);
CREATE TABLE execution_bank_refs (direction TEXT NOT NULL, account TEXT NOT NULL, reference TEXT NOT NULL, event_id TEXT NOT NULL UNIQUE, PRIMARY KEY(direction,account,reference));
CREATE TABLE auxiliary_products (sku TEXT PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE auxiliary_stock (
 id TEXT PRIMARY KEY, request_id TEXT NOT NULL REFERENCES execution_records(id), line_id TEXT NOT NULL,
 sku TEXT NOT NULL REFERENCES auxiliary_products(sku), warehouse TEXT NOT NULL, site TEXT NOT NULL,
 qty INTEGER NOT NULL CHECK(qty>0), value_minor INTEGER NOT NULL CHECK(value_minor>=0), currency TEXT NOT NULL,
 receipt_event_id TEXT NOT NULL UNIQUE, business_date TEXT NOT NULL, actor_id TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TRIGGER execution_event_immutable_update BEFORE UPDATE ON execution_events BEGIN SELECT RAISE(ABORT,'immutable execution event'); END;
CREATE TRIGGER execution_event_immutable_delete BEFORE DELETE ON execution_events BEGIN SELECT RAISE(ABORT,'immutable execution event'); END;
CREATE TRIGGER auxiliary_stock_immutable_update BEFORE UPDATE ON auxiliary_stock BEGIN SELECT RAISE(ABORT,'immutable auxiliary stock'); END;
CREATE TRIGGER auxiliary_stock_immutable_delete BEFORE DELETE ON auxiliary_stock BEGIN SELECT RAISE(ABORT,'immutable auxiliary stock'); END;
CREATE TRIGGER execution_event_clock AFTER INSERT ON execution_events BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER execution_grant_clock_insert AFTER INSERT ON execution_grants BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER execution_grant_clock_delete AFTER DELETE ON execution_grants BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TABLE execution_collection_notes (id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES wholesale_orders(id), next_date TEXT NOT NULL, note TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL);
CREATE TRIGGER execution_collection_immutable_update BEFORE UPDATE ON execution_collection_notes BEGIN SELECT RAISE(ABORT,'immutable collection note'); END;
CREATE TRIGGER execution_collection_immutable_delete BEFORE DELETE ON execution_collection_notes BEGIN SELECT RAISE(ABORT,'immutable collection note'); END;
CREATE TRIGGER execution_collection_clock AFTER INSERT ON execution_collection_notes BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER execution_closed_record BEFORE INSERT ON execution_records WHEN EXISTS(SELECT 1 FROM finance_period_events p WHERE p.status='closed' AND p.revision=(SELECT MAX(x.revision) FROM finance_period_events x WHERE x.month=p.month) AND substr(NEW.business_date,1,7)<=p.month) BEGIN SELECT RAISE(ABORT,'closed finance period'); END;
CREATE TRIGGER execution_closed_event BEFORE INSERT ON execution_events WHEN EXISTS(SELECT 1 FROM finance_period_events p WHERE p.status='closed' AND p.revision=(SELECT MAX(x.revision) FROM finance_period_events x WHERE x.month=p.month) AND substr(NEW.business_date,1,7)<=p.month) BEGIN SELECT RAISE(ABORT,'closed finance period'); END;
