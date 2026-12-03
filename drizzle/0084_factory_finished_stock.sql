-- Factory physical stock is separate from overseas sellable stock.
ALTER TABLE series_production_order_items ADD stock_qty INTEGER NOT NULL DEFAULT 0 CHECK(stock_qty>=0);
ALTER TABLE series_production_order_items ADD company_stock_qty INTEGER NOT NULL DEFAULT 0 CHECK(company_stock_qty>=0 AND company_stock_qty<=stock_qty);
CREATE TABLE factory_stock_epoch(id INTEGER PRIMARY KEY CHECK(id=1),version INTEGER NOT NULL);
INSERT INTO factory_stock_epoch VALUES(1,1);
CREATE TABLE factory_stock_requests(
 id TEXT PRIMARY KEY, reference TEXT NOT NULL UNIQUE, kind TEXT NOT NULL CHECK(kind IN ('import','allocate','release')),
 data_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
 creator_id TEXT NOT NULL REFERENCES users(id), reviewer_id TEXT REFERENCES users(id), reason TEXT NOT NULL,
 review_reason TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL,reviewed_at TEXT
);
CREATE TABLE factory_stock_lots(
 id TEXT PRIMARY KEY, factory_id TEXT NOT NULL REFERENCES business_partners(id), sku TEXT NOT NULL REFERENCES sku_settings(sku),
 batch_no TEXT NOT NULL, owner TEXT NOT NULL CHECK(owner IN ('vendor','company','unknown')),
 quality TEXT NOT NULL DEFAULT 'pending' CHECK(quality IN ('pending','passed','rejected')),
 qty INTEGER NOT NULL CHECK(qty>=0), reserved_qty INTEGER NOT NULL DEFAULT 0 CHECK(reserved_qty>=0 AND reserved_qty<=qty),
 carton_qty INTEGER, origin_item_id TEXT UNIQUE REFERENCES series_production_order_items(id),
 source_ref TEXT NOT NULL, evidence TEXT NOT NULL, qc_evidence TEXT NOT NULL DEFAULT '',
 ownership_evidence TEXT NOT NULL DEFAULT '', cost_evidence TEXT NOT NULL DEFAULT '',
 counted_at TEXT NOT NULL, unit_cost_minor INTEGER CHECK(unit_cost_minor>=0), currency TEXT,
 created_at TEXT NOT NULL,updated_at TEXT NOT NULL,UNIQUE(factory_id,sku,batch_no)
);
CREATE TABLE factory_stock_allocations(
 id TEXT PRIMARY KEY,lot_id TEXT NOT NULL REFERENCES factory_stock_lots(id),item_id TEXT NOT NULL REFERENCES series_production_order_items(id),
 kind TEXT NOT NULL CHECK(kind IN ('stock','production')),qty INTEGER NOT NULL CHECK(qty>0),
 shipped_qty INTEGER NOT NULL DEFAULT 0 CHECK(shipped_qty>=0 AND shipped_qty<=qty),status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','released')),
 request_id TEXT REFERENCES factory_stock_requests(id),created_at TEXT NOT NULL
);
CREATE INDEX factory_stock_allocation_item ON factory_stock_allocations(item_id,status);
CREATE TABLE factory_stock_movements(
 id TEXT PRIMARY KEY,lot_id TEXT NOT NULL REFERENCES factory_stock_lots(id),qty INTEGER NOT NULL,
 kind TEXT NOT NULL,reference TEXT NOT NULL,actor_id TEXT NOT NULL REFERENCES users(id),created_at TEXT NOT NULL
);
CREATE TABLE factory_stock_dispatches(
 notice_id TEXT NOT NULL REFERENCES factory_dispatch_notices(id),allocation_id TEXT NOT NULL REFERENCES factory_stock_allocations(id),
 qty INTEGER NOT NULL CHECK(qty>0),created_at TEXT NOT NULL,PRIMARY KEY(notice_id,allocation_id)
);
CREATE TRIGGER immutable_factory_stock_request BEFORE UPDATE ON factory_stock_requests
WHEN OLD.status<>'pending' OR NEW.data_json<>OLD.data_json OR NEW.kind<>OLD.kind OR NEW.reference<>OLD.reference OR NEW.creator_id<>OLD.creator_id
 OR NEW.reviewer_id=OLD.creator_id
