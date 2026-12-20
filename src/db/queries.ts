import { daysToExpiry, isExpired, localDate, type Clock } from '../domain/time.ts';
import type { Unit, UnitLevel } from '../domain/units.ts';
import { productDisplayName, UNDOABLE_KINDS } from './inventory-service.ts';
import type { SqlDb } from './sql.ts';

/** Read models for the UI. Never writes. Safe to serve to read-only tabs. */

export interface ProductListRow {
  id: number;
  sku: string | null;
  name: string;
  displayName: string;
  strength: string;
  form: string;
  composition: string;
  manufacturer: string;
  rack: string;
  barcode: string | null;
  gstRate: number;
  hsn: string;
  baseUnit: Unit;
  reorderLevel: number;
  active: boolean;
  stock: number;
  units: UnitLevel[];
  nearestExpiry: string | null;
  mrpPaise: number | null;
  mrpUnit: Unit | null;
  mrpFactor: number | null;
}

export interface BatchRow {
  id: number;
  batchNo: string;
  expiry: string;
  mrpPaise: number;
  purchaseRatePaise: number;
  priceUnit: Unit;
  priceUnitFactor: number;
  rack: string;
  stock: number;
  createdAt: string;
  expired: boolean;
}

export interface MovementRow {
  id: number;
  batchId: number;
  batchNo: string;
  productId: number;
  productName: string;
  qtyDelta: number;
  type: string;
  source: string;
  reason: string;
  refId: string | null;
  opId: string;
  opSummary: string;
  opUndone: boolean;
  userName: string;
  createdAt: string;
  balanceAfter?: number;
}

export interface AuditFilter {
  action?: string;
  entity?: string;
  entityId?: string;
  userId?: string;
  source?: string;
  from?: string;
  to?: string;
  text?: string;
}

/** Local calendar dates (inclusive) → [start, end) as UTC ISO strings. */
export function localDayBounds(from: string, to: string): [string, string] {
  const start = new Date(`${from}T00:00:00`);
  const end = new Date(`${to}T00:00:00`);
  end.setDate(end.getDate() + 1);
  return [start.toISOString(), end.toISOString()];
}

const unitsByProduct = (db: SqlDb): Map<number, UnitLevel[]> => {
  const map = new Map<number, UnitLevel[]>();
  for (const u of db.all<{ product_id: number; unit: Unit; factor: number }>('SELECT product_id, unit, factor FROM product_units ORDER BY factor')) {
    let arr = map.get(u.product_id);
    if (!arr) map.set(u.product_id, (arr = []));
    arr.push({ unit: u.unit, factor: u.factor });
  }
  return map;
};

export class Queries {
  private readonly db: SqlDb;
  private readonly clock: Clock;

  constructor(db: SqlDb, clock: Clock) {
    this.db = db;
    this.clock = clock;
  }

