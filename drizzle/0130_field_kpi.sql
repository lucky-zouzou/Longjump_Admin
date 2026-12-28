-- The KPI ledger records evaluations only. It never posts wholesale cash or stock.
CREATE TABLE field_kpi_entries (
  id TEXT PRIMARY KEY NOT NULL,
  month TEXT NOT NULL,
  sales_user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('daily','contact','lead','payment','roster','weight','result')),
  entry_key TEXT NOT NULL,
  period INTEGER NOT NULL DEFAULT 0,
  review TEXT NOT NULL CHECK (review IN ('pending','approved','rejected','recorded','open')),
  payload_json TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL CHECK (version>0),
  updated_by TEXT NOT NULL REFERENCES users(id),
  updated_at TEXT NOT NULL,
  UNIQUE (month,sales_user_id,kind,entry_key,period),
  CHECK ((kind='payment' AND period IN (1,2)) OR (kind<>'payment' AND period=0))
);
--> statement-breakpoint
CREATE INDEX idx_field_kpi_roster ON field_kpi_entries(month,sales_user_id) WHERE kind='roster';