BEGIN SELECT RAISE(ABORT,'immutable_factory_stock_request'); END;
CREATE TRIGGER immutable_factory_stock_request_delete BEFORE DELETE ON factory_stock_requests BEGIN SELECT RAISE(ABORT,'immutable_factory_stock_request'); END;
CREATE TRIGGER immutable_factory_stock_movement_update BEFORE UPDATE ON factory_stock_movements BEGIN SELECT RAISE(ABORT,'immutable_factory_stock_movement'); END;
CREATE TRIGGER immutable_factory_stock_movement_delete BEFORE DELETE ON factory_stock_movements BEGIN SELECT RAISE(ABORT,'immutable_factory_stock_movement'); END;
CREATE TRIGGER guard_factory_stock_target BEFORE UPDATE ON series_production_order_items
WHEN NEW.stock_qty>NEW.planned_qty OR NEW.company_stock_qty>NEW.stock_qty
BEGIN SELECT RAISE(ABORT,'guard_factory_stock_target'); END;

DROP TRIGGER guard_dispatch_capacity;
CREATE TRIGGER guard_dispatch_capacity BEFORE INSERT ON factory_dispatch_notices
WHEN EXISTS (SELECT 1 FROM json_each(NEW.items_json) j
 WHERE CAST(json_extract(j.value,'$.qty') AS integer)<=0 OR
 CAST(json_extract(j.value,'$.qty') AS integer)
 + COALESCE((SELECT SUM(json_extract(k.value,'$.qty')) FROM factory_dispatch_notices n,json_each(n.items_json) k WHERE n.status IN ('issued','packing_submitted','confirmed') AND json_extract(k.value,'$.itemId')=json_extract(j.value,'$.itemId')),0)
 + COALESCE((SELECT SUM(shipped_qty) FROM transport_batch_items WHERE production_order_item_id=json_extract(j.value,'$.itemId')),0)
 + COALESCE((SELECT SUM(shipped_qty) FROM shipment_batch_items WHERE production_order_item_id=json_extract(j.value,'$.itemId')),0)
 > COALESCE((SELECT MIN(CASE WHEN o.qc_status='passed' THEN i.produced_qty ELSE 0 END+i.stock_qty,i.planned_qty) FROM series_production_order_items i JOIN series_production_orders o ON o.id=i.production_order_id WHERE i.id=json_extract(j.value,'$.itemId') AND o.id=NEW.production_order_id),0))
BEGIN SELECT RAISE(ABORT,'guard_dispatch_capacity'); END;

DROP TRIGGER guard_transport_dispatch_reservation;
CREATE TRIGGER guard_transport_dispatch_reservation BEFORE INSERT ON transport_batch_items
WHEN NEW.shipped_qty
 + COALESCE((SELECT SUM(shipped_qty) FROM transport_batch_items WHERE production_order_item_id=NEW.production_order_item_id),0)
 + COALESCE((SELECT SUM(shipped_qty) FROM shipment_batch_items WHERE production_order_item_id=NEW.production_order_item_id),0)
 + COALESCE((SELECT SUM(json_extract(j.value,'$.qty')) FROM factory_dispatch_notices n,json_each(n.items_json) j WHERE n.status IN ('issued','packing_submitted','confirmed') AND json_extract(j.value,'$.itemId')=NEW.production_order_item_id),0)
 > COALESCE((SELECT MIN(planned_qty,produced_qty+stock_qty) FROM series_production_order_items WHERE id=NEW.production_order_item_id),0)
BEGIN SELECT RAISE(ABORT,'guard_dispatch_reserved_for_notice'); END;

DROP TRIGGER guard_shipment_dispatch_reservation;
CREATE TRIGGER guard_shipment_dispatch_reservation BEFORE INSERT ON shipment_batch_items
WHEN NEW.shipped_qty
 + COALESCE((SELECT SUM(shipped_qty) FROM transport_batch_items WHERE production_order_item_id=NEW.production_order_item_id),0)
 + COALESCE((SELECT SUM(shipped_qty) FROM shipment_batch_items WHERE production_order_item_id=NEW.production_order_item_id),0)
 + COALESCE((SELECT SUM(json_extract(j.value,'$.qty')) FROM factory_dispatch_notices n,json_each(n.items_json) j WHERE n.status IN ('issued','packing_submitted','confirmed') AND json_extract(j.value,'$.itemId')=NEW.production_order_item_id),0)
 > COALESCE((SELECT MIN(planned_qty,produced_qty+stock_qty) FROM series_production_order_items WHERE id=NEW.production_order_item_id),0)