  /** All products with live stock — one query, used for the virtualised inventory list and the search index. */
  /** All products (or just these ids) with stock, nearest expiry and the MRP of the batch that sells next. */
  listProducts(ids?: readonly number[]): ProductListRow[] {
    const units = unitsByProduct(this.db);
    const only = ids ? `WHERE p.id IN (${ids.map(() => '?').join(',') || 'NULL'})` : '';
    const today = localDate(this.clock.now()).slice(0, 7);
    const rows = this.db.all<{
      id: number;
      sku: string | null;
      name: string;
      strength: string;
      form: string;
      composition: string;
      manufacturer: string;
      rack: string;
      barcode: string | null;
      gst_rate: number;
      hsn: string;
      base_unit: string;
      reorder_level: number;
      active: number;
      stock: number;
      nearest_expiry: string | null;
      mrp_paise: number | null;
      price_unit: string | null;
      price_unit_factor: number | null;
    }>(
      `WITH bs AS (
         SELECT b.product_id, b.id, b.expiry, b.mrp_paise, b.price_unit, b.price_unit_factor, COALESCE(s.qty, 0) AS qty
         FROM batches b LEFT JOIN batch_stock s ON s.batch_id = b.id
       )
       SELECT p.*,
         COALESCE((SELECT SUM(qty) FROM bs WHERE bs.product_id = p.id), 0) AS stock,
         (SELECT MIN(expiry) FROM bs WHERE bs.product_id = p.id AND bs.qty > 0) AS nearest_expiry,
         (SELECT mrp_paise FROM bs WHERE bs.product_id = p.id AND bs.qty > 0 AND bs.expiry >= ? ORDER BY bs.expiry, bs.id LIMIT 1) AS mrp_paise,
         (SELECT price_unit FROM bs WHERE bs.product_id = p.id AND bs.qty > 0 AND bs.expiry >= ? ORDER BY bs.expiry, bs.id LIMIT 1) AS price_unit,
         (SELECT price_unit_factor FROM bs WHERE bs.product_id = p.id AND bs.qty > 0 AND bs.expiry >= ? ORDER BY bs.expiry, bs.id LIMIT 1) AS price_unit_factor
       FROM products p ${only} ORDER BY p.name COLLATE NOCASE, p.strength`,
      [today, today, today, ...(ids ?? [])],
    );
    return rows.map((r) => ({
      id: r.id,
      sku: r.sku,
      name: r.name,
      displayName: productDisplayName(r),
      strength: r.strength,
      form: r.form,
      composition: r.composition,
      manufacturer: r.manufacturer,
      rack: r.rack,
      barcode: r.barcode,
      gstRate: r.gst_rate,
      hsn: r.hsn,
      baseUnit: r.base_unit as Unit,
      reorderLevel: r.reorder_level,
      active: r.active === 1,
      stock: r.stock,
      units: units.get(r.id) ?? [{ unit: r.base_unit as Unit, factor: 1 }],
      nearestExpiry: r.nearest_expiry,
      mrpPaise: r.mrp_paise,
      mrpUnit: (r.price_unit as Unit | null) ?? null,
      mrpFactor: r.price_unit_factor,
    }));
  }

  productBatches(productId: number): BatchRow[] {
    const today = this.clock.now();
    return this.db
      .all<{
        id: number;
        batch_no: string;
        expiry: string;
        mrp_paise: number;
        purchase_rate_paise: number;
        price_unit: string;
        price_unit_factor: number;
        rack: string;
        stock: number;
        created_at: string;
      }>(
        `SELECT b.*, COALESCE(s.qty, 0) AS stock FROM batches b LEFT JOIN batch_stock s ON s.batch_id = b.id
         WHERE b.product_id = ? ORDER BY b.expiry, b.id`,
        [productId],
      )
      .map((b) => ({
        id: b.id,
        batchNo: b.batch_no,
        expiry: b.expiry,
        mrpPaise: b.mrp_paise,
        purchaseRatePaise: b.purchase_rate_paise,
        priceUnit: b.price_unit as Unit,
        priceUnitFactor: b.price_unit_factor,
        rack: b.rack,
        stock: b.stock,
        createdAt: b.created_at,
        expired: isExpired(b.expiry, today),
      }));
  }

  /** Units sold per product over the last 90 days — boosts the voice matcher toward what this shop sells. */
  salesFrequency(): Map<number, number> {
    const since = new Date(this.clock.now().getTime() - 90 * 86_400_000).toISOString();
    const m = new Map<number, number>();
    for (const r of this.db.all<{ product_id: number; n: number }>(
      `SELECT b.product_id, COUNT(DISTINCT m.op_id) AS n FROM stock_movements m JOIN batches b ON b.id = m.batch_id
       WHERE m.type IN ('sale','quick_sale') AND m.created_at >= ? GROUP BY b.product_id`,
      [since],
    )) {
      m.set(r.product_id, r.n);
    }
    return m;
  }

