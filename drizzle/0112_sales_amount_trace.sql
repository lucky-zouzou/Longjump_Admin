-- Operational evidence only. Keep original sales, stock and financial snapshots intact.
CREATE TABLE qianyi_order_refs (
 shop_id TEXT NOT NULL, reference TEXT NOT NULL, order_id TEXT NOT NULL,
 PRIMARY KEY(shop_id,reference,order_id)
);
--> statement-breakpoint
CREATE INDEX qianyi_order_by_number ON qianyi_order_refs(shop_id,order_id);
--> statement-breakpoint
CREATE TABLE qianyi_amount_lines (
 record_id TEXT NOT NULL REFERENCES sales_records(id),
 fact_id TEXT REFERENCES erp_facts(id),
 shop_id TEXT NOT NULL REFERENCES qianyi_shops(id),
 order_id TEXT NOT NULL, line_id TEXT NOT NULL, qty INTEGER NOT NULL CHECK(qty>0),
 original_qty INTEGER NOT NULL, original_currency TEXT NOT NULL, original_amount REAL,
 currency TEXT NOT NULL, amount REAL, reason TEXT NOT NULL,
 settlement_id TEXT REFERENCES erp_facts(id), run_id TEXT NOT NULL REFERENCES qianyi_runs(id),
 PRIMARY KEY(record_id,shop_id,order_id,line_id), UNIQUE(fact_id,record_id)
);
--> statement-breakpoint
CREATE INDEX qianyi_amount_order ON qianyi_amount_lines(shop_id,order_id);
--> statement-breakpoint
CREATE INDEX qianyi_amount_fact ON qianyi_amount_lines(fact_id,shop_id,qty);
--> statement-breakpoint
CREATE INDEX sales_by_import ON sales_records(import_id);
--> statement-breakpoint
CREATE INDEX sales_active_date ON sales_records(business_date) WHERE reversed_at IS NULL;
--> statement-breakpoint
CREATE INDEX erp_amount_return ON erp_facts(json_extract(payload_json,'$.onlineOrderNumber'),shop_id,kind);
--> statement-breakpoint
CREATE INDEX erp_amount_order ON erp_facts(order_id,shop_id,kind);
--> statement-breakpoint
CREATE INDEX erp_amount_platform ON erp_facts(json_extract(payload_json,'$.ordersn'),shop_id,kind);
--> statement-breakpoint
-- A revised transaction or a finance exclusion invalidates the projection immediately.
CREATE VIEW operating_amount_lines AS
 SELECT l.*, (SELECT name FROM qianyi_shops WHERE id=l.shop_id) shop_name,
 CASE WHEN l.amount IS NOT NULL AND (SELECT currency FROM qianyi_shops WHERE id=l.shop_id)=l.currency AND
  (l.settlement_id IS NULL OR (
   EXISTS(SELECT 1 FROM erp_latest_facts f WHERE f.id=l.settlement_id)
   AND COALESCE((SELECT disposition FROM erp_source_decisions d WHERE d.fact_id=l.settlement_id ORDER BY revision DESC LIMIT 1),'reopen')<>'not_financial'
  )) THEN l.amount END verified_amount
 FROM qianyi_amount_lines l;
--> statement-breakpoint
CREATE VIEW operating_sales_records AS
 SELECT r.id,r.import_id,r.business_date,r.site,r.channel,r.sku,r.source_ref,r.reversed_at,r.ad_cost,
 COALESCE(l.qty,r.qty) qty,CASE WHEN l.verified_amount IS NOT NULL THEN l.currency ELSE r.currency END currency,
 CASE WHEN l.record_id IS NULL THEN r.reported_amount ELSE l.verified_amount END reported_amount,
 l.shop_name, CASE WHEN l.amount IS NOT NULL AND l.verified_amount IS NULL THEN '来源已变更，待重新核对'
  WHEN l.record_id IS NULL AND r.source_ref LIKE 'QIANYI:%' AND (r.reported_amount IS NULL OR (r.currency='USD' AND r.reported_amount=0))
  THEN CASE WHEN EXISTS (SELECT 1 FROM qianyi_sales_batches b WHERE b.business_date=r.business_date AND b.site=r.site AND b.channel=r.channel AND b.import_id=r.import_id AND b.status='review')
    THEN '千易源单有变更，日报待复核'
    WHEN EXISTS (SELECT 1 FROM qianyi_snapshots s WHERE s.kind='amount_scan' AND s.scope=r.business_date) THEN '历史原单未完整匹配，待重新核对'
    WHEN r.currency='USD' THEN '美元金额待核，需对照千易原单' ELSE '千易原单缺实付金额' END
  ELSE l.reason END amount_reason,
 l.verified_amount IS NOT NULL recovered
 FROM sales_records r LEFT JOIN operating_amount_lines l ON l.record_id=r.id
  AND l.original_qty=r.qty AND l.original_currency=r.currency AND l.original_amount IS r.reported_amount
  AND r.ad_cost IS NULL AND r.source_ref LIKE 'QIANYI:%'
  AND EXISTS (SELECT 1 FROM qianyi_sales_batches b WHERE b.business_date=r.business_date AND b.site=r.site AND b.channel=r.channel AND b.import_id=r.import_id AND b.status='imported');
