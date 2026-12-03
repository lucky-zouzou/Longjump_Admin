CREATE TABLE qianyi_settings (
 id INTEGER PRIMARY KEY CHECK(id=1), sync_enabled INTEGER NOT NULL DEFAULT 0 CHECK(sync_enabled IN(0,1)),
 import_enabled INTEGER NOT NULL DEFAULT 0 CHECK(import_enabled IN(0,1)), start_date TEXT NOT NULL DEFAULT '',
 actor_id TEXT REFERENCES users(id), updated_at TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0
);
INSERT INTO qianyi_settings(id,updated_at) VALUES(1,'');
CREATE TABLE qianyi_shops (
 id TEXT PRIMARY KEY,name TEXT NOT NULL,site TEXT NOT NULL,channel TEXT NOT NULL,currency TEXT NOT NULL,
 active INTEGER NOT NULL,auth_status TEXT NOT NULL,seen_at TEXT NOT NULL
);
CREATE TABLE qianyi_runs (
 id TEXT PRIMARY KEY,status TEXT NOT NULL,actor_id TEXT REFERENCES users(id),started_at TEXT NOT NULL,
 finished_at TEXT,error_code TEXT,summary_json TEXT NOT NULL DEFAULT '{}'
);
CREATE UNIQUE INDEX qianyi_single_run ON qianyi_runs(status) WHERE status='running';
CREATE TABLE qianyi_snapshots (
 kind TEXT NOT NULL,scope TEXT NOT NULL,from_date TEXT NOT NULL,to_date TEXT NOT NULL,
 payload_json TEXT NOT NULL,count INTEGER NOT NULL,fetched_at TEXT NOT NULL,run_id TEXT NOT NULL REFERENCES qianyi_runs(id),
 PRIMARY KEY(kind,scope)
);
CREATE TABLE qianyi_sales_batches (
 business_date TEXT NOT NULL,site TEXT NOT NULL,channel TEXT NOT NULL,import_id TEXT REFERENCES sales_imports(id),
 fingerprint TEXT NOT NULL,status TEXT NOT NULL,issue TEXT NOT NULL DEFAULT '',updated_at TEXT NOT NULL,
 PRIMARY KEY(business_date,site,channel)
);
