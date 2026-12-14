-- Goods accepted outside a warehouse are kept separate from both stock and channel quotas.
CREATE TABLE wholesale_offsite_returns (
 return_id TEXT PRIMARY KEY REFERENCES wholesale_returns(id),
 location TEXT NOT NULL CHECK(length(trim(location))>0),
 custodian TEXT NOT NULL CHECK(length(trim(custodian))>0),
 actor_id TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL
);
CREATE TABLE wholesale_transfer_reservations (
 item_id TEXT PRIMARY KEY REFERENCES wholesale_order_items(id),
 return_id TEXT NOT NULL REFERENCES wholesale_offsite_returns(return_id),
 qty INTEGER NOT NULL CHECK(qty>0),actor_id TEXT NOT NULL REFERENCES users(id),created_at TEXT NOT NULL,
 UNIQUE(item_id,return_id)
);
CREATE INDEX wholesale_transfer_source ON wholesale_transfer_reservations(return_id);
CREATE TABLE wholesale_transfer_shipments (
 shipment_id TEXT NOT NULL REFERENCES wholesale_shipments(id),item_id TEXT NOT NULL,return_id TEXT NOT NULL,
 qty INTEGER NOT NULL CHECK(qty>0),allocations_json TEXT NOT NULL CHECK(json_valid(allocations_json)),
 PRIMARY KEY(shipment_id,item_id),FOREIGN KEY(item_id,return_id) REFERENCES wholesale_transfer_reservations(item_id,return_id)
);
CREATE INDEX wholesale_transfer_item ON wholesale_transfer_shipments(item_id);
CREATE TABLE wholesale_offsite_receipts (
 id TEXT PRIMARY KEY,return_id TEXT NOT NULL REFERENCES wholesale_offsite_returns(return_id),
 qty INTEGER NOT NULL CHECK(qty>0),allocations_json TEXT NOT NULL CHECK(json_valid(allocations_json)),
 warehouse TEXT NOT NULL,proof_ref TEXT NOT NULL,business_date TEXT NOT NULL,
 actor_id TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL,
 UNIQUE(return_id,proof_ref)
);
-- Derive outstanding reservations from live order state so cancellation, return to
-- sales, expiry and closing a partial shipment always release only the unused part.
CREATE VIEW wholesale_transfer_progress AS
 SELECT x.item_id,x.return_id,i.order_id,i.sku,x.qty,coalesce(s.shipped,0) shipped,
 CASE WHEN o.status IN ('approved','packing','partial') THEN x.qty-coalesce(s.shipped,0) ELSE 0 END remaining
 FROM wholesale_transfer_reservations x JOIN wholesale_order_items i ON i.id=x.item_id
 JOIN wholesale_orders o ON o.id=i.order_id
 LEFT JOIN (SELECT item_id,sum(qty) shipped FROM wholesale_transfer_shipments GROUP BY item_id) s ON s.item_id=x.item_id;
CREATE VIEW wholesale_offsite_balance AS
 SELECT a.return_id,a.custodian,a.location,r.order_id,r.business_date,r.qty,r.allocations_json,i.sku,o.order_no,o.customer_id,
 coalesce(t.reserved,0) reserved,coalesce(t.shipped,0) shipped,coalesce(w.received,0) received,
 r.qty-coalesce(t.reserved,0)-coalesce(t.shipped,0)-coalesce(w.received,0) available
 FROM wholesale_offsite_returns a JOIN wholesale_returns r ON r.id=a.return_id
 JOIN wholesale_orders o ON o.id=r.order_id JOIN wholesale_order_items i ON i.id=r.order_item_id
 LEFT JOIN (SELECT return_id,sum(remaining) reserved,sum(shipped) shipped FROM wholesale_transfer_progress GROUP BY return_id) t ON t.return_id=a.return_id
 LEFT JOIN (SELECT return_id,sum(qty) received FROM wholesale_offsite_receipts GROUP BY return_id) w ON w.return_id=a.return_id;
CREATE TRIGGER wholesale_offsite_approved BEFORE INSERT ON wholesale_transfer_reservations
 WHEN NOT EXISTS(SELECT 1 FROM wholesale_offsite_balance a JOIN wholesale_order_items i ON i.id=NEW.item_id
 JOIN wholesale_orders o ON o.id=i.order_id WHERE a.return_id=NEW.return_id AND a.available>=NEW.qty
 AND a.sku=i.sku AND o.customer_id<>a.customer_id AND o.site='印尼' AND o.status='pending' AND i.qty>=NEW.qty)
 BEGIN SELECT RAISE(ABORT,'guard_offsite_unavailable'); END;
CREATE TRIGGER wholesale_transfer_dispatch BEFORE INSERT ON wholesale_transfer_shipments
 WHEN NOT EXISTS(SELECT 1 FROM wholesale_transfer_progress x JOIN wholesale_shipments s ON s.order_id=x.order_id
 JOIN wholesale_shipment_items i ON i.shipment_id=s.id AND i.order_item_id=x.item_id
 JOIN wholesale_offsite_balance a ON a.return_id=x.return_id WHERE s.id=NEW.shipment_id AND x.item_id=NEW.item_id
 AND x.return_id=NEW.return_id AND x.remaining>=NEW.qty AND i.qty=NEW.qty AND i.allocations_json=NEW.allocations_json
 AND s.business_date>=a.business_date AND s.erp_bill_number='' AND s.erp_warehouse='')
 BEGIN SELECT RAISE(ABORT,'guard_offsite_shipment'); END;
