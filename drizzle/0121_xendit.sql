-- Only references and verification facts. Neither API credentials nor customer payment URLs belong here.
CREATE TABLE xendit_links(
  id TEXT PRIMARY KEY NOT NULL,
  order_id TEXT NOT NULL REFERENCES wholesale_orders(id),
  customer_id TEXT NOT NULL REFERENCES wholesale_customers(id),
  order_version INTEGER NOT NULL,
  amount INTEGER NOT NULL CHECK(amount>0 AND amount=CAST(amount AS INTEGER)),
  business_id TEXT NOT NULL,
  environment TEXT NOT NULL CHECK(environment IN ('test','live')),
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN('creating','active','expired','canceled','unissued','verified','matched','refunded')),
  session_id TEXT UNIQUE,
  payment_id TEXT UNIQUE,
  paid_at TEXT,
  entry_id TEXT UNIQUE REFERENCES wholesale_finance_entries(id),
  revision INTEGER NOT NULL DEFAULT 1,
  changed_at TEXT NOT NULL,
  changed_by TEXT REFERENCES users(id),
  reason TEXT NOT NULL,
  CHECK ((status IN('verified','matched','refunded'))=(payment_id IS NOT NULL AND paid_at IS NOT NULL)),
  CHECK ((status='matched')=(entry_id IS NOT NULL)),
  CHECK (session_id IS NOT NULL OR status IN('creating','unissued'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX xendit_one_session ON xendit_links(order_id,environment) WHERE status IN('creating','active');
--> statement-breakpoint
CREATE INDEX xendit_by_order ON xendit_links(order_id,created_at DESC);
--> statement-breakpoint
CREATE INDEX xendit_watch ON xendit_links(status,expires_at);
--> statement-breakpoint
-- Acknowledge durable receipt before querying Xendit, without storing webhook payloads.
CREATE TABLE xendit_inbox(
 link_id TEXT NOT NULL REFERENCES xendit_links(id),
 event TEXT NOT NULL CHECK(event IN ('payment_session.completed','payment_session.expired')),
 session_id TEXT NOT NULL,
 received_at TEXT NOT NULL,
 next_attempt TEXT NOT NULL,
 attempts INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(link_id,event)
);
--> statement-breakpoint
CREATE INDEX xendit_retry ON xendit_inbox(next_attempt);
--> statement-breakpoint
CREATE TABLE xendit_events(
 link_id TEXT NOT NULL REFERENCES xendit_links(id),
 revision INTEGER NOT NULL,
 status TEXT NOT NULL,
 session_id TEXT,
 payment_id TEXT,
 entry_id TEXT,
 created_at TEXT NOT NULL,
 actor_id TEXT REFERENCES users(id),
 reason TEXT NOT NULL,
 PRIMARY KEY(link_id,revision)
);
--> statement-breakpoint
CREATE TRIGGER guard_xendit_insert BEFORE INSERT ON xendit_links
WHEN NEW.status<>'creating' OR NEW.revision<>1 OR NEW.session_id IS NOT NULL
 OR EXISTS(SELECT 1 FROM xendit_links WHERE order_id=NEW.order_id AND environment=NEW.environment AND status='verified' AND environment='live')
 OR EXISTS(SELECT 1 FROM xendit_links x JOIN xendit_inbox i ON i.link_id=x.id
   WHERE x.order_id=NEW.order_id AND x.environment=NEW.environment AND i.event='payment_session.completed' AND x.payment_id IS NULL)
 OR EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_xendit_insert'); END;
--> statement-breakpoint
CREATE TRIGGER guard_xendit_update BEFORE UPDATE ON xendit_links
WHEN NEW.revision<>OLD.revision+1 OR NEW.id<>OLD.id OR NEW.order_id<>OLD.order_id OR NEW.customer_id<>OLD.customer_id
 OR NEW.amount<>OLD.amount OR NEW.order_version<>OLD.order_version OR NEW.created_by<>OLD.created_by
 OR NEW.business_id<>OLD.business_id OR NEW.environment<>OLD.environment OR NEW.expires_at<>OLD.expires_at OR NEW.created_at<>OLD.created_at
 OR (OLD.session_id IS NOT NULL AND NEW.session_id IS NOT OLD.session_id)
 OR (OLD.payment_id IS NOT NULL AND (NEW.payment_id IS NOT OLD.payment_id OR NEW.paid_at IS NOT OLD.paid_at))
 OR NOT (
   (OLD.status='creating' AND NEW.status IN('active','expired','canceled','unissued','verified'))
   OR (OLD.status='active' AND NEW.status IN('expired','canceled','verified'))
   OR (OLD.status IN ('expired','canceled','unissued') AND NEW.status='verified')
   OR (OLD.status='matched' AND NEW.status='verified' AND EXISTS(SELECT 1 FROM wholesale_finance_entries WHERE reverses_id=OLD.entry_id))
   OR (OLD.status='verified' AND NEW.status IN ('matched','refunded') AND NEW.changed_by IS NOT NULL AND NEW.changed_by<>OLD.created_by AND NEW.environment='live')
 )
 OR EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'guard_xendit_update'); END;
--> statement-breakpoint
CREATE TRIGGER xendit_created AFTER INSERT ON xendit_links
BEGIN INSERT INTO xendit_events VALUES(NEW.id,NEW.revision,NEW.status,NEW.session_id,NEW.payment_id,NEW.entry_id,NEW.changed_at,NEW.changed_by,NEW.reason); END;
--> statement-breakpoint
CREATE TRIGGER xendit_changed AFTER UPDATE ON xendit_links
BEGIN INSERT INTO xendit_events VALUES(NEW.id,NEW.revision,NEW.status,NEW.session_id,NEW.payment_id,NEW.entry_id,NEW.changed_at,NEW.changed_by,NEW.reason); END;
--> statement-breakpoint
CREATE TRIGGER immutable_xendit_links BEFORE DELETE ON xendit_links BEGIN SELECT RAISE(ABORT,'immutable xendit link'); END;
--> statement-breakpoint
CREATE TRIGGER immutable_xendit_events_delete BEFORE DELETE ON xendit_events BEGIN SELECT RAISE(ABORT,'immutable xendit event'); END;
--> statement-breakpoint
CREATE TRIGGER immutable_xendit_events_update BEFORE UPDATE ON xendit_events BEGIN SELECT RAISE(ABORT,'immutable xendit event'); END;
--> statement-breakpoint
-- Test sessions can never affect stock reservations or financial records.
CREATE VIEW xendit_order_holds AS SELECT order_id FROM xendit_links
 WHERE environment='live' AND (status IN('creating','active','verified') OR (payment_id IS NULL AND EXISTS(
   SELECT 1 FROM xendit_inbox i WHERE i.link_id=xendit_links.id AND i.event='payment_session.completed')));
--> statement-breakpoint
CREATE TRIGGER guard_xendit_close BEFORE UPDATE OF status ON wholesale_orders
WHEN NEW.status IN ('cancelled','rejected','closed') AND NEW.status<>OLD.status
 AND EXISTS (SELECT 1 FROM xendit_order_holds WHERE order_id=OLD.id)
BEGIN SELECT RAISE(ABORT,'guard_xendit_close'); END;
--> statement-breakpoint
-- Reversal of a matched allocation reopens the review. The provider payment still exists.
CREATE TRIGGER xendit_reversal AFTER INSERT ON wholesale_finance_entries WHEN NEW.reverses_id IS NOT NULL
BEGIN
 UPDATE xendit_links SET status='verified',entry_id=NULL,changed_at=NEW.created_at,changed_by=NEW.actor_id,
 revision=revision+1,reason='原收款已冲正，请复核线上付款'
 WHERE entry_id=NEW.reverses_id AND status='matched';
END;