  aliases(): { phrase: string; productId: number; productName: string; createdAt: string; updatedAt: string }[] {
    return this.db
      .all<{ phrase: string; product_id: number; name: string; strength: string; created_at: string; updated_at: string }>(
        `SELECT a.phrase, a.product_id, p.name, p.strength, a.created_at, a.updated_at FROM aliases a JOIN products p ON p.id = a.product_id
         ORDER BY a.updated_at DESC`,
      )
      .map((a) => ({
        phrase: a.phrase,
        productId: a.product_id,
        productName: productDisplayName(a),
        createdAt: a.created_at,
        updatedAt: a.updated_at,
      }));
  }

  alerts(days = 90): {
    lowStock: { productId: number; name: string; stock: number; reorderLevel: number; units: UnitLevel[] }[];
    expiring: { batchId: number; productId: number; name: string; batchNo: string; expiry: string; stock: number; daysLeft: number; units: UnitLevel[] }[];
  } {
    const units = unitsByProduct(this.db);
    const today = this.clock.now();
    const lowStock = this.db
      .all<{ id: number; name: string; strength: string; stock: number; reorder_level: number }>(
        `SELECT p.id, p.name, p.strength, p.reorder_level,
           COALESCE((SELECT SUM(s.qty) FROM batches b JOIN batch_stock s ON s.batch_id = b.id WHERE b.product_id = p.id), 0) AS stock
         FROM products p WHERE p.active = 1 AND p.reorder_level > 0
           AND EXISTS (SELECT 1 FROM batches b WHERE b.product_id = p.id)
           AND COALESCE((SELECT SUM(s.qty) FROM batches b JOIN batch_stock s ON s.batch_id = b.id WHERE b.product_id = p.id), 0) <= p.reorder_level
         ORDER BY stock ASC, p.name`,
      )
      .map((r) => ({ productId: r.id, name: productDisplayName(r), stock: r.stock, reorderLevel: r.reorder_level, units: units.get(r.id) ?? [] }));
    const horizon = new Date(today.getTime() + days * 86_400_000);
    const horizonMonth = localDate(horizon).slice(0, 7);
    const expiring = this.db
      .all<{ id: number; product_id: number; name: string; strength: string; batch_no: string; expiry: string; stock: number }>(
        `SELECT b.id, b.product_id, p.name, p.strength, b.batch_no, b.expiry, s.qty AS stock
         FROM batches b JOIN batch_stock s ON s.batch_id = b.id JOIN products p ON p.id = b.product_id
         WHERE s.qty > 0 AND b.expiry <= ? ORDER BY b.expiry, p.name`,
        [horizonMonth],
      )
      .map((r) => ({
        batchId: r.id,
        productId: r.product_id,
        name: productDisplayName(r),
        batchNo: r.batch_no,
        expiry: r.expiry,
        stock: r.stock,
        daysLeft: daysToExpiry(r.expiry, today),
        units: units.get(r.product_id) ?? [],
      }))
      .filter((r) => r.daysLeft <= days);
    return { lowStock, expiring };
  }

  bills(f: { from?: string; to?: string; text?: string; limit?: number } = {}) {
    return this.db
      .all<{
        id: number;
        bill_no: string;
        op_id: string;
        customer_name: string;
        customer_phone: string;
        payment_mode: string;
        gst_mode: string;
        total_paise: number;
        items: number;
        user_name: string;
        created_at: string;
        undone: number;
      }>(
        `SELECT b.id, b.bill_no, b.op_id, b.customer_name, b.customer_phone, b.payment_mode, b.gst_mode, b.total_paise, b.created_at,
           (SELECT COUNT(DISTINCT line_no) FROM bill_items i WHERE i.bill_id = b.id) AS items,
           u.name AS user_name,
           EXISTS (SELECT 1 FROM operations x WHERE x.kind = 'undo' AND x.target_op_id = b.op_id) AS undone
         FROM bills b JOIN users u ON u.id = b.user_id
         WHERE (? IS NULL OR b.biz_date >= ?) AND (? IS NULL OR b.biz_date <= ?)
           AND (? IS NULL OR b.bill_no LIKE ? OR b.customer_name LIKE ? OR b.customer_phone LIKE ?)
         ORDER BY b.id DESC LIMIT ?`,
        [
          f.from ?? null,
          f.from ?? null,
          f.to ?? null,
          f.to ?? null,
          f.text ? f.text : null,
          `%${f.text ?? ''}%`,
          `%${f.text ?? ''}%`,
          `%${f.text ?? ''}%`,
          f.limit ?? 200,
        ],
      )
      .map((b) => ({
        id: b.id,
        billNo: b.bill_no,
        opId: b.op_id,
        customerName: b.customer_name,
        customerPhone: b.customer_phone,
        paymentMode: b.payment_mode,
        gstMode: b.gst_mode,
        totalPaise: b.total_paise,
        items: b.items,
        userName: b.user_name,
        createdAt: b.created_at,
        cancelled: b.undone === 1,
      }));
  }