--> statement-breakpoint
CREATE VIEW operating_shop_records AS
 SELECT r.id,r.import_id,r.business_date,r.site,r.channel,r.sku,r.source_ref,r.reversed_at,r.ad_cost,r.qty,
 r.shop_id,r.original_owner,r.source_status,
 CASE WHEN l.verified_amount IS NOT NULL THEN l.currency ELSE r.currency END currency,
 COALESCE(l.verified_amount,r.reported_amount) reported_amount,
 sh.name shop_name,CASE WHEN r.source_status='review' THEN '千易源单有变更，日报待复核' WHEN l.amount IS NOT NULL AND l.verified_amount IS NULL THEN '来源已变更，待重新核对' ELSE l.reason END amount_reason,
 l.verified_amount IS NOT NULL recovered
 FROM sales_shop_records r JOIN qianyi_shops sh ON sh.id=r.shop_id
 LEFT JOIN operating_amount_lines l ON l.fact_id=r.id AND l.shop_id=r.shop_id AND l.qty=r.qty AND r.source_status='imported'
 AND EXISTS(SELECT 1 FROM sales_records sr WHERE sr.id=l.record_id AND sr.import_id=r.import_id
  AND sr.qty=l.original_qty AND sr.currency=l.original_currency AND sr.reported_amount IS l.original_amount AND sr.ad_cost IS NULL);

--> statement-breakpoint
-- Invalidate an earlier day immediately on new contradictory evidence,
-- even if the next history scan has not yet rotated back to that day.
CREATE TRIGGER invalidate_amount_reference AFTER INSERT ON qianyi_order_refs
BEGIN
 UPDATE qianyi_amount_lines SET amount=NULL,reason='平台单号重复，待核对'
 WHERE shop_id=NEW.shop_id AND amount IS NOT NULL AND order_id IN
  (SELECT order_id FROM qianyi_order_refs WHERE shop_id=NEW.shop_id AND reference=NEW.reference AND order_id<>NEW.order_id);
END;
--> statement-breakpoint
CREATE TRIGGER invalidate_amount_fact AFTER INSERT ON erp_facts WHEN NEW.kind IN ('return','settlement')
BEGIN
 UPDATE qianyi_amount_lines SET amount=NULL,reason='平台交易或退货有更新，待重新核对'
 WHERE shop_id=NEW.shop_id AND amount IS NOT NULL AND order_id IN (
  SELECT order_id FROM qianyi_order_refs WHERE shop_id=NEW.shop_id AND reference IN
    (NEW.order_id,json_extract(NEW.payload_json,'$.ordersn'),json_extract(NEW.payload_json,'$.onlineOrderNumber'))
  UNION SELECT NEW.order_id
 );
END;
--> statement-breakpoint
CREATE TRIGGER maintenance_qianyi_order_refs_insert BEFORE INSERT ON qianyi_order_refs
WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
--> statement-breakpoint
CREATE TRIGGER maintenance_qianyi_order_refs_update BEFORE UPDATE ON qianyi_order_refs
WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
--> statement-breakpoint
CREATE TRIGGER maintenance_qianyi_order_refs_delete BEFORE DELETE ON qianyi_order_refs
WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
--> statement-breakpoint
CREATE TRIGGER maintenance_qianyi_amount_lines_insert BEFORE INSERT ON qianyi_amount_lines
WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
--> statement-breakpoint
CREATE TRIGGER maintenance_qianyi_amount_lines_update BEFORE UPDATE ON qianyi_amount_lines
WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
--> statement-breakpoint
CREATE TRIGGER maintenance_qianyi_amount_lines_delete BEFORE DELETE ON qianyi_amount_lines
WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
