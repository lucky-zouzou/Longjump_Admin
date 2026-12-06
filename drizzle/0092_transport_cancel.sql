-- Unshipped entry corrections retain a complete immutable original document.
CREATE TABLE transport_leg_cancellations (
 id TEXT PRIMARY KEY, leg_id TEXT NOT NULL UNIQUE REFERENCES transport_legs(id),
 reason TEXT NOT NULL, request_json TEXT NOT NULL, original_json TEXT NOT NULL,
 actor_id TEXT NOT NULL REFERENCES users(id), actor_name TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TRIGGER transport_cancel_immutable_update BEFORE UPDATE ON transport_leg_cancellations BEGIN SELECT RAISE(ABORT,'immutable transport cancellation'); END;
CREATE TRIGGER transport_cancel_immutable_delete BEFORE DELETE ON transport_leg_cancellations BEGIN SELECT RAISE(ABORT,'immutable transport cancellation'); END;
CREATE TRIGGER maintenance_transport_cancel_insert BEFORE INSERT ON transport_leg_cancellations WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
-- A sibling historical closure must retain its commitment. Only the exact
-- quantity of a newly cancelled, still-booking leg may be released atomically.
DROP TRIGGER guard_transport_void_commitment_update;
CREATE TRIGGER guard_transport_void_commitment_update BEFORE UPDATE ON transport_batch_items
WHEN EXISTS(SELECT 1 FROM transport_leg_items i JOIN transport_legs l ON l.id=i.leg_id WHERE i.batch_item_id=OLD.id AND l.stage='voided')
 AND (NEW.shipped_qty IS NOT OLD.shipped_qty OR NEW.production_order_item_id IS NOT OLD.production_order_item_id OR NEW.production_order_id IS NOT OLD.production_order_id OR NEW.sku IS NOT OLD.sku OR NEW.batch_id IS NOT OLD.batch_id)
 AND NOT (NEW.production_order_item_id=OLD.production_order_item_id AND NEW.production_order_id=OLD.production_order_id AND NEW.sku=OLD.sku AND NEW.batch_id=OLD.batch_id AND EXISTS(
 SELECT 1 FROM transport_leg_cancellations c JOIN transport_legs l ON l.id=c.leg_id
 JOIN json_each(c.original_json,'$.batchItems') b ON json_extract(b.value,'$.id')=OLD.id
 WHERE l.stage='booking' AND OLD.shipped_qty=json_extract(b.value,'$.shipped_qty')
 AND NEW.shipped_qty=OLD.shipped_qty-(SELECT SUM(json_extract(i.value,'$.qty')) FROM json_each(c.original_json,'$.items') i WHERE json_extract(i.value,'$.batch_item_id')=OLD.id)))
BEGIN SELECT RAISE(ABORT,'guard_transport_void_commitment'); END;
