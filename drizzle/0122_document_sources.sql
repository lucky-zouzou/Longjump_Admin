CREATE TABLE document_sync_events (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('drive','vision','storage')),
  source_key TEXT NOT NULL,
  version TEXT NOT NULL DEFAULT '',
  digest TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK(status IN ('ready','failed')),
  actor_id TEXT REFERENCES users(id),
  checked_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX document_source_latest ON document_sync_events(kind,source_key,checked_at DESC);
--> statement-breakpoint
CREATE INDEX document_vision_limits ON document_sync_events(actor_id,kind,checked_at DESC);
--> statement-breakpoint
CREATE TRIGGER guard_document_sync BEFORE INSERT ON document_sync_events
WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
