import type { SqlDb } from './sql.ts';

const appendOnly = (table: string) => `
CREATE TRIGGER ${table}_no_update BEFORE UPDATE ON ${table} BEGIN SELECT RAISE(ABORT, '${table} is append-only'); END;
CREATE TRIGGER ${table}_no_delete BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT, '${table} is append-only'); END;`;

/**
 * Schema. All tables are STRICT (no silent float/text coercion into integer money or stock columns).
 * Stock is never stored as an editable number: stock_movements is append-only and batch_stock is a
 * cache maintained only by a trigger (verified against SUM(qty_delta) by "Verify data").
 */
const MIGRATIONS: { version: number; sql: string }[] = [
  {
    version: 1,
    sql: `
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;

CREATE TABLE settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT;

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','staff')),
  pin_salt TEXT NOT NULL,
  pin_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE operations (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  target_op_id TEXT REFERENCES operations(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  source TEXT NOT NULL CHECK (source IN ('manual','voice','image','barcode')),
  summary TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX operations_undo_once ON operations(target_op_id) WHERE kind = 'undo';
CREATE INDEX operations_user_time ON operations(user_id, created_at);
${appendOnly('operations')}

CREATE TABLE products (
  id INTEGER PRIMARY KEY,
  sku TEXT UNIQUE,
  name TEXT NOT NULL,
  strength TEXT NOT NULL DEFAULT '',
  form TEXT NOT NULL,
  composition TEXT NOT NULL DEFAULT '',
  manufacturer TEXT NOT NULL DEFAULT '',
  hsn TEXT NOT NULL DEFAULT '',
  gst_rate INTEGER NOT NULL CHECK (gst_rate IN (0,3,5,12,18,28,40)),
  base_unit TEXT NOT NULL,
  rack TEXT NOT NULL DEFAULT '',
  barcode TEXT,
  reorder_level INTEGER NOT NULL DEFAULT 0 CHECK (reorder_level >= 0),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX products_identity ON products(lower(name), lower(strength), lower(form));
CREATE UNIQUE INDEX products_barcode ON products(barcode) WHERE barcode IS NOT NULL AND barcode <> '';

CREATE TABLE product_units (
  product_id INTEGER NOT NULL REFERENCES products(id),
  unit TEXT NOT NULL,
  factor INTEGER NOT NULL CHECK (factor >= 1),
  PRIMARY KEY (product_id, unit)
) STRICT, WITHOUT ROWID;

CREATE TABLE batches (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id),
  batch_no TEXT NOT NULL,
  expiry TEXT NOT NULL CHECK (expiry GLOB '20[0-9][0-9]-[01][0-9]'),
  mrp_paise INTEGER NOT NULL CHECK (mrp_paise >= 0),
  purchase_rate_paise INTEGER NOT NULL CHECK (purchase_rate_paise >= 0),
  price_unit TEXT NOT NULL,
  price_unit_factor INTEGER NOT NULL CHECK (price_unit_factor >= 1),
  rack TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE (product_id, batch_no)
) STRICT;
CREATE INDEX batches_product_expiry ON batches(product_id, expiry);

CREATE TABLE batch_stock (
  batch_id INTEGER PRIMARY KEY REFERENCES batches(id),
  qty INTEGER NOT NULL CHECK (qty >= 0)
) STRICT;

CREATE TABLE stock_movements (
  id INTEGER PRIMARY KEY,
  batch_id INTEGER NOT NULL REFERENCES batches(id),
  qty_delta INTEGER NOT NULL CHECK (qty_delta <> 0),
  type TEXT NOT NULL CHECK (type IN ('purchase','sale','quick_sale','adjustment','return','undo')),
  source TEXT NOT NULL CHECK (source IN ('manual','voice','image','barcode')),
  reason TEXT NOT NULL DEFAULT '',
  ref_id TEXT,
  op_id TEXT NOT NULL REFERENCES operations(id) DEFERRABLE INITIALLY DEFERRED,
  user_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX stock_movements_batch ON stock_movements(batch_id, id);
CREATE INDEX stock_movements_op ON stock_movements(op_id);
CREATE INDEX stock_movements_ref ON stock_movements(ref_id);
CREATE INDEX stock_movements_time ON stock_movements(created_at);
${appendOnly('stock_movements')}
-- Note: CHECK constraints are evaluated before UPSERT conflict detection, so the cache row is
-- created at 0 first and then updated; the CHECK (qty >= 0) then guards every change.
CREATE TRIGGER stock_movements_apply AFTER INSERT ON stock_movements BEGIN
  INSERT OR IGNORE INTO batch_stock (batch_id, qty) VALUES (NEW.batch_id, 0);
  UPDATE batch_stock SET qty = qty + NEW.qty_delta WHERE batch_id = NEW.batch_id;
END;

CREATE TABLE customers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX customers_identity ON customers(lower(name), phone);

CREATE TABLE suppliers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  gstin TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX suppliers_name ON suppliers(lower(name));

CREATE TABLE evidence (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('invoice_image','audio','other')),
  mime TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  bytes BLOB NOT NULL,
  meta_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
) STRICT;
${appendOnly('evidence')}

CREATE TABLE bills (
  id INTEGER PRIMARY KEY,
  op_id TEXT NOT NULL UNIQUE REFERENCES operations(id) DEFERRABLE INITIALLY DEFERRED,
  seq INTEGER NOT NULL UNIQUE,
  bill_no TEXT NOT NULL UNIQUE,
  customer_id INTEGER REFERENCES customers(id),
  customer_name TEXT NOT NULL DEFAULT '',
  customer_phone TEXT NOT NULL DEFAULT '',
  doctor_name TEXT NOT NULL DEFAULT '',
  gst_mode TEXT NOT NULL CHECK (gst_mode IN ('gst','non_gst')),
  payment_mode TEXT NOT NULL CHECK (payment_mode IN ('cash','upi','credit')),
  gross_paise INTEGER NOT NULL,
  discount_paise INTEGER NOT NULL,
  taxable_paise INTEGER NOT NULL,
  tax_paise INTEGER NOT NULL,
  round_off_paise INTEGER NOT NULL,
  total_paise INTEGER NOT NULL,
  cost_paise INTEGER NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  biz_date TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX bills_date ON bills(biz_date);
CREATE INDEX bills_customer ON bills(customer_id);
${appendOnly('bills')}

CREATE TABLE bill_items (
  id INTEGER PRIMARY KEY,
  bill_id INTEGER NOT NULL REFERENCES bills(id),
  line_no INTEGER NOT NULL,
  product_id INTEGER NOT NULL REFERENCES products(id),
  batch_id INTEGER NOT NULL REFERENCES batches(id),
  unit TEXT NOT NULL,
  line_qty_n INTEGER NOT NULL,
  line_qty_d INTEGER NOT NULL,
  base_qty INTEGER NOT NULL CHECK (base_qty > 0),
  mrp_paise INTEGER NOT NULL,
  price_unit_factor INTEGER NOT NULL,
  gst_rate INTEGER NOT NULL,
  gross_paise INTEGER NOT NULL,
  discount_paise INTEGER NOT NULL,
  taxable_paise INTEGER NOT NULL,
  tax_paise INTEGER NOT NULL,
  amount_paise INTEGER NOT NULL,
  cost_paise INTEGER NOT NULL
) STRICT;
CREATE INDEX bill_items_bill ON bill_items(bill_id);
CREATE INDEX bill_items_batch ON bill_items(batch_id);
CREATE INDEX bill_items_product ON bill_items(product_id);
${appendOnly('bill_items')}

CREATE TABLE purchases (
  id INTEGER PRIMARY KEY,
  op_id TEXT NOT NULL UNIQUE REFERENCES operations(id) DEFERRABLE INITIALLY DEFERRED,
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
  invoice_no TEXT NOT NULL,
  invoice_date TEXT NOT NULL,
  taxable_paise INTEGER NOT NULL,
  tax_paise INTEGER NOT NULL,
  total_paise INTEGER NOT NULL,
  source TEXT NOT NULL,
  evidence_id INTEGER REFERENCES evidence(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX purchases_supplier ON purchases(supplier_id, invoice_no);
${appendOnly('purchases')}

CREATE TABLE purchase_items (
  id INTEGER PRIMARY KEY,
  purchase_id INTEGER NOT NULL REFERENCES purchases(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  batch_id INTEGER NOT NULL REFERENCES batches(id),
  unit TEXT NOT NULL,
  qty INTEGER NOT NULL,
  free_qty INTEGER NOT NULL,
  base_qty INTEGER NOT NULL,
  rate_paise INTEGER NOT NULL,
  mrp_paise INTEGER NOT NULL,
  discount_bp INTEGER NOT NULL,
  gst_rate INTEGER NOT NULL,
  taxable_paise INTEGER NOT NULL,
  tax_paise INTEGER NOT NULL,
  amount_paise INTEGER NOT NULL
) STRICT;
CREATE INDEX purchase_items_purchase ON purchase_items(purchase_id);
CREATE INDEX purchase_items_batch ON purchase_items(batch_id);
${appendOnly('purchase_items')}

CREATE TABLE ledger_entries (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  op_id TEXT NOT NULL REFERENCES operations(id) DEFERRABLE INITIALLY DEFERRED,
  kind TEXT NOT NULL CHECK (kind IN ('credit_sale','payment','return_credit','reversal')),
  amount_paise INTEGER NOT NULL CHECK (amount_paise <> 0),
  mode TEXT NOT NULL DEFAULT '',
  bill_id INTEGER REFERENCES bills(id),
  note TEXT NOT NULL DEFAULT '',
  user_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX ledger_customer ON ledger_entries(customer_id, id);
${appendOnly('ledger_entries')}

CREATE TABLE aliases (
  phrase TEXT PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX aliases_product ON aliases(product_id);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY,
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  source TEXT NOT NULL,
  transcript TEXT,
  confidence INTEGER,
  evidence_ref TEXT,
  op_id TEXT,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX audit_entity ON audit_log(entity, entity_id);
CREATE INDEX audit_time ON audit_log(created_at);
CREATE INDEX audit_action ON audit_log(action);
${appendOnly('audit_log')}
`,
  },
];

export const SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]?.version ?? 0;

export function configureConnection(db: SqlDb): void {
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA temp_store = MEMORY;');
}

export function migrate(db: SqlDb): { from: number; to: number } {
  configureConnection(db);
  const from = db.int('PRAGMA user_version');
  for (const m of MIGRATIONS) {
    if (m.version <= from) continue;
    db.tx(() => {
      db.exec(m.sql);
      db.exec(`PRAGMA user_version = ${m.version}`);
    });
  }
  return { from, to: db.int('PRAGMA user_version') };
}
