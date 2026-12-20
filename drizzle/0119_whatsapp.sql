-- The signed inbox and the staff ledger share an append-only journal.
CREATE TABLE whatsapp_events (
 seq INTEGER PRIMARY KEY AUTOINCREMENT,
 id TEXT NOT NULL UNIQUE,
 line_id TEXT NOT NULL,
 peer TEXT NOT NULL,
 subject TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('inbound','status','note','consent','revoke','prepared','sending','accepted','failed','unknown','draft')),
 ref TEXT NOT NULL,
 data_json TEXT NOT NULL CHECK(json_valid(data_json)),
 actor_id TEXT,
 occurred_ms INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX wa_incoming ON whatsapp_events(line_id,kind,ref) WHERE kind IN ('inbound','status','sending','accepted','draft');
--> statement-breakpoint
CREATE INDEX wa_conversation ON whatsapp_events(line_id,peer,seq);
--> statement-breakpoint
CREATE INDEX wa_related ON whatsapp_events(line_id,subject,kind,ref);
--> statement-breakpoint
CREATE TRIGGER immutable_whatsapp_events_update BEFORE UPDATE ON whatsapp_events BEGIN SELECT RAISE(ABORT,'immutable whatsapp event'); END;
--> statement-breakpoint
CREATE TRIGGER immutable_whatsapp_events_delete BEFORE DELETE ON whatsapp_events BEGIN SELECT RAISE(ABORT,'immutable whatsapp event'); END;
--> statement-breakpoint
CREATE TRIGGER maintenance_whatsapp_events_insert BEFORE INSERT ON whatsapp_events
WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
