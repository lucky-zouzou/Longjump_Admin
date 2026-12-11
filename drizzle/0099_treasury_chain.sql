-- Funds are reported by execution staff and independently verified by finance.
CREATE TABLE treasury_accounts (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, account_ref TEXT NOT NULL UNIQUE,
 kind TEXT NOT NULL CHECK(kind IN('collection','bank')), ownership TEXT NOT NULL CHECK(ownership IN('company','custody')),
 active INTEGER NOT NULL DEFAULT 1 CHECK(active IN(0,1)), actor_id TEXT NOT NULL REFERENCES users(id), evidence TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE treasury_transactions (
 id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN('collection','conversion','transfer')),
 reference TEXT NOT NULL, source_account_id TEXT REFERENCES treasury_accounts(id), destination_account_id TEXT NOT NULL REFERENCES treasury_accounts(id),
 currency TEXT NOT NULL, source_minor INTEGER NOT NULL CHECK(source_minor>0), target_currency TEXT NOT NULL,
 target_minor INTEGER NOT NULL CHECK(target_minor>0), fee_minor INTEGER NOT NULL CHECK(fee_minor>=0),
 business_date TEXT NOT NULL, expected_date TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN('pending','reported','confirmed','cancelled','reversed')),
 version INTEGER NOT NULL DEFAULT 1, data_json TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE treasury_uses (
 id TEXT PRIMARY KEY, transaction_id TEXT NOT NULL REFERENCES treasury_transactions(id), source_id TEXT NOT NULL REFERENCES treasury_transactions(id),
 source_line INTEGER NOT NULL CHECK(source_line>=0), amount_minor INTEGER NOT NULL CHECK(amount_minor>0), UNIQUE(transaction_id,source_id,source_line)
);
CREATE TABLE treasury_events (
 id TEXT PRIMARY KEY, transaction_id TEXT NOT NULL, action TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES users(id),
 business_date TEXT NOT NULL, data_json TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX treasury_date ON treasury_transactions(business_date,status);
CREATE INDEX treasury_source ON treasury_uses(source_id,source_line);
CREATE TRIGGER treasury_event_immutable_update BEFORE UPDATE ON treasury_events BEGIN SELECT RAISE(ABORT,'immutable treasury event'); END;
CREATE TRIGGER treasury_event_immutable_delete BEFORE DELETE ON treasury_events BEGIN SELECT RAISE(ABORT,'immutable treasury event'); END;
CREATE TRIGGER treasury_event_clock AFTER INSERT ON treasury_events BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER treasury_account_clock AFTER INSERT ON treasury_accounts BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER treasury_account_update_clock AFTER UPDATE ON treasury_accounts BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER treasury_closed_event BEFORE INSERT ON treasury_events WHEN EXISTS(SELECT 1 FROM finance_period_events p WHERE p.status='closed' AND p.revision=(SELECT MAX(x.revision) FROM finance_period_events x WHERE x.month=p.month) AND substr(NEW.business_date,1,7)<=p.month) BEGIN SELECT RAISE(ABORT,'closed finance period'); END;

CREATE UNIQUE INDEX treasury_live_reference ON treasury_transactions(reference) WHERE status NOT IN('cancelled','reversed');
