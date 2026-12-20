-- A booking records transport only. Stock, dispatch, returns, and payments
-- continue through the existing wholesale ledger and its explicit confirmations.
CREATE TABLE biteship_bookings (
  reference TEXT PRIMARY KEY,
  environment TEXT NOT NULL CHECK(environment IN ('test','live')),
  order_id TEXT NOT NULL REFERENCES wholesale_orders(id),
  order_version INTEGER NOT NULL,
  route TEXT NOT NULL CHECK(route IN ('warehouse','transfer','return')),
  location TEXT NOT NULL,
  items_json TEXT NOT NULL CHECK(json_valid(items_json)),
  parcel_json TEXT NOT NULL CHECK(json_valid(parcel_json)),
  courier TEXT NOT NULL,
  service TEXT NOT NULL,
  estimate_idr INTEGER NOT NULL CHECK(estimate_idr>=0),
  pickup TEXT NOT NULL,
  actor_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX biteship_by_order ON biteship_bookings(order_id,route);
--> statement-breakpoint
CREATE TABLE biteship_events (
  reference TEXT NOT NULL REFERENCES biteship_bookings(reference),
  revision INTEGER NOT NULL CHECK(revision>0),
  provider_id TEXT,
  waybill TEXT,
  tracking_id TEXT,
  status TEXT NOT NULL,
  price_idr INTEGER CHECK(price_idr IS NULL OR price_idr>=0),
  source TEXT NOT NULL CHECK(source IN ('booking','webhook','manual','timer','recover')),
  actor_id TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  PRIMARY KEY(reference,revision)
);
--> statement-breakpoint
CREATE INDEX biteship_by_provider ON biteship_events(provider_id);
--> statement-breakpoint
CREATE TABLE biteship_deliveries (
  delivery_id TEXT NOT NULL,
  reference TEXT NOT NULL REFERENCES biteship_bookings(reference),
  created_at TEXT NOT NULL,
  PRIMARY KEY(delivery_id,reference)
);
--> statement-breakpoint
CREATE VIEW biteship_latest AS
 SELECT b.*,e.provider_id,e.waybill,e.tracking_id,e.price_idr,e.created_at checked_at,
   COALESCE(e.revision,0) revision,COALESCE(e.status,'submitting') status
 FROM biteship_bookings b LEFT JOIN biteship_events e ON e.reference=b.reference
   AND e.revision=(SELECT MAX(v.revision) FROM biteship_events v WHERE v.reference=b.reference);
--> statement-breakpoint
-- Require all booked quantities before unlocking that route for the next parcel.
CREATE VIEW biteship_progress AS
 SELECT b.*,CASE WHEN b.waybill IS NULL THEN 0
  WHEN b.route='return' THEN NOT EXISTS (
   SELECT 1 FROM json_each(b.items_json) i WHERE json_extract(i.value,'$.qty')<>
    COALESCE((SELECT SUM(r.qty) FROM wholesale_returns r
      WHERE r.order_id=b.order_id AND r.proof_ref=b.waybill AND r.order_item_id=json_extract(i.value,'$.id')),0))
  ELSE EXISTS(SELECT 1 FROM wholesale_shipments s WHERE s.order_id=b.order_id AND s.tracking_no=b.waybill
   AND (s.warehouse='仓外直转')=(b.route='transfer')
   AND (SELECT COUNT(*) FROM wholesale_shipment_items si WHERE si.shipment_id=s.id)=json_array_length(b.items_json)
   AND NOT EXISTS (SELECT 1 FROM json_each(b.items_json) i WHERE NOT EXISTS (
    SELECT 1 FROM wholesale_shipment_items si WHERE si.shipment_id=s.id
     AND si.order_item_id=json_extract(i.value,'$.id') AND si.qty=json_extract(i.value,'$.qty'))))
 END AS registered FROM biteship_latest b;
--> statement-breakpoint
CREATE TRIGGER guard_biteship_booking BEFORE INSERT ON biteship_bookings
 WHEN EXISTS (SELECT 1 FROM biteship_progress b WHERE b.order_id=NEW.order_id AND b.route=NEW.route
   AND b.environment=NEW.environment AND b.registered=0 AND b.status NOT IN ('cancelled','rejected','denied'))
 BEGIN SELECT RAISE(ABORT,'guard_biteship_duplicate'); END;
--> statement-breakpoint
CREATE TRIGGER guard_biteship_revision BEFORE INSERT ON biteship_events
 WHEN NEW.revision<>1+COALESCE((SELECT MAX(revision) FROM biteship_events WHERE reference=NEW.reference),0)
 OR EXISTS (SELECT 1 FROM biteship_events e WHERE e.reference=NEW.reference AND e.provider_id IS NOT NULL AND e.provider_id IS NOT NEW.provider_id)
 OR EXISTS (SELECT 1 FROM biteship_events e WHERE e.provider_id=NEW.provider_id AND e.reference<>NEW.reference)
 BEGIN SELECT RAISE(ABORT,'guard_biteship_revision'); END;
--> statement-breakpoint
CREATE TRIGGER immutable_biteship_bookings_delete BEFORE DELETE ON biteship_bookings
 BEGIN SELECT RAISE(ABORT,'immutable biteship'); END;
--> statement-breakpoint
CREATE TRIGGER immutable_biteship_bookings_update BEFORE UPDATE ON biteship_bookings
 BEGIN SELECT RAISE(ABORT,'immutable biteship'); END;
--> statement-breakpoint
CREATE TRIGGER guard_biteship_bookings_maintenance BEFORE INSERT ON biteship_bookings
 WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
 BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
--> statement-breakpoint
CREATE TRIGGER immutable_biteship_events_delete BEFORE DELETE ON biteship_events
 BEGIN SELECT RAISE(ABORT,'immutable biteship'); END;
--> statement-breakpoint
CREATE TRIGGER immutable_biteship_events_update BEFORE UPDATE ON biteship_events
 BEGIN SELECT RAISE(ABORT,'immutable biteship'); END;
--> statement-breakpoint
CREATE TRIGGER guard_biteship_events_maintenance BEFORE INSERT ON biteship_events
 WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
 BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
--> statement-breakpoint
CREATE TRIGGER immutable_biteship_deliveries_delete BEFORE DELETE ON biteship_deliveries
 BEGIN SELECT RAISE(ABORT,'immutable biteship'); END;
--> statement-breakpoint
CREATE TRIGGER immutable_biteship_deliveries_update BEFORE UPDATE ON biteship_deliveries
 BEGIN SELECT RAISE(ABORT,'immutable biteship'); END;
--> statement-breakpoint
CREATE TRIGGER guard_biteship_deliveries_maintenance BEFORE INSERT ON biteship_deliveries
 WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
 BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
