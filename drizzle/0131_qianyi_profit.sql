-- Completion-date evidence for the finance desk. No stock, journal or cash posting.
CREATE TABLE qprofit_uploads (
 batch_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL REFERENCES users(id),
 chunks INTEGER NOT NULL CHECK(chunks BETWEEN 1 AND 100),
 created_at TEXT NOT NULL, preview_json TEXT, committed_at TEXT
);
--> statement-breakpoint
CREATE TABLE qprofit_stage (
 batch_id TEXT NOT NULL REFERENCES qprofit_uploads(batch_id) ON DELETE CASCADE,
 part INTEGER NOT NULL, payload TEXT NOT NULL,
 PRIMARY KEY(batch_id,part)
);
--> statement-breakpoint
-- References of unfinished returns are review holds, never financial entries.
CREATE TABLE qprofit_return_signals (
 shop_id TEXT NOT NULL REFERENCES qianyi_shops(id), erp_no TEXT NOT NULL,
 platform_nos TEXT NOT NULL, batch_id TEXT NOT NULL REFERENCES qprofit_uploads(batch_id),
 PRIMARY KEY(shop_id,erp_no)
);
--> statement-breakpoint
CREATE TABLE qprofit_records (
 id TEXT PRIMARY KEY, shop_id TEXT NOT NULL REFERENCES qianyi_shops(id),
 erp_no TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('advance','match','normal')),
 day TEXT NOT NULL, source_json TEXT NOT NULL,
 batch_id TEXT NOT NULL REFERENCES qprofit_uploads(batch_id),
 status TEXT NOT NULL CHECK(status IN ('auto','manual','complete','linked','unmatched','pending','conflict')),
 partner_id TEXT REFERENCES qprofit_records(id) DEFERRABLE INITIALLY DEFERRED,
 reason TEXT NOT NULL, evidence TEXT NOT NULL DEFAULT '',
 UNIQUE(shop_id,erp_no,kind),
 CHECK((status IN ('auto','manual','linked'))=(partner_id IS NOT NULL)),
 CHECK(status<>'linked' OR kind='advance'),
 CHECK(status NOT IN ('auto','manual') OR kind='match')
);
--> statement-breakpoint
CREATE UNIQUE INDEX qprofit_one_use ON qprofit_records(partner_id) WHERE partner_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX qprofit_by_day ON qprofit_records(day,shop_id);
--> statement-breakpoint
CREATE INDEX qprofit_by_shop ON qprofit_records(shop_id,kind,day);
--> statement-breakpoint
CREATE TABLE qprofit_events (
 version INTEGER PRIMARY KEY, action TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES users(id),
 created_at TEXT NOT NULL, detail_json TEXT NOT NULL
);
--> statement-breakpoint
CREATE TRIGGER qprofit_immutable_source BEFORE UPDATE OF id,shop_id,erp_no,kind,day,source_json,batch_id ON qprofit_records
BEGIN SELECT RAISE(ABORT,'immutable profit evidence'); END;
--> statement-breakpoint
CREATE TRIGGER qprofit_closed_entry BEFORE INSERT ON qprofit_records
WHEN EXISTS(SELECT 1 FROM finance_period_events p WHERE p.month>=substr(NEW.day,1,7) AND p.status='closed'
 AND p.revision=(SELECT MAX(t.revision) FROM finance_period_events t WHERE t.month=p.month))
BEGIN SELECT RAISE(ABORT,'closed finance month'); END;
--> statement-breakpoint
CREATE TRIGGER qprofit_closed_link BEFORE UPDATE ON qprofit_records
WHEN EXISTS(SELECT 1 FROM finance_period_events p WHERE p.month>=substr(OLD.day,1,7) AND p.status='closed'
 AND p.revision=(SELECT MAX(t.revision) FROM finance_period_events t WHERE t.month=p.month))
BEGIN SELECT RAISE(ABORT,'closed finance month'); END;