BEGIN SELECT RAISE(ABORT,'guard_dispatch_reserved_for_notice'); END;
-- Financial writes and stock sourcing amendments invalidate each other's snapshots.
CREATE TRIGGER factory_stock_finance_clock AFTER UPDATE ON factory_stock_epoch
BEGIN UPDATE finance_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER guard_stock_credit_billed BEFORE UPDATE OF company_stock_qty ON series_production_order_items
WHEN NEW.company_stock_qty<>OLD.company_stock_qty AND EXISTS(
 SELECT 1 FROM finance_documents d JOIN series_purchase_order_items p ON p.purchase_order_id=json_extract(d.data_json,'$.purchaseOrderId')
 WHERE p.id=NEW.purchase_order_item_id AND d.kind='supplier_bill')
BEGIN SELECT RAISE(ABORT,'guard_stock_credit_billed'); END;
CREATE TRIGGER guard_finance_stock_credit BEFORE INSERT ON finance_documents
WHEN NEW.kind='supplier_bill' AND NEW.status='active' AND EXISTS(
 SELECT 1 FROM json_each(NEW.data_json,'$.lines') j
 JOIN series_purchase_order_items p ON p.purchase_order_id=json_extract(NEW.data_json,'$.purchaseOrderId') AND p.sku=json_extract(j.value,'$.sku')
 JOIN series_production_order_items i ON i.purchase_order_item_id=p.id
 WHERE i.company_stock_qty>0 AND json_extract(j.value,'$.qty')+COALESCE((SELECT SUM(json_extract(x.value,'$.qty')) FROM finance_documents d,json_each(d.data_json,'$.lines') x WHERE d.kind='supplier_bill' AND d.status='active' AND d.business_key<>NEW.business_key AND d.revision=(SELECT MAX(v.revision) FROM finance_documents v WHERE v.kind=d.kind AND v.business_key=d.business_key) AND json_extract(d.data_json,'$.purchaseOrderId')=p.purchase_order_id AND json_extract(x.value,'$.sku')=p.sku),0)>p.ordered_qty-i.company_stock_qty)
BEGIN SELECT RAISE(ABORT,'guard_finance_stock_credit_exceeds'); END;

DROP TRIGGER `guard_transport_ship_qty`;
CREATE TRIGGER `guard_transport_ship_qty` BEFORE INSERT ON `transport_batch_items`
WHEN NEW.shipped_qty <= 0 OR NEW.shipped_qty + COALESCE((SELECT SUM(shipped_qty) FROM transport_batch_items WHERE production_order_item_id=NEW.production_order_item_id),0) + COALESCE((SELECT SUM(shipped_qty) FROM shipment_batch_items WHERE production_order_item_id=NEW.production_order_item_id),0) > COALESCE((SELECT MIN(planned_qty,produced_qty+stock_qty) FROM series_production_order_items WHERE id=NEW.production_order_item_id),0)
BEGIN SELECT RAISE(ABORT, 'shipment exceeds produced quantity'); END;

DROP TRIGGER guard_legacy_ship_qty;
CREATE TRIGGER guard_legacy_ship_qty BEFORE INSERT ON shipment_batch_items
WHEN NEW.shipped_qty<=0 OR NEW.shipped_qty+COALESCE((SELECT SUM(shipped_qty) FROM shipment_batch_items WHERE production_order_item_id=NEW.production_order_item_id),0)+COALESCE((SELECT SUM(shipped_qty) FROM transport_batch_items WHERE production_order_item_id=NEW.production_order_item_id),0)>COALESCE((SELECT MIN(produced_qty+stock_qty,planned_qty) FROM series_production_order_items WHERE id=NEW.production_order_item_id),0)
BEGIN SELECT RAISE(ABORT,'guard_legacy_shipment exceeds produced quantity'); END;
