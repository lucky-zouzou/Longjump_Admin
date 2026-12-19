-- Keep every effective CNY -> IDR rate used for wholesale pricing. A link on the latest
-- price opts a SKU in. Manual IDR publications and withdrawals have no link.
CREATE TABLE wholesale_fx_rates (
 day TEXT NOT NULL,
 rate TEXT NOT NULL CHECK(CAST(rate AS REAL)>0),
 provider TEXT NOT NULL,
 effective_at TEXT PRIMARY KEY NOT NULL,
 applied_at TEXT NOT NULL,
 CHECK(date(effective_at,'+7 hours')=day)
);
--> statement-breakpoint
CREATE INDEX wholesale_fx_by_day ON wholesale_fx_rates(day,effective_at);
--> statement-breakpoint
CREATE TRIGGER guard_wholesale_rate BEFORE INSERT ON wholesale_fx_rates
WHEN EXISTS(SELECT 1 FROM wholesale_fx_rates WHERE effective_at>=NEW.effective_at)
BEGIN SELECT RAISE(ABORT,'guard_wholesale_rate'); END;
--> statement-breakpoint
CREATE TABLE wholesale_price_fx (
 price_id TEXT PRIMARY KEY NOT NULL REFERENCES wholesale_prices(id),
 effective_at TEXT NOT NULL REFERENCES wholesale_fx_rates(effective_at),
 standard_cents INTEGER NOT NULL CHECK(standard_cents>0),
 minimum_cents INTEGER NOT NULL CHECK(minimum_cents>0 AND minimum_cents<=standard_cents)
);
--> statement-breakpoint
CREATE TRIGGER immutable_wholesale_fx_day_update BEFORE UPDATE ON wholesale_fx_rates BEGIN SELECT RAISE(ABORT,'immutable wholesale rate'); END;
--> statement-breakpoint
CREATE TRIGGER immutable_wholesale_fx_day_delete BEFORE DELETE ON wholesale_fx_rates BEGIN SELECT RAISE(ABORT,'immutable wholesale rate'); END;
--> statement-breakpoint
CREATE TRIGGER immutable_wholesale_price_fx_update BEFORE UPDATE ON wholesale_price_fx BEGIN SELECT RAISE(ABORT,'immutable wholesale base'); END;
--> statement-breakpoint
CREATE TRIGGER immutable_wholesale_price_fx_delete BEFORE DELETE ON wholesale_price_fx BEGIN SELECT RAISE(ABORT,'immutable wholesale base'); END;
--> statement-breakpoint
CREATE TRIGGER maintenance_wholesale_fx_rates_insert BEFORE INSERT ON wholesale_fx_rates
WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
--> statement-breakpoint
CREATE TRIGGER maintenance_wholesale_price_fx_insert BEFORE INSERT ON wholesale_price_fx
WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
