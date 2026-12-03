CREATE TABLE channel_stock_transfers (
 id TEXT PRIMARY KEY NOT NULL,
 transfer_no TEXT NOT NULL UNIQUE,
 site TEXT NOT NULL CHECK(site IN ('印尼','马来西亚','泰国','越南','菲律宾')),
 from_channel TEXT NOT NULL CHECK(from_channel IN ('TikTok','Shopee')),
 to_channel TEXT NOT NULL CHECK(to_channel IN ('TikTok','Shopee') AND to_channel<>from_channel),
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','completed','rejected','cancelled')),
 sample_order_id TEXT REFERENCES marketing_sample_orders(id),
 reason TEXT NOT NULL,
 applicant_id TEXT NOT NULL REFERENCES users(id),
 applicant_name TEXT NOT NULL,
 reviewer_id TEXT REFERENCES users(id),
 reviewer_name TEXT,
 review_note TEXT,
 location_ref TEXT,
 completed_at TEXT,
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX channel_stock_transfer_scope ON channel_stock_transfers(site,status,created_at);
CREATE TABLE channel_stock_transfer_lines (
 transfer_id TEXT NOT NULL REFERENCES channel_stock_transfers(id),
 sku TEXT NOT NULL,
 name TEXT NOT NULL,
 qty INTEGER NOT NULL CHECK(qty>0 AND typeof(qty)='integer'),
 from_before INTEGER,
 from_after INTEGER,
 to_before INTEGER,
 to_after INTEGER,
 PRIMARY KEY(transfer_id,sku)
);
CREATE TRIGGER channel_transfer_lines_final BEFORE UPDATE ON channel_stock_transfer_lines
 WHEN (SELECT status FROM channel_stock_transfers WHERE id=OLD.transfer_id)<>'pending'
 BEGIN SELECT RAISE(ABORT,'immutable channel transfer'); END;
CREATE TRIGGER channel_transfer_final BEFORE UPDATE ON channel_stock_transfers
 WHEN OLD.status<>'pending'
 BEGIN SELECT RAISE(ABORT,'immutable channel transfer'); END;
CREATE TRIGGER channel_transfer_no_delete BEFORE DELETE ON channel_stock_transfers
 BEGIN SELECT RAISE(ABORT,'immutable channel transfer'); END;
CREATE TRIGGER channel_transfer_line_no_delete BEFORE DELETE ON channel_stock_transfer_lines
 BEGIN SELECT RAISE(ABORT,'immutable channel transfer'); END;
