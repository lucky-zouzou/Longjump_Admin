-- One external packing list may contain lines from several purchase orders.
-- Pending records reserve document numbers only. Shipment and stock move on approval.
CREATE TABLE offline_transport_requests (
 id TEXT PRIMARY KEY NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','withdrawn','rejected')),
 packing_no TEXT NOT NULL COLLATE NOCASE,
 evidence_ref TEXT NOT NULL COLLATE NOCASE,
 batch_no TEXT NOT NULL COLLATE NOCASE,
 carrier_name TEXT NOT NULL,
 container_no TEXT NOT NULL,
 bill_no TEXT NOT NULL,
 shipped_date TEXT NOT NULL,
 reason TEXT NOT NULL,
 note TEXT NOT NULL,
 source_key TEXT NOT NULL,
 rows_json TEXT NOT NULL CHECK(json_valid(rows_json) AND json_array_length(rows_json)>0),
 total_qty INTEGER NOT NULL CHECK(total_qty>0),
 submitted_by TEXT NOT NULL REFERENCES users(id),
 submitter_name TEXT NOT NULL,
 submitter_role TEXT NOT NULL,
 created_at TEXT NOT NULL,
 reviewed_by TEXT REFERENCES users(id),
 reviewer_name TEXT,
 reviewed_at TEXT,
 review_note TEXT,
 batch_id TEXT UNIQUE REFERENCES transport_batches(id),
 CHECK ((status='approved')=(batch_id IS NOT NULL)),
 CHECK ((status='pending')=(reviewed_by IS NULL)),
 CHECK ((status='pending')=(reviewed_at IS NULL)),
 CHECK (status='pending' OR (status='withdrawn')=(submitted_by=reviewed_by))
);
--> statement-breakpoint
CREATE UNIQUE INDEX uq_offline_packing ON offline_transport_requests(packing_no) WHERE status IN ('pending','approved');
--> statement-breakpoint
CREATE UNIQUE INDEX uq_offline_evidence ON offline_transport_requests(evidence_ref) WHERE status IN ('pending','approved');
--> statement-breakpoint
CREATE UNIQUE INDEX uq_offline_batch ON offline_transport_requests(batch_no) WHERE status IN ('pending','approved');
--> statement-breakpoint
CREATE INDEX idx_offline_review ON offline_transport_requests(status,created_at);
--> statement-breakpoint
CREATE INDEX idx_offline_submitter ON offline_transport_requests(submitted_by,created_at);
--> statement-breakpoint
CREATE TRIGGER immutable_offline_transport BEFORE UPDATE ON offline_transport_requests
WHEN OLD.status<>'pending' OR NEW.status='pending' OR NEW.id<>OLD.id
 OR NEW.source_key<>OLD.source_key OR NEW.rows_json<>OLD.rows_json OR NEW.total_qty<>OLD.total_qty
 OR NEW.packing_no<>OLD.packing_no OR NEW.evidence_ref<>OLD.evidence_ref OR NEW.batch_no<>OLD.batch_no
 OR NEW.carrier_name<>OLD.carrier_name OR NEW.container_no<>OLD.container_no OR NEW.bill_no<>OLD.bill_no
 OR NEW.shipped_date<>OLD.shipped_date OR NEW.reason<>OLD.reason OR NEW.note<>OLD.note
 OR NEW.submitted_by<>OLD.submitted_by OR NEW.submitter_role<>OLD.submitter_role
 OR NEW.submitter_name<>OLD.submitter_name OR NEW.created_at<>OLD.created_at
 OR (NEW.status='approved' AND NOT EXISTS (
    SELECT 1 FROM transport_batches b WHERE b.id=NEW.batch_id AND b.batch_no=OLD.batch_no AND b.total_shipped_qty=OLD.total_qty))
BEGIN SELECT RAISE(ABORT,'immutable_offline_transport'); END;
--> statement-breakpoint
CREATE TRIGGER immutable_offline_transport_delete BEFORE DELETE ON offline_transport_requests
BEGIN SELECT RAISE(ABORT,'immutable_offline_transport'); END;
--> statement-breakpoint
CREATE TRIGGER guard_offline_packing BEFORE INSERT ON offline_transport_requests
WHEN EXISTS(SELECT 1 FROM factory_dispatch_notices WHERE packing_no=NEW.packing_no COLLATE NOCASE)
 OR EXISTS(SELECT 1 FROM transport_batches WHERE batch_no=NEW.batch_no COLLATE NOCASE)
BEGIN SELECT RAISE(ABORT,'guard_offline_packing'); END;
--> statement-breakpoint
CREATE TRIGGER guard_online_packing BEFORE UPDATE OF packing_no ON factory_dispatch_notices
WHEN NEW.packing_no IS NOT NULL AND EXISTS(
 SELECT 1 FROM offline_transport_requests WHERE packing_no=NEW.packing_no AND status IN ('pending','approved'))
BEGIN SELECT RAISE(ABORT,'guard_online_packing'); END;

-- Keep historical evidence separate from factory-signed notices.
--> statement-breakpoint
CREATE TABLE offline_stock_dispatches (
 request_id TEXT NOT NULL REFERENCES offline_transport_requests(id),
 allocation_id TEXT NOT NULL REFERENCES factory_stock_allocations(id),
 qty INTEGER NOT NULL CHECK(qty>0),
 created_at TEXT NOT NULL,
 PRIMARY KEY(request_id,allocation_id)
);

--> statement-breakpoint
CREATE INDEX idx_dispatch_transport_batch ON factory_dispatch_notices(transport_batch_id) WHERE transport_batch_id IS NOT NULL;
--> statement-breakpoint
CREATE TRIGGER maintenance_offline_transport_insert BEFORE INSERT ON offline_transport_requests
WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
--> statement-breakpoint
CREATE TRIGGER maintenance_offline_transport_review BEFORE UPDATE ON offline_transport_requests
WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
--> statement-breakpoint
CREATE TRIGGER guard_offline_stock_dispatch BEFORE INSERT ON offline_stock_dispatches
WHEN NOT EXISTS(SELECT 1 FROM offline_transport_requests WHERE id=NEW.request_id AND status='pending')
 OR EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_offline_stock_dispatch'); END;
--> statement-breakpoint
CREATE TRIGGER immutable_offline_stock_update BEFORE UPDATE ON offline_stock_dispatches
BEGIN SELECT RAISE(ABORT,'immutable_offline_stock_dispatch'); END;
--> statement-breakpoint
CREATE TRIGGER immutable_offline_stock_delete BEFORE DELETE ON offline_stock_dispatches
BEGIN SELECT RAISE(ABORT,'immutable_offline_stock_dispatch'); END;