  bill(id: number) {
    const b = this.db.get<Record<string, unknown> & { op_id: string; user_id: string }>('SELECT * FROM bills WHERE id = ?', [id]);
    if (!b) return null;
    const items = this.db.all<{
      id: number;
      line_no: number;
      product_id: number;
      name: string;
      strength: string;
      form: string;
      hsn: string;
      batch_no: string;
      expiry: string;
      unit: string;
      line_qty_n: number;
      line_qty_d: number;
      base_qty: number;
      mrp_paise: number;
      price_unit_factor: number;
      gst_rate: number;
      gross_paise: number;
      discount_paise: number;
      taxable_paise: number;
      tax_paise: number;
      amount_paise: number;
      returned: number;
    }>(
      `SELECT i.*, p.name, p.strength, p.form, p.hsn, bt.batch_no, bt.expiry,
         COALESCE((SELECT SUM(m.qty_delta) FROM stock_movements m WHERE m.ref_id = 'bill_item:' || i.id AND m.type = 'return'
           AND NOT EXISTS (SELECT 1 FROM operations u WHERE u.kind = 'undo' AND u.target_op_id = m.op_id)), 0) AS returned
       FROM bill_items i JOIN products p ON p.id = i.product_id JOIN batches bt ON bt.id = i.batch_id
       WHERE i.bill_id = ? ORDER BY i.line_no, i.id`,
      [id],
    );
    const user = this.db.get<{ name: string }>('SELECT name FROM users WHERE id = ?', [b.user_id]);
    const cancelled = this.db.int("SELECT COUNT(*) FROM operations WHERE kind = 'undo' AND target_op_id = ?", [b.op_id]) > 0;
    return {
      bill: {
        id: b.id as number,
        opId: b.op_id,
        billNo: b.bill_no as string,
        customerId: b.customer_id as number | null,
        customerName: b.customer_name as string,
        customerPhone: b.customer_phone as string,
        doctorName: b.doctor_name as string,
        gstMode: b.gst_mode as 'gst' | 'non_gst',
        paymentMode: b.payment_mode as 'cash' | 'upi' | 'credit',
        grossPaise: b.gross_paise as number,
        discountPaise: b.discount_paise as number,
        taxablePaise: b.taxable_paise as number,
        taxPaise: b.tax_paise as number,
        roundOffPaise: b.round_off_paise as number,
        totalPaise: b.total_paise as number,
        createdAt: b.created_at as string,
        userName: user?.name ?? '',
        cancelled,
      },
      items: items.map((i) => ({
        id: i.id,
        lineNo: i.line_no,
        productId: i.product_id,
        name: productDisplayName(i),
        form: i.form,
        hsn: i.hsn,
        batchNo: i.batch_no,
        expiry: i.expiry,
        unit: i.unit as Unit,
        qty: { n: i.line_qty_n, d: i.line_qty_d },
        baseQty: i.base_qty,
        mrpPaise: i.mrp_paise,
        priceUnitFactor: i.price_unit_factor,
        gstRate: i.gst_rate,
        grossPaise: i.gross_paise,
        discountPaise: i.discount_paise,
        taxablePaise: i.taxable_paise,
        taxPaise: i.tax_paise,
        amountPaise: i.amount_paise,
        returned: i.returned,
      })),
    };
  }

