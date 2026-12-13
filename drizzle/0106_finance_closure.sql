-- Review replaces invalid links, never the original bank evidence.
CREATE TABLE warehouse_refund_replacements (
 id TEXT PRIMARY KEY,
 receipt_id TEXT NOT NULL REFERENCES warehouse_return_receipts(id),
 business_date TEXT NOT NULL,
 link_hash TEXT NOT NULL,
 invalid_ids TEXT NOT NULL,
 replacement_ids TEXT NOT NULL,
 amount INTEGER NOT NULL CHECK(amount>0),
 reviewer_id TEXT NOT NULL REFERENCES users(id),
 evidence TEXT NOT NULL,
 created_at TEXT NOT NULL,
 UNIQUE(receipt_id,link_hash)
);
CREATE TRIGGER warehouse_refund_replacement_guard BEFORE INSERT ON warehouse_refund_replacements
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) THEN RAISE(ABORT,'guard_maintenance') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM finance_period_events p WHERE p.status='closed' AND p.revision=(SELECT MAX(x.revision) FROM finance_period_events x WHERE x.month=p.month) AND substr(NEW.business_date,1,7)<=p.month) THEN RAISE(ABORT,'closed finance period') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM warehouse_return_refund_links l WHERE l.receipt_id=NEW.receipt_id AND l.actor_id=NEW.reviewer_id AND l.id IN (SELECT value FROM json_each(NEW.replacement_ids))) THEN RAISE(ABORT,'guard_refund_self_review') END;
END;
CREATE TRIGGER warehouse_refund_replacement_clock AFTER INSERT ON warehouse_refund_replacements BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER warehouse_refund_replacement_immutable_update BEFORE UPDATE ON warehouse_refund_replacements BEGIN SELECT RAISE(ABORT,'immutable replacement review'); END;
CREATE TRIGGER warehouse_refund_replacement_immutable_delete BEFORE DELETE ON warehouse_refund_replacements BEGIN SELECT RAISE(ABORT,'immutable replacement review'); END;

CREATE TRIGGER reopen_shop_case_store_cost_statements AFTER INSERT ON store_cost_statements
BEGIN
 INSERT INTO reconciliation_events(id,case_key,version,data_json,actor_id,created_at)
 SELECT lower(hex(randomblob(16))),case_key,version+1,json_object('state','recheck','source','store_cost_statements','sourceId',NEW.id),NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now')
 FROM reconciliation_cases WHERE kind='operating_finance' AND state='resolved' AND json_extract(scope_json,'$.shopId')=NEW.shop_id AND NEW.from_date<=json_extract(scope_json,'$.to') AND substr(NEW.to_date,1,7)>=json_extract(scope_json,'$.month');
 UPDATE reconciliation_cases SET version=version+1,state='recheck',issue='核算凭证变更，请重新核实',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE kind='operating_finance' AND state='resolved' AND json_extract(scope_json,'$.shopId')=NEW.shop_id AND NEW.from_date<=json_extract(scope_json,'$.to') AND substr(NEW.to_date,1,7)>=json_extract(scope_json,'$.month');
END;

CREATE TRIGGER reopen_shop_case_finance_rates AFTER INSERT ON finance_rates
BEGIN
 INSERT INTO reconciliation_events(id,case_key,version,data_json,actor_id,created_at)
 SELECT lower(hex(randomblob(16))),case_key,version+1,json_object('state','recheck','source','finance_rates','sourceId',NEW.id),NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now')
 FROM reconciliation_cases WHERE kind='operating_finance' AND state='resolved' AND json_extract(scope_json,'$.month')=NEW.month;
 UPDATE reconciliation_cases SET version=version+1,state='recheck',issue='核算凭证变更，请重新核实',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE kind='operating_finance' AND state='resolved' AND json_extract(scope_json,'$.month')=NEW.month;
END;

CREATE TRIGGER reopen_shop_case_finance_documents AFTER INSERT ON finance_documents
BEGIN
 INSERT INTO reconciliation_events(id,case_key,version,data_json,actor_id,created_at)
 SELECT lower(hex(randomblob(16))),case_key,version+1,json_object('state','recheck','source','finance_documents','sourceId',NEW.id),NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now')
 FROM reconciliation_cases WHERE kind='operating_finance' AND state='resolved' AND NEW.kind='platform_settlement' AND json_extract(scope_json,'$.shopId')=json_extract(NEW.data_json,'$.shopId') AND json_extract(NEW.data_json,'$.from')<=json_extract(scope_json,'$.to') AND substr(json_extract(NEW.data_json,'$.to'),1,7)>=json_extract(scope_json,'$.month');
 UPDATE reconciliation_cases SET version=version+1,state='recheck',issue='核算凭证变更，请重新核实',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE kind='operating_finance' AND state='resolved' AND NEW.kind='platform_settlement' AND json_extract(scope_json,'$.shopId')=json_extract(NEW.data_json,'$.shopId') AND json_extract(NEW.data_json,'$.from')<=json_extract(scope_json,'$.to') AND substr(json_extract(NEW.data_json,'$.to'),1,7)>=json_extract(scope_json,'$.month');
