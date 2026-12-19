-- Keep prior evidence. Apply the same authority and 36-hour freshness policy
-- to balance changes as to the periodic availability sampler.
DROP TRIGGER promotion_stock_insert;
--> statement-breakpoint
DROP TRIGGER promotion_stock_update;
--> statement-breakpoint
CREATE TRIGGER promotion_stock_insert AFTER INSERT ON inventory_balances
WHEN NEW.site IN ('马来西亚','印尼','泰国','越南','菲律宾') AND NEW.channel IN ('TikTok','Shopee')
 AND (
   NOT EXISTS (SELECT 1 FROM qianyi_settings WHERE id=1 AND stock_source='qianyi')
   OR (
     NOT EXISTS (SELECT 1 FROM qianyi_settings s,json_each(s.excluded_skus_json) x WHERE s.id=1 AND x.value=NEW.sku)
     AND EXISTS (
       SELECT 1 FROM qianyi_physical_stock p JOIN qianyi_quota_state q
       ON q.site=p.site AND q.sku=p.sku AND q.source_run=p.last_seen_run
       WHERE p.site=NEW.site AND p.sku=NEW.sku AND q.channel=NEW.channel
       AND p.state='current' AND julianday(p.last_seen_at) BETWEEN julianday('now')-1.5 AND julianday('now')+1.0/1440
     )
   )
 )
BEGIN
 INSERT INTO promotion_stock_days(site,channel,sku,day,min_available,first_at,last_at)
 VALUES(NEW.site,NEW.channel,NEW.sku,date('now',CASE WHEN NEW.site IN ('马来西亚','菲律宾') THEN '+8 hours' ELSE '+7 hours' END),NEW.qty-NEW.reserved_qty,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))
 ON CONFLICT(site,channel,sku,day) DO UPDATE SET min_available=MIN(min_available,excluded.min_available),last_at=excluded.last_at;
END;
--> statement-breakpoint
CREATE TRIGGER promotion_stock_update AFTER UPDATE ON inventory_balances
WHEN NEW.site IN ('马来西亚','印尼','泰国','越南','菲律宾') AND NEW.channel IN ('TikTok','Shopee')
 AND (
   NOT EXISTS (SELECT 1 FROM qianyi_settings WHERE id=1 AND stock_source='qianyi')
   OR (
     NOT EXISTS (SELECT 1 FROM qianyi_settings s,json_each(s.excluded_skus_json) x WHERE s.id=1 AND x.value=NEW.sku)
     AND EXISTS (
       SELECT 1 FROM qianyi_physical_stock p JOIN qianyi_quota_state q
       ON q.site=p.site AND q.sku=p.sku AND q.source_run=p.last_seen_run
       WHERE p.site=NEW.site AND p.sku=NEW.sku AND q.channel=NEW.channel
       AND p.state='current' AND julianday(p.last_seen_at) BETWEEN julianday('now')-1.5 AND julianday('now')+1.0/1440
     )
   )
 )
BEGIN
 INSERT INTO promotion_stock_days(site,channel,sku,day,min_available,first_at,last_at)
 VALUES(NEW.site,NEW.channel,NEW.sku,date('now',CASE WHEN NEW.site IN ('马来西亚','菲律宾') THEN '+8 hours' ELSE '+7 hours' END),MIN(OLD.qty-OLD.reserved_qty,NEW.qty-NEW.reserved_qty),strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))
 ON CONFLICT(site,channel,sku,day) DO UPDATE SET min_available=MIN(min_available,excluded.min_available),last_at=excluded.last_at;
END;