  customers(text = '') {
    return this.db
      .all<{ id: number; name: string; phone: string; balance: number; last: string | null }>(
        `SELECT c.id, c.name, c.phone, COALESCE(SUM(l.amount_paise), 0) AS balance, MAX(l.created_at) AS last
         FROM customers c LEFT JOIN ledger_entries l ON l.customer_id = c.id
         WHERE (? = '' OR c.name LIKE ? OR c.phone LIKE ?)
         GROUP BY c.id ORDER BY balance DESC, c.name LIMIT 500`,
        [text, `%${text}%`, `%${text}%`],
      )
      .map((c) => ({ id: c.id, name: c.name, phone: c.phone, balancePaise: c.balance, lastEntryAt: c.last }));
  }

  ledger(customerId: number) {
    let running = 0;
    return this.db
      .all<{ id: number; kind: string; amount_paise: number; mode: string; bill_id: number | null; note: string; created_at: string; user_name: string; op_id: string }>(
        `SELECT l.*, u.name AS user_name FROM ledger_entries l JOIN users u ON u.id = l.user_id WHERE l.customer_id = ? ORDER BY l.id`,
        [customerId],
      )
      .map((l) => {
        running += l.amount_paise;
        return {
          id: l.id,
          kind: l.kind,
          amountPaise: l.amount_paise,
          mode: l.mode,
          billId: l.bill_id,
          note: l.note,
          createdAt: l.created_at,
          userName: l.user_name,
          opId: l.op_id,
          balancePaise: running,
        };
      });
  }

  suppliers() {
    return this.db.all<{ id: number; name: string; gstin: string; purchases: number; total: number }>(
      `SELECT s.id, s.name, s.gstin, COUNT(p.id) AS purchases, COALESCE(SUM(p.total_paise), 0) AS total
       FROM suppliers s LEFT JOIN purchases p ON p.supplier_id = s.id GROUP BY s.id ORDER BY s.name`,
    );
  }

  purchases(limit = 200) {
    return this.db
      .all<{ id: number; op_id: string; supplier: string; invoice_no: string; invoice_date: string; total_paise: number; source: string; items: number; created_at: string; undone: number; evidence_id: number | null }>(
        `SELECT p.id, p.op_id, s.name AS supplier, p.invoice_no, p.invoice_date, p.total_paise, p.source, p.created_at, p.evidence_id,
           (SELECT COUNT(*) FROM purchase_items i WHERE i.purchase_id = p.id) AS items,
           EXISTS (SELECT 1 FROM operations x WHERE x.kind = 'undo' AND x.target_op_id = p.op_id) AS undone
         FROM purchases p JOIN suppliers s ON s.id = p.supplier_id ORDER BY p.id DESC LIMIT ?`,
        [limit],
      )
      .map((p) => ({
        id: p.id,
        opId: p.op_id,
        supplier: p.supplier,
        invoiceNo: p.invoice_no,
        invoiceDate: p.invoice_date,
        totalPaise: p.total_paise,
        source: p.source,
        items: p.items,
        createdAt: p.created_at,
        cancelled: p.undone === 1,
        evidenceId: p.evidence_id,
      }));
  }

  purchaseItems(purchaseId: number) {
    return this.db.all<Record<string, unknown>>(
      `SELECT i.*, p.name, p.strength, b.batch_no, b.expiry FROM purchase_items i
       JOIN products p ON p.id = i.product_id JOIN batches b ON b.id = i.batch_id WHERE i.purchase_id = ? ORDER BY i.id`,
      [purchaseId],
    );
  }

  evidence(id: number): { mime: string; bytes: Uint8Array; sha256: string } | null {
    const r = this.db.get<{ mime: string; bytes: Uint8Array; sha256: string }>('SELECT mime, bytes, sha256 FROM evidence WHERE id = ?', [id]);
    return r ?? null;
  }

