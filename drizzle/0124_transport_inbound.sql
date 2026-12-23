-- A link owns an immutable source line. A receipt may already have been booked
-- manually, in which case reconciliation attaches proof without another delta.
CREATE INDEX qianyi_transport_incoming ON qianyi_inventory_logs(site,warehouse_id,bill_number,run_id)
 WHERE json_extract(payload_json,'$.bizType') IN ('I_FIRST_LEG','I_PURCHASE','I_FIRST_LEG_WITHDRAW_SHIPPED','A_FIRST_LEG_WITHDRAW_SHIPPED');
CREATE TABLE transport_inbound_links (
 source_key TEXT PRIMARY KEY NOT NULL,
 source TEXT NOT NULL CHECK(source IN ('qianyi','history')),
 source_hash TEXT NOT NULL,
 source_kind TEXT NOT NULL CHECK(source_kind IN ('log','document','legacy')),
 source_id TEXT NOT NULL,
 leg_id TEXT NOT NULL REFERENCES transport_legs(id),
 leg_item_id TEXT NOT NULL REFERENCES transport_leg_items(id),
 receipt_id TEXT NOT NULL REFERENCES transport_receipts(id),
 document_no TEXT NOT NULL COLLATE NOCASE,
 asn_no TEXT NOT NULL DEFAULT '' COLLATE NOCASE,
 waybill TEXT NOT NULL,
 site TEXT NOT NULL,
 channel TEXT NOT NULL,
 sku TEXT NOT NULL,
 qty INTEGER NOT NULL CHECK(qty>0),
 matched_at TEXT NOT NULL,
 UNIQUE(source_kind,source_id,site,channel,sku)
);
CREATE INDEX idx_transport_inbound_leg ON transport_inbound_links(leg_id,leg_item_id);
CREATE INDEX idx_transport_inbound_item ON transport_inbound_links(leg_item_id);
CREATE INDEX idx_transport_inbound_document ON transport_inbound_links(document_no,sku);
CREATE INDEX idx_transport_inbound_asn ON transport_inbound_links(asn_no,sku);
CREATE TABLE transport_inbound_issues (
 leg_id TEXT NOT NULL REFERENCES transport_legs(id) ON DELETE CASCADE,
 document_no TEXT NOT NULL,
 sku TEXT NOT NULL,
 message TEXT NOT NULL,
 created_at TEXT NOT NULL,
 PRIMARY KEY(leg_id,document_no,sku,message)
);
CREATE TABLE transport_inbound_refs (
 leg_id TEXT NOT NULL REFERENCES transport_legs(id) ON DELETE CASCADE,
 document_no TEXT NOT NULL COLLATE NOCASE,
 actor_id TEXT NOT NULL REFERENCES users(id),
 created_at TEXT NOT NULL,
 PRIMARY KEY(leg_id,document_no)
);
CREATE INDEX idx_transport_inbound_ref ON transport_inbound_refs(document_no);
-- Protect the existing manual historical-writeoff workflow in both directions.
CREATE TRIGGER guard_inbound_void_claim BEFORE INSERT ON transport_leg_void_sources
WHEN EXISTS(SELECT 1 FROM transport_inbound_links a WHERE a.source_kind=NEW.source_kind AND a.source_id=NEW.source_id AND a.sku=NEW.sku AND a.site=NEW.site AND a.channel=NEW.channel)
BEGIN SELECT RAISE(ABORT,'guard_history_claimed'); END;
CREATE TRIGGER guard_inbound_link BEFORE INSERT ON transport_inbound_links
WHEN EXISTS(SELECT 1 FROM transport_leg_void_sources v WHERE v.source_kind=NEW.source_kind AND v.source_id=NEW.source_id AND v.sku=NEW.sku AND v.site=NEW.site AND v.channel=NEW.channel)
 OR NOT EXISTS(SELECT 1 FROM transport_leg_items i JOIN transport_legs l ON l.id=i.leg_id JOIN transport_receipt_items r ON r.leg_item_id=i.id AND r.receipt_id=NEW.receipt_id
 WHERE i.id=NEW.leg_item_id AND l.id=NEW.leg_id AND i.sku=NEW.sku AND l.site=NEW.site AND l.channel=NEW.channel AND l.stage<>'voided')
BEGIN SELECT RAISE(ABORT,'guard_inbound_link'); END;
-- A duplicate cannot race a scheduled match via either manual entry point.
CREATE TRIGGER guard_inbound_transport_no BEFORE INSERT ON transport_receipts
WHEN EXISTS(SELECT 1 FROM transport_inbound_links WHERE document_no=trim(NEW.receipt_no) OR asn_no=trim(NEW.receipt_no))
 OR EXISTS(SELECT 1 FROM inbound_documents WHERE receipt_no=trim(NEW.receipt_no) COLLATE NOCASE)
 OR EXISTS(SELECT 1 FROM inbound_receipts WHERE receipt_no=trim(NEW.receipt_no) COLLATE NOCASE)
 OR EXISTS(SELECT 1 FROM transport_receipts WHERE receipt_no=trim(NEW.receipt_no) COLLATE NOCASE)
BEGIN SELECT RAISE(ABORT,'guard_inbound_duplicate'); END;
CREATE TRIGGER guard_inbound_document_no BEFORE INSERT ON inbound_documents
WHEN EXISTS(SELECT 1 FROM transport_inbound_links WHERE document_no=trim(NEW.receipt_no) OR asn_no=trim(NEW.receipt_no))
 OR EXISTS(SELECT 1 FROM transport_receipts WHERE receipt_no=trim(NEW.receipt_no) COLLATE NOCASE)
BEGIN SELECT RAISE(ABORT,'guard_inbound_duplicate'); END;
CREATE TRIGGER maintenance_transport_inbound_links_insert BEFORE INSERT ON transport_inbound_links
WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_transport_inbound_links_insert AFTER INSERT ON transport_inbound_links
BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER maintenance_transport_inbound_links_update BEFORE UPDATE ON transport_inbound_links
WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_transport_inbound_links_update AFTER UPDATE ON transport_inbound_links
BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER maintenance_transport_inbound_links_delete BEFORE DELETE ON transport_inbound_links
WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_transport_inbound_links_delete AFTER DELETE ON transport_inbound_links
BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER maintenance_transport_inbound_issues_insert BEFORE INSERT ON transport_inbound_issues
WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_transport_inbound_issues_insert AFTER INSERT ON transport_inbound_issues
BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER maintenance_transport_inbound_issues_update BEFORE UPDATE ON transport_inbound_issues
WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_transport_inbound_issues_update AFTER UPDATE ON transport_inbound_issues
BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER maintenance_transport_inbound_issues_delete BEFORE DELETE ON transport_inbound_issues
WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_transport_inbound_issues_delete AFTER DELETE ON transport_inbound_issues
BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER maintenance_transport_inbound_refs_insert BEFORE INSERT ON transport_inbound_refs
WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_transport_inbound_refs_insert AFTER INSERT ON transport_inbound_refs
BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER maintenance_transport_inbound_refs_update BEFORE UPDATE ON transport_inbound_refs
WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_transport_inbound_refs_update AFTER UPDATE ON transport_inbound_refs
BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER maintenance_transport_inbound_refs_delete BEFORE DELETE ON transport_inbound_refs
WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_transport_inbound_refs_delete AFTER DELETE ON transport_inbound_refs
BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