END;

CREATE TRIGGER reopen_shop_case_ads_insert AFTER INSERT ON sales_ad_spend
BEGIN
 INSERT INTO reconciliation_events(id,case_key,version,data_json,actor_id,created_at)
 SELECT lower(hex(randomblob(16))),case_key,version+1,json_object('state','recheck','source','sales_ad_spend','sourceId',NEW.id),NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now')
 FROM reconciliation_cases WHERE kind='operating_finance' AND state='resolved' AND ((NEW.business_date BETWEEN json_extract(scope_json,'$.month')||'-01' AND json_extract(scope_json,'$.to') AND EXISTS(SELECT 1 FROM qianyi_shops s WHERE s.id=json_extract(scope_json,'$.shopId') AND s.site=NEW.site AND s.channel=NEW.channel)));
 UPDATE reconciliation_cases SET version=version+1,state='recheck',issue='运营广告来源变更，请重新核实',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE kind='operating_finance' AND state='resolved' AND ((NEW.business_date BETWEEN json_extract(scope_json,'$.month')||'-01' AND json_extract(scope_json,'$.to') AND EXISTS(SELECT 1 FROM qianyi_shops s WHERE s.id=json_extract(scope_json,'$.shopId') AND s.site=NEW.site AND s.channel=NEW.channel)));
END;

CREATE TRIGGER reopen_shop_case_ads_update AFTER UPDATE ON sales_ad_spend
BEGIN
 INSERT INTO reconciliation_events(id,case_key,version,data_json,actor_id,created_at)
 SELECT lower(hex(randomblob(16))),case_key,version+1,json_object('state','recheck','source','sales_ad_spend','sourceId',NEW.id),NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now')
 FROM reconciliation_cases WHERE kind='operating_finance' AND state='resolved' AND ((NEW.business_date BETWEEN json_extract(scope_json,'$.month')||'-01' AND json_extract(scope_json,'$.to') AND EXISTS(SELECT 1 FROM qianyi_shops s WHERE s.id=json_extract(scope_json,'$.shopId') AND s.site=NEW.site AND s.channel=NEW.channel)) OR (OLD.business_date BETWEEN json_extract(scope_json,'$.month')||'-01' AND json_extract(scope_json,'$.to') AND EXISTS(SELECT 1 FROM qianyi_shops s WHERE s.id=json_extract(scope_json,'$.shopId') AND s.site=OLD.site AND s.channel=OLD.channel)));
 UPDATE reconciliation_cases SET version=version+1,state='recheck',issue='运营广告来源变更，请重新核实',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE kind='operating_finance' AND state='resolved' AND ((NEW.business_date BETWEEN json_extract(scope_json,'$.month')||'-01' AND json_extract(scope_json,'$.to') AND EXISTS(SELECT 1 FROM qianyi_shops s WHERE s.id=json_extract(scope_json,'$.shopId') AND s.site=NEW.site AND s.channel=NEW.channel)) OR (OLD.business_date BETWEEN json_extract(scope_json,'$.month')||'-01' AND json_extract(scope_json,'$.to') AND EXISTS(SELECT 1 FROM qianyi_shops s WHERE s.id=json_extract(scope_json,'$.shopId') AND s.site=OLD.site AND s.channel=OLD.channel)));
END;

CREATE TRIGGER reopen_shop_case_ads_delete AFTER DELETE ON sales_ad_spend
BEGIN
 INSERT INTO reconciliation_events(id,case_key,version,data_json,actor_id,created_at)
 SELECT lower(hex(randomblob(16))),case_key,version+1,json_object('state','recheck','source','sales_ad_spend','sourceId',OLD.id),NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now')
 FROM reconciliation_cases WHERE kind='operating_finance' AND state='resolved' AND ((OLD.business_date BETWEEN json_extract(scope_json,'$.month')||'-01' AND json_extract(scope_json,'$.to') AND EXISTS(SELECT 1 FROM qianyi_shops s WHERE s.id=json_extract(scope_json,'$.shopId') AND s.site=OLD.site AND s.channel=OLD.channel)));
 UPDATE reconciliation_cases SET version=version+1,state='recheck',issue='运营广告来源变更，请重新核实',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE kind='operating_finance' AND state='resolved' AND ((OLD.business_date BETWEEN json_extract(scope_json,'$.month')||'-01' AND json_extract(scope_json,'$.to') AND EXISTS(SELECT 1 FROM qianyi_shops s WHERE s.id=json_extract(scope_json,'$.shopId') AND s.site=OLD.site AND s.channel=OLD.channel)));
END;