CREATE TRIGGER wholesale_offsite_received BEFORE INSERT ON wholesale_offsite_receipts
 WHEN NOT EXISTS(SELECT 1 FROM wholesale_offsite_balance WHERE return_id=NEW.return_id AND available>=NEW.qty AND business_date<=NEW.business_date)
 BEGIN SELECT RAISE(ABORT,'guard_offsite_unavailable'); END;
CREATE TRIGGER wholesale_offsite_receipt_period BEFORE INSERT ON wholesale_offsite_receipts
 WHEN substr(NEW.business_date,1,7)<=coalesce((SELECT max(month) FROM wholesale_finance_periods WHERE status='closed'),'')
 OR EXISTS(SELECT 1 FROM finance_period_events p WHERE p.status='closed' AND p.revision=(SELECT max(x.revision) FROM finance_period_events x WHERE x.month=p.month) AND substr(NEW.business_date,1,7)<=p.month)
 BEGIN SELECT RAISE(ABORT,'closed finance period'); END;
CREATE TRIGGER maintenance_wholesale_offsite_returns_insert BEFORE INSERT ON wholesale_offsite_returns
 WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
 BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_wholesale_offsite_returns_insert AFTER INSERT ON wholesale_offsite_returns BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER immutable_wholesale_offsite_returns_update BEFORE UPDATE ON wholesale_offsite_returns BEGIN SELECT RAISE(ABORT,'immutable offsite record'); END;
CREATE TRIGGER immutable_wholesale_offsite_returns_delete BEFORE DELETE ON wholesale_offsite_returns BEGIN SELECT RAISE(ABORT,'immutable offsite record'); END;
CREATE TRIGGER maintenance_wholesale_transfer_reservations_insert BEFORE INSERT ON wholesale_transfer_reservations
 WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
 BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_wholesale_transfer_reservations_insert AFTER INSERT ON wholesale_transfer_reservations BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER immutable_wholesale_transfer_reservations_update BEFORE UPDATE ON wholesale_transfer_reservations BEGIN SELECT RAISE(ABORT,'immutable offsite record'); END;
CREATE TRIGGER immutable_wholesale_transfer_reservations_delete BEFORE DELETE ON wholesale_transfer_reservations BEGIN SELECT RAISE(ABORT,'immutable offsite record'); END;
CREATE TRIGGER maintenance_wholesale_transfer_shipments_insert BEFORE INSERT ON wholesale_transfer_shipments
 WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
 BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_wholesale_transfer_shipments_insert AFTER INSERT ON wholesale_transfer_shipments BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER immutable_wholesale_transfer_shipments_update BEFORE UPDATE ON wholesale_transfer_shipments BEGIN SELECT RAISE(ABORT,'immutable offsite record'); END;
CREATE TRIGGER immutable_wholesale_transfer_shipments_delete BEFORE DELETE ON wholesale_transfer_shipments BEGIN SELECT RAISE(ABORT,'immutable offsite record'); END;
CREATE TRIGGER maintenance_wholesale_offsite_receipts_insert BEFORE INSERT ON wholesale_offsite_receipts
 WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
 BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER closure_clock_wholesale_offsite_receipts_insert AFTER INSERT ON wholesale_offsite_receipts BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER immutable_wholesale_offsite_receipts_update BEFORE UPDATE ON wholesale_offsite_receipts BEGIN SELECT RAISE(ABORT,'immutable offsite record'); END;
CREATE TRIGGER immutable_wholesale_offsite_receipts_delete BEFORE DELETE ON wholesale_offsite_receipts BEGIN SELECT RAISE(ABORT,'immutable offsite record'); END;

-- One immutable custody delta per real event. No buyer/contact fields in finance history.
CREATE TRIGGER fin_hist_offsite_open AFTER INSERT ON wholesale_offsite_returns BEGIN
 INSERT INTO finance_stock_history(source,entity,payload)
 SELECT 'wholesale_offsite',json_array('return',NEW.return_id),json_object('sku',i.sku,'qty',r.qty)
 FROM wholesale_returns r JOIN wholesale_order_items i ON i.id=r.order_item_id WHERE r.id=NEW.return_id;
END;
CREATE TRIGGER fin_hist_offsite_transferred AFTER INSERT ON wholesale_transfer_shipments BEGIN
 INSERT INTO finance_stock_history(source,entity,payload)
 SELECT 'wholesale_offsite',json_array('transfer',NEW.shipment_id,NEW.item_id),json_object('sku',sku,'qty',-NEW.qty)
 FROM wholesale_order_items WHERE id=NEW.item_id;
END;
CREATE TRIGGER fin_hist_offsite_received AFTER INSERT ON wholesale_offsite_receipts BEGIN
 INSERT INTO finance_stock_history(source,entity,payload)
 SELECT 'wholesale_offsite',json_array('receipt',NEW.id),json_object('sku',i.sku,'qty',-NEW.qty)
 FROM wholesale_returns r JOIN wholesale_order_items i ON i.id=r.order_item_id WHERE r.id=NEW.return_id;
END;
