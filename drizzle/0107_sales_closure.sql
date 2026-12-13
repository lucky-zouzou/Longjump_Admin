CREATE TABLE sales_shop_targets (
 id TEXT PRIMARY KEY NOT NULL,
 shop_id TEXT NOT NULL REFERENCES qianyi_shops(id), month TEXT NOT NULL, site TEXT NOT NULL, channel TEXT NOT NULL CHECK(channel IN ('TikTok','Shopee')),
 owner_id TEXT NOT NULL REFERENCES users(id), owner_name TEXT NOT NULL,
 revenue_cny REAL NOT NULL CHECK(revenue_cny>=0), quantity INTEGER NOT NULL CHECK(quantity>=0),
 budget_cny REAL NOT NULL CHECK(budget_cny>=0), note TEXT NOT NULL,
 version INTEGER NOT NULL DEFAULT 1, created_by TEXT NOT NULL, created_at TEXT NOT NULL,
 updated_by TEXT NOT NULL, updated_at TEXT NOT NULL,
 UNIQUE(month,shop_id)
);
--> statement-breakpoint
CREATE TABLE sales_shop_target_events (
 id TEXT PRIMARY KEY NOT NULL, target_id TEXT NOT NULL REFERENCES sales_shop_targets(id),
 actor_id TEXT NOT NULL, actor_name TEXT NOT NULL, before_json TEXT, after_json TEXT NOT NULL,
 reason TEXT NOT NULL, created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX idx_sales_shop_target_events ON sales_shop_target_events(target_id,created_at);
--> statement-breakpoint
CREATE TRIGGER maintenance_sales_shop_targets_insert BEFORE INSERT ON sales_shop_targets
WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
--> statement-breakpoint
CREATE TRIGGER maintenance_sales_shop_targets_update BEFORE UPDATE ON sales_shop_targets
WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
--> statement-breakpoint
CREATE TRIGGER maintenance_sales_shop_targets_delete BEFORE DELETE ON sales_shop_targets
WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
--> statement-breakpoint
CREATE TRIGGER maintenance_sales_shop_target_events_insert BEFORE INSERT ON sales_shop_target_events
WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
--> statement-breakpoint
CREATE TABLE qianyi_daily_replacements (
 id TEXT PRIMARY KEY, business_date TEXT NOT NULL, site TEXT NOT NULL, channel TEXT NOT NULL,
 old_id TEXT NOT NULL REFERENCES sales_imports(id), new_id TEXT REFERENCES sales_imports(id),
 fingerprint TEXT NOT NULL, token TEXT NOT NULL, difference_json TEXT NOT NULL,
 requested_by TEXT NOT NULL REFERENCES users(id), requested_at TEXT NOT NULL, evidence TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected','stale')),
 reviewed_by TEXT REFERENCES users(id), reviewed_at TEXT, decision TEXT,
 CHECK(reviewed_by IS NULL OR reviewed_by<>requested_by),
 CHECK((status='approved')=(new_id IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX qianyi_daily_replacements_pending ON qianyi_daily_replacements(business_date,site,channel) WHERE status='pending';
--> statement-breakpoint
CREATE TRIGGER maintenance_daily_replacements_insert BEFORE INSERT ON qianyi_daily_replacements
WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
--> statement-breakpoint
CREATE TRIGGER maintenance_daily_replacements_update BEFORE UPDATE ON qianyi_daily_replacements
WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
--> statement-breakpoint
CREATE VIEW sales_complete_imports AS SELECT i.* FROM sales_imports i WHERE i.reversed_at IS NULL AND i.report_kind IN ('complete','zero')
 AND NOT EXISTS(SELECT 1 FROM qianyi_sales_batches b WHERE b.business_date=i.business_date AND b.site=i.site AND b.channel=i.channel AND b.status='review');
--> statement-breakpoint
-- Select only the accepted revision, even when a newer ERP fact is awaiting review.
CREATE VIEW sales_shop_records AS
 SELECT f.id, r.import_id, r.business_date, r.site, r.channel, f.shop_id, r.sku,
 json_extract(f.payload_json,'$.qty') qty, r.currency, json_extract(f.payload_json,'$.amount') reported_amount,
 r.source_ref, r.created_at, NULL ad_cost, NULL reversed_at, b.status source_status,
 json_extract(f.payload_json,'$.ownerId') original_owner
 FROM qianyi_sales_batches b
 JOIN erp_sales_acceptances a ON a.import_id=b.import_id AND a.business_date=b.business_date AND a.site=b.site AND a.channel=b.channel
 JOIN sales_imports i ON i.id=a.import_id AND i.reversed_at IS NULL
 JOIN json_each(a.fact_ids_json) j
 JOIN erp_facts f ON f.id=j.value AND f.kind='sale' AND f.site=a.site AND f.channel=a.channel AND f.business_date=a.business_date
 JOIN erp_sale_links l ON l.fact_id=f.id
 JOIN sales_records r ON r.id=l.sales_record_id AND r.import_id=a.import_id AND r.reversed_at IS NULL
 WHERE a.revision=(SELECT MAX(x.revision) FROM erp_sales_acceptances x WHERE x.business_date=a.business_date AND x.site=a.site AND x.channel=a.channel);
--> statement-breakpoint
CREATE INDEX erp_acceptance_import ON erp_sales_acceptances(import_id);
--> statement-breakpoint
-- A complete shop day (including a genuine zero) must have matching accepted source coverage.
CREATE VIEW sales_shop_days AS
 SELECT i.business_date,i.site,i.channel,i.id import_id,s.value shop_id
 FROM sales_complete_imports i
 JOIN qianyi_sales_batches b ON b.import_id=i.id AND b.status='imported'
 JOIN erp_sales_acceptances a ON a.import_id=b.import_id AND a.fingerprint=b.fingerprint
 JOIN qianyi_snapshots q ON q.kind='daily' AND q.scope=i.business_date
 JOIN json_each(q.payload_json) g JOIN json_each(g.value,'$.shopIds') s
 WHERE json_extract(g.value,'$.site')=i.site AND json_extract(g.value,'$.channel')=i.channel
 AND json_extract(g.value,'$.sourceFingerprint')=b.fingerprint
 AND json_array_length(g.value,'$.lines')=json_array_length(a.fact_ids_json)
 AND a.revision=(SELECT MAX(x.revision) FROM erp_sales_acceptances x WHERE x.business_date=a.business_date AND x.site=a.site AND x.channel=a.channel);
