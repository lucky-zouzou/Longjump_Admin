CREATE TABLE transport_writeoff_requests (
 id TEXT PRIMARY KEY,
 leg_item_id TEXT NOT NULL REFERENCES transport_leg_items(id),
 qty INTEGER NOT NULL CHECK(qty>0),
 reason TEXT NOT NULL,
 actor_id TEXT NOT NULL REFERENCES users(id),
 created_at TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
 reviewer_id TEXT REFERENCES users(id),
 review_note TEXT,
 reviewed_at TEXT,
 CHECK((status='pending' AND reviewer_id IS NULL AND reviewed_at IS NULL) OR
       (status<>'pending' AND reviewer_id IS NOT NULL AND reviewer_id<>actor_id AND reviewed_at IS NOT NULL))
);
CREATE UNIQUE INDEX transport_writeoff_pending ON transport_writeoff_requests(leg_item_id) WHERE status='pending';
CREATE INDEX transport_writeoff_history ON transport_writeoff_requests(leg_item_id,status);
CREATE TRIGGER maintenance_transport_writeoff_requests_insert BEFORE INSERT ON transport_writeoff_requests WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_transport_writeoff_requests_insert AFTER INSERT ON transport_writeoff_requests BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER maintenance_transport_writeoff_requests_update BEFORE UPDATE ON transport_writeoff_requests WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_transport_writeoff_requests_update AFTER UPDATE ON transport_writeoff_requests BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER maintenance_transport_writeoff_requests_delete BEFORE DELETE ON transport_writeoff_requests WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_transport_writeoff_requests_delete AFTER DELETE ON transport_writeoff_requests BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
