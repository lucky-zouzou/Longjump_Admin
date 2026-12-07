CREATE TABLE store_cost_statements (
 id TEXT PRIMARY KEY,
 statement_key TEXT NOT NULL,
 revision INTEGER NOT NULL CHECK(revision>0),
 shop_id TEXT NOT NULL REFERENCES qianyi_shops(id),
 category TEXT NOT NULL CHECK(category IN ('ads','warehouse','other')),
 from_date TEXT NOT NULL,
 to_date TEXT NOT NULL CHECK(to_date>=from_date AND substr(to_date,1,7)=substr(from_date,1,7)),
 currency TEXT NOT NULL CHECK(currency IN ('CNY','USD','IDR','MYR','PHP','THB','VND')),
 amount_minor INTEGER NOT NULL CHECK(amount_minor>=0),
 status TEXT NOT NULL CHECK(status IN ('pending','reviewed','void')),
 source_reference TEXT NOT NULL,
 evidence TEXT NOT NULL,
 writer_id TEXT NOT NULL REFERENCES users(id),
 reviewer_id TEXT REFERENCES users(id),
 actor_id TEXT NOT NULL REFERENCES users(id),
 created_at TEXT NOT NULL,
 UNIQUE(statement_key,revision),
 CHECK(status<>'reviewed' OR (reviewer_id IS NOT NULL AND reviewer_id<>writer_id))
);
CREATE INDEX store_cost_period ON store_cost_statements(shop_id,from_date,to_date,category);
CREATE TRIGGER store_cost_immutable_update BEFORE UPDATE ON store_cost_statements BEGIN SELECT RAISE(ABORT,'immutable store costs'); END;
CREATE TRIGGER store_cost_immutable_delete BEFORE DELETE ON store_cost_statements BEGIN SELECT RAISE(ABORT,'immutable store costs'); END;
CREATE TRIGGER store_cost_open BEFORE INSERT ON store_cost_statements WHEN EXISTS(SELECT 1 FROM finance_period_events p WHERE p.month>=substr(NEW.from_date,1,7) AND p.status='closed' AND p.revision=(SELECT MAX(x.revision) FROM finance_period_events x WHERE x.month=p.month)) BEGIN SELECT RAISE(ABORT,'closed finance period'); END;
CREATE TRIGGER store_cost_maintenance BEFORE INSERT ON store_cost_statements WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER store_cost_clock AFTER INSERT ON store_cost_statements BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
