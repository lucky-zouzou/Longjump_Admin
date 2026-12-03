CREATE TABLE feishu_reminder_settings (
 id TEXT PRIMARY KEY CHECK(id='global'),
 version INTEGER NOT NULL DEFAULT 1,
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)),
 digest_minute INTEGER NOT NULL DEFAULT 570 CHECK(digest_minute BETWEEN 480 AND 1080),
 urgent_minute INTEGER NOT NULL DEFAULT 960 CHECK(urgent_minute BETWEEN 480 AND 1080),
 weekdays_json TEXT NOT NULL DEFAULT '[1,2,3,4,5]',
 recipients_json TEXT NOT NULL DEFAULT '[]',
 verified_app_id TEXT,
 verified_fingerprint TEXT,
 verified_at TEXT,
 updated_at TEXT
);
INSERT INTO feishu_reminder_settings(id) VALUES('global');
CREATE TABLE feishu_reminder_routes (
 task_key TEXT PRIMARY KEY,
 user_id TEXT NOT NULL REFERENCES users(id),
 version INTEGER NOT NULL DEFAULT 1,
 actor_id TEXT NOT NULL,
 updated_at TEXT NOT NULL
);
CREATE TABLE feishu_reminder_deliveries (
 id TEXT PRIMARY KEY,
 user_id TEXT NOT NULL REFERENCES users(id),
 app_id TEXT NOT NULL,
 link_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN('digest','urgent','test')),
 business_date TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN('sending','sent','failed','unknown','skipped')),
 task_count INTEGER NOT NULL DEFAULT 0,
 task_keys_json TEXT NOT NULL DEFAULT '[]',
 message_id TEXT,
 error_code TEXT NOT NULL DEFAULT '',
 created_at TEXT NOT NULL,
 finished_at TEXT
);
CREATE INDEX feishu_reminder_delivery_recent ON feishu_reminder_deliveries(created_at);