  /** Movements for a product (or one batch), oldest first, with running balance per scope. */
  timeline(scope: { productId?: number; batchId?: number }, limit = 1000): MovementRow[] {
    const rows = this.db.all<{
      id: number;
      batch_id: number;
      batch_no: string;
      product_id: number;
      name: string;
      strength: string;
      qty_delta: number;
      type: string;
      source: string;
      reason: string;
      ref_id: string | null;
      op_id: string;
      summary: string;
      undone: number;
      user_name: string;
      created_at: string;
    }>(
      `SELECT m.id, m.batch_id, b.batch_no, b.product_id, p.name, p.strength, m.qty_delta, m.type, m.source, m.reason, m.ref_id,
         m.op_id, o.summary, u.name AS user_name, m.created_at,
         EXISTS (SELECT 1 FROM operations x WHERE x.kind = 'undo' AND x.target_op_id = m.op_id) AS undone
       FROM stock_movements m JOIN batches b ON b.id = m.batch_id JOIN products p ON p.id = b.product_id
       JOIN operations o ON o.id = m.op_id JOIN users u ON u.id = m.user_id
       WHERE (? IS NULL OR b.product_id = ?) AND (? IS NULL OR m.batch_id = ?)
       ORDER BY m.id DESC LIMIT ?`,
      [scope.productId ?? null, scope.productId ?? null, scope.batchId ?? null, scope.batchId ?? null, limit],
    );
    rows.reverse();
    let balance = 0;
    // Running balance is only exact when the whole history is in view.
    const total = this.db.int(
      `SELECT COUNT(*) FROM stock_movements m JOIN batches b ON b.id = m.batch_id WHERE (? IS NULL OR b.product_id = ?) AND (? IS NULL OR m.batch_id = ?)`,
      [scope.productId ?? null, scope.productId ?? null, scope.batchId ?? null, scope.batchId ?? null],
    );
    const complete = total === rows.length;
    return rows.map((r) => {
      balance += r.qty_delta;
      return {
        id: r.id,
        batchId: r.batch_id,
        batchNo: r.batch_no,
        productId: r.product_id,
        productName: productDisplayName(r),
        qtyDelta: r.qty_delta,
        type: r.type,
        source: r.source,
        reason: r.reason,
        refId: r.ref_id,
        opId: r.op_id,
        opSummary: r.summary,
        opUndone: r.undone === 1,
        userName: r.user_name,
        createdAt: r.created_at,
        ...(complete ? { balanceAfter: balance } : {}),
      };
    });
  }

  /** Everyone who bought from a batch (for recalls), with quantities net of returns. */
  batchRecall(batchId: number) {
    return this.db
      .all<{ bill_id: number; bill_no: string; customer_name: string; customer_phone: string; doctor_name: string; qty: number; created_at: string; cancelled: number }>(
        `SELECT b.id AS bill_id, b.bill_no, b.customer_name, b.customer_phone, b.doctor_name, SUM(i.base_qty) AS qty, b.created_at,
           EXISTS (SELECT 1 FROM operations x WHERE x.kind = 'undo' AND x.target_op_id = b.op_id) AS cancelled
         FROM bill_items i JOIN bills b ON b.id = i.bill_id WHERE i.batch_id = ? GROUP BY b.id ORDER BY b.id`,
        [batchId],
      )
      .map((r) => ({
        billId: r.bill_id,
        billNo: r.bill_no,
        customerName: r.customer_name,
        customerPhone: r.customer_phone,
        doctorName: r.doctor_name,
        qty: r.qty,
        createdAt: r.created_at,
        cancelled: r.cancelled === 1,
      }));
  }

  audit(f: AuditFilter, offset = 0, limit = 200) {
    const where: string[] = [];
    const params: (string | number)[] = [];
    const add = (clause: string, value: string) => {
      where.push(clause);
      params.push(value);
    };
    if (f.action) add('a.action LIKE ?', `${f.action}%`);
    if (f.entity) add('a.entity = ?', f.entity);
    if (f.entityId) add('a.entity_id = ?', f.entityId);
    if (f.userId) add('a.user_id = ?', f.userId);
    if (f.source) add('a.source = ?', f.source);
    if (f.from) add('a.created_at >= ?', f.from);
    if (f.to) add('a.created_at <= ?', `${f.to}T23:59:59.999Z`);
    if (f.text) {
      where.push('(a.before_json LIKE ? OR a.after_json LIKE ? OR a.transcript LIKE ? OR a.entity_id = ?)');
      params.push(`%${f.text}%`, `%${f.text}%`, `%${f.text}%`, f.text);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = this.db.int(`SELECT COUNT(*) FROM audit_log a ${clause}`, params);
    const rows = this.db.all<{
      id: number;
      hash: string;
      prev_hash: string;
      user_id: string;
      user_name: string | null;
      action: string;
      entity: string;
      entity_id: string;
      before_json: string | null;
      after_json: string | null;
      source: string;
      transcript: string | null;
      confidence: number | null;
      evidence_ref: string | null;
      op_id: string | null;
      created_at: string;
    }>(
      `SELECT a.*, u.name AS user_name FROM audit_log a LEFT JOIN users u ON u.id = a.user_id ${clause} ORDER BY a.id DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    );
    return { total, rows };
  }

  users() {
    return this.db.all<{ id: string; name: string; role: 'owner' | 'staff'; active: number }>(
      "SELECT id, name, role, active FROM users WHERE id <> 'system' ORDER BY role, name",
    );
  }

  operation(opId: string) {
    return this.db.get<{ id: string; kind: string; summary: string; user_id: string; source: string; created_at: string; result_json: string }>(
      'SELECT id, kind, summary, user_id, source, created_at, result_json FROM operations WHERE id = ?',
      [opId],
    );
  }

  recentOperations(limit = 30) {
    return this.db
      .all<{ id: string; kind: string; summary: string; source: string; created_at: string; user_name: string; undone: number }>(
        `SELECT o.id, o.kind, o.summary, o.source, o.created_at, u.name AS user_name,
           EXISTS (SELECT 1 FROM operations x WHERE x.kind = 'undo' AND x.target_op_id = o.id) AS undone
         FROM operations o JOIN users u ON u.id = o.user_id
         WHERE o.kind IN (${[...UNDOABLE_KINDS, 'undo'].map(() => '?').join(',')})
         ORDER BY o.created_at DESC, o.rowid DESC LIMIT ?`,
        [...UNDOABLE_KINDS, 'undo', limit],
      )
      .map((o) => ({ ...o, undone: o.undone === 1, undoable: (UNDOABLE_KINDS as readonly string[]).includes(o.kind) }));
  }

  /** Sales, profit, top items, stock value for a date range (local business dates, inclusive). */
  report(from: string, to: string) {
    const live = `NOT EXISTS (SELECT 1 FROM operations x WHERE x.kind = 'undo' AND x.target_op_id = b.op_id)`;
    const totals = this.db.get<{ bills: number; gross: number; discount: number; taxable: number; tax: number; total: number; cost: number }>(
      `SELECT COUNT(*) AS bills, COALESCE(SUM(gross_paise),0) AS gross, COALESCE(SUM(discount_paise),0) AS discount,
         COALESCE(SUM(taxable_paise),0) AS taxable, COALESCE(SUM(tax_paise),0) AS tax, COALESCE(SUM(total_paise),0) AS total,
         COALESCE(SUM(cost_paise),0) AS cost
       FROM bills b WHERE b.biz_date BETWEEN ? AND ? AND ${live}`,
      [from, to],
    ) ?? { bills: 0, gross: 0, discount: 0, taxable: 0, tax: 0, total: 0, cost: 0 };
    const byMode = this.db.all<{ mode: string; total: number; bills: number }>(
      `SELECT payment_mode AS mode, SUM(total_paise) AS total, COUNT(*) AS bills FROM bills b
       WHERE b.biz_date BETWEEN ? AND ? AND ${live} GROUP BY payment_mode`,
      [from, to],
    );
    const byDay = this.db.all<{ day: string; total: number; bills: number; profit: number }>(
      `SELECT biz_date AS day, SUM(total_paise) AS total, COUNT(*) AS bills, SUM(taxable_paise - cost_paise) AS profit FROM bills b
       WHERE b.biz_date BETWEEN ? AND ? AND ${live} GROUP BY biz_date ORDER BY biz_date`,
      [from, to],
    );
    const topItems = this.db
      .all<{ product_id: number; name: string; strength: string; base_unit: string; qty: number; amount: number; profit: number }>(
        `SELECT i.product_id, p.name, p.strength, p.base_unit, SUM(i.base_qty) AS qty, SUM(i.amount_paise) AS amount,
           SUM(i.taxable_paise - i.cost_paise) AS profit
         FROM bill_items i JOIN bills b ON b.id = i.bill_id JOIN products p ON p.id = i.product_id
         WHERE b.biz_date BETWEEN ? AND ? AND ${live} GROUP BY i.product_id ORDER BY amount DESC LIMIT 20`,
        [from, to],
      )
      .map((t) => ({ productId: t.product_id, name: productDisplayName(t), baseUnit: t.base_unit, qty: t.qty, amountPaise: t.amount, profitPaise: t.profit }));
    // Operations store UTC timestamps; bills store the local business date. Convert the local date
    // range to UTC bounds so a quick sale at 00:30 IST counts on the right day.
    const [fromIso, toIso] = localDayBounds(from, to);
    const quick = this.db.get<{ ops: number }>(
      `SELECT COUNT(*) AS ops FROM operations o WHERE o.kind = 'quick_sale' AND o.created_at >= ? AND o.created_at < ?
         AND NOT EXISTS (SELECT 1 FROM operations x WHERE x.kind = 'undo' AND x.target_op_id = o.id)`,
      [fromIso, toIso],
    );
    const quickValue = this.db
      .all<{ result_json: string }>(
        `SELECT result_json FROM operations o WHERE o.kind = 'quick_sale' AND o.created_at >= ? AND o.created_at < ?
           AND NOT EXISTS (SELECT 1 FROM operations x WHERE x.kind = 'undo' AND x.target_op_id = o.id)`,
        [fromIso, toIso],
      )
      .reduce((s, r) => s + ((JSON.parse(r.result_json) as { valuePaise?: number }).valuePaise ?? 0), 0);
    const stockValue = this.stockValue();
    return {
      from,
      to,
      totals: { ...totals, profit: totals.taxable - totals.cost },
      byMode,
      byDay,
      topItems,
      quickSales: { count: quick?.ops ?? 0, mrpValuePaise: quickValue },
      stockValue,
    };
  }

  /** Stock value at purchase rate and at MRP, computed per batch from base-unit stock (rounded per batch). */
  stockValue(): { atCostPaise: number; atMrpPaise: number; batches: number } {
    const r = this.db.get<{ cost: number; mrp: number; batches: number }>(
      `SELECT COALESCE(SUM((s.qty * b.purchase_rate_paise * 2 + b.price_unit_factor) / (2 * b.price_unit_factor)), 0) AS cost,
              COALESCE(SUM((s.qty * b.mrp_paise * 2 + b.price_unit_factor) / (2 * b.price_unit_factor)), 0) AS mrp,
              COUNT(*) AS batches
       FROM batches b JOIN batch_stock s ON s.batch_id = b.id WHERE s.qty > 0`,
    );
    return { atCostPaise: r?.cost ?? 0, atMrpPaise: r?.mrp ?? 0, batches: r?.batches ?? 0 };
  }

  dashboard() {
    const today = localDate(this.clock.now());
    const t = this.report(today, today);
    const a = this.alerts(90);
    return {
      today: t.totals,
      quickSales: t.quickSales,
      lowStockCount: a.lowStock.length,
      expiringCount: a.expiring.length,
      expiredCount: a.expiring.filter((e) => e.daysLeft < 0).length,
      productCount: this.db.int('SELECT COUNT(*) FROM products WHERE active = 1'),
      dues: this.db.int('SELECT COALESCE(SUM(amount_paise), 0) FROM ledger_entries'),
    };
  }
}
