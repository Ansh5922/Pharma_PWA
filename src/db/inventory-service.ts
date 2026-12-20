import { pbkdf2 } from '@noble/hashes/pbkdf2.js';
import { INVOICE_TOTAL_TOLERANCE_PAISE, purchaseRowAmounts } from '../domain/purchase.ts';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { DomainError } from '../domain/errors.ts';
import { splitInclusive } from '../domain/gst.ts';
import { allocateProportionally, mulDivRound, roundOffToRupee } from '../domain/money.ts';
import { formatQty, type Rational } from '../domain/qty.ts';
import {
  ActorSchema,
  AdjustInputSchema,
  AliasInputSchema,
  BatchEditSchema,
  CustomerInputSchema,
  CustomerReturnInputSchema,
  OpIdSchema,
  PaymentInputSchema,
  ProductInputSchema,
  PurchaseInputSchema,
  QuickSaleInputSchema,
  SaleInputSchema,
  SetupInputSchema,
  SupplierReturnInputSchema,
  UndoInputSchema,
  UserInputSchema,
  PinSchema,
  formatZodError,
  type Actor,
  type AdjustInput,
  type AliasInput,
  type BatchEdit,
  type CustomerInput,
  type CustomerReturnInput,
  type MovementType,
  type PaymentInput,
  type ProductInput,
  type PurchaseInput,
  type QuickSaleInput,
  type SaleInput,
  type SetupInput,
  type Source,
  type SupplierReturnInput,
  type UndoInput,
  type UserInput,
} from '../domain/schemas.ts';
import { isExpired, localDate, localMonth, type Clock } from '../domain/time.ts';
import { baseUnitOf, formatStockFull, plural, qtyToBase, resolveUnit, validateLevels, type Unit, type UnitLevel } from '../domain/units.ts';
import { AuditLog, sha256Hex, type AuditEntryInput } from './audit.ts';
import type { SqlDb } from './sql.ts';
import { z } from 'zod';

export const SYSTEM_USER_ID = 'system';

export type OpKind =
  | 'seed'
  | 'setup'
  | 'product_upsert'
  | 'batch_edit'
  | 'purchase'
  | 'sale'
  | 'quick_sale'
  | 'adjustment'
  | 'customer_return'
  | 'supplier_return'
  | 'undo'
  | 'payment'
  | 'customer_upsert'
  | 'alias'
  | 'alias_delete'
  | 'user_create'
  | 'user_pin'
  | 'setting'
  | 'evidence';

export const UNDOABLE_KINDS: readonly OpKind[] = [
  'purchase',
  'sale',
  'quick_sale',
  'adjustment',
  'customer_return',
  'supplier_return',
  'payment',
];

export interface ProductRecord {
  id: number;
  sku: string | null;
  name: string;
  strength: string;
  form: string;
  composition: string;
  manufacturer: string;
  hsn: string;
  gstRate: number;
  baseUnit: Unit;
  rack: string;
  barcode: string | null;
  reorderLevel: number;
  active: boolean;
  units: UnitLevel[];
}

export interface BatchRecord {
  id: number;
  productId: number;
  batchNo: string;
  expiry: string;
  mrpPaise: number;
  purchaseRatePaise: number;
  priceUnit: Unit;
  priceUnitFactor: number;
  rack: string;
  stock: number;
}

export interface PricedPortion {
  batchId: number;
  batchNo: string;
  expiry: string;
  baseQty: number;
  mrpPaise: number;
  priceUnit: Unit;
  priceUnitFactor: number;
  purchaseRatePaise: number;
  grossPaise: number;
  discountPaise: number;
  taxablePaise: number;
  taxPaise: number;
  amountPaise: number;
  costPaise: number;
}

export interface PricedLine {
  lineNo: number;
  productId: number;
  productName: string;
  unit: Unit;
  qty: Rational;
  baseQty: number;
  gstRate: number;
  discountBp: number;
  portions: PricedPortion[];
  grossPaise: number;
  discountPaise: number;
  taxPaise: number;
  amountPaise: number;
  stockBefore: number;
  stockAfter: number;
}

export interface PricedBill {
  lines: PricedLine[];
  grossPaise: number;
  discountPaise: number;
  taxablePaise: number;
  taxPaise: number;
  subtotalPaise: number;
  roundOffPaise: number;
  totalPaise: number;
  costPaise: number;
  warnings: string[];
}

export interface SaleResult {
  billId: number;
  billNo: string;
  totalPaise: number;
  movements: { batchId: number; qtyDelta: number }[];
}

export interface QuickSaleResult {
  lines: { productId: number; baseQty: number; stockAfter: number }[];
  valuePaise: number;
  movements: { batchId: number; qtyDelta: number }[];
}

export interface CommitEvent {
  kind: OpKind;
  opId: string;
  productIds: number[];
}

interface OpCtx {
  opId: string;
  actor: Actor;
  at: string;
  productIds: Set<number>;
}

interface OpOutcome<T> {
  result: T;
  summary: string;
  targetOpId?: string;
}

const PIN_ITERATIONS = 60_000;

function parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const r = schema.safeParse(value);
  if (!r.success) throw new DomainError('VALIDATION', formatZodError(r.error));
  return r.data;
}

function randomHex(bytes: number): string {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return bytesToHex(b);
}

export function hashPin(pin: string, saltHex: string): string {
  return bytesToHex(pbkdf2(sha256, utf8ToBytes(pin), hexToBytes(saltHex), { c: PIN_ITERATIONS, dkLen: 32 }));
}

/** "Dolo 650" stays as is; "Crocin Advance" becomes "Crocin Advance 500 mg". */
/** Settings only the owner may change. */
const OWNER_SETTINGS: ReadonlySet<string> = new Set(['shop', 'bill_prefix']);

export function productDisplayName(p: { name: string; strength: string }): string {
  return /\d/.test(p.name) || !p.strength ? p.name : `${p.name} ${p.strength}`;
}

/**
 * The only component that writes to the database. Every public write:
 *  - validates its input with Zod (callers are untrusted: UI, voice, OCR, LLM);
 *  - runs in one IMMEDIATE transaction;
 *  - is idempotent on a client-generated UUID (replays return the stored result);
 *  - appends hash-chained audit rows in the same transaction.
 */
export class InventoryService {
  readonly db: SqlDb;
  readonly audit: AuditLog;
  private readonly clock: Clock;
  private readonly listeners = new Set<(e: CommitEvent) => void>();

  constructor(db: SqlDb, clock: Clock) {
    this.db = db;
    this.clock = clock;
    this.audit = new AuditLog(db);
  }

  onCommit(fn: (e: CommitEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  // ───────────────────────────── infrastructure ─────────────────────────────

  private op<T>(opId: string, kind: OpKind, actorIn: Actor, body: (ctx: OpCtx) => OpOutcome<T>): T {
    parse(OpIdSchema, opId);
    const actor = parse(ActorSchema, actorIn);
    let fresh: CommitEvent | null = null;
    let value: T;
    try {
      value = this.db.tx(() => {
        const existing = this.db.get<{ kind: string; result_json: string }>(
          'SELECT kind, result_json FROM operations WHERE id = ?',
          [opId],
        );
        if (existing) {
          if (existing.kind !== kind) {
            throw new DomainError('IDEMPOTENCY_CONFLICT', `Operation ${opId} was already used for "${existing.kind}"`);
          }
          return JSON.parse(existing.result_json) as T;
        }
        this.assertUser(actor.userId);
        const ctx: OpCtx = { opId, actor, at: this.clock.now().toISOString(), productIds: new Set() };
        const out = body(ctx);
        this.db.run(
          `INSERT INTO operations (id, kind, target_op_id, user_id, source, summary, result_json, created_at)
           VALUES (?,?,?,?,?,?,?,?)`,
          [opId, kind, out.targetOpId ?? null, actor.userId, actor.source, out.summary, JSON.stringify(out.result), ctx.at],
        );
        fresh = { kind, opId, productIds: [...ctx.productIds] };
        return out.result;
      });
    } catch (err) {
      throw mapSqliteError(err);
    }
    if (fresh) for (const l of this.listeners) l(fresh);
    return value;
  }

  private auditRow(ctx: OpCtx, e: Omit<AuditEntryInput, 'userId' | 'source' | 'transcript' | 'confidence' | 'evidenceRef' | 'opId'>): void {
    this.audit.append(
      {
        ...e,
        userId: ctx.actor.userId,
        source: ctx.actor.source,
        transcript: ctx.actor.transcript ?? null,
        confidence: ctx.actor.confidence ?? null,
        evidenceRef: ctx.actor.evidenceRef ?? null,
        opId: ctx.opId,
      },
      ctx.at,
    );
  }

  private assertUser(userId: string): void {
    const u = this.db.get<{ active: number }>('SELECT active FROM users WHERE id = ?', [userId]);
    if (!u) throw new DomainError('PERMISSION', 'Unknown user — switch user and try again');
    if (!u.active && userId !== SYSTEM_USER_ID) throw new DomainError('PERMISSION', 'This user is disabled');
  }

  private assertOwner(userId: string): void {
    const u = this.db.get<{ role: string }>('SELECT role FROM users WHERE id = ?', [userId]);
    if (u?.role !== 'owner') throw new DomainError('PERMISSION', 'Only the owner can do this');
  }

  /** Inserts one stock movement (the trigger updates batch_stock, whose CHECK blocks negatives) and audits it. */
  private move(
    ctx: OpCtx,
    m: { batchId: number; qtyDelta: number; type: MovementType; reason?: string; refId?: string | null },
  ): void {
    const batch = this.batch(m.batchId);
    const before = batch.stock;
    const after = before + m.qtyDelta;
    if (after < 0) {
      const product = this.product(batch.productId);
      throw new DomainError(
        'INSUFFICIENT_STOCK',
        `Not enough stock: ${productDisplayName(product)} batch ${batch.batchNo} has ${formatStockFull(before, product.units)}; ` +
          `this change needs ${Math.abs(m.qtyDelta)} ${plural(product.baseUnit, Math.abs(m.qtyDelta))}.`,
        { batchId: batch.id, available: before, requested: -m.qtyDelta },
      );
    }
    this.db.run(
      `INSERT INTO stock_movements (batch_id, qty_delta, type, source, reason, ref_id, op_id, user_id, created_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      [m.batchId, m.qtyDelta, m.type, ctx.actor.source, m.reason ?? '', m.refId ?? null, ctx.opId, ctx.actor.userId, ctx.at],
    );
    ctx.productIds.add(batch.productId);
    this.auditRow(ctx, {
      action: `stock.${m.type}`,
      entity: 'batch',
      entityId: batch.id,
      before: { stock: before },
      after: { stock: after, qtyDelta: m.qtyDelta, reason: m.reason ?? '', refId: m.refId ?? null },
    });
  }

  // ───────────────────────────── reads used by writers ─────────────────────────────

  product(id: number): ProductRecord {
    const r = this.db.get<{
      id: number;
      sku: string | null;
      name: string;
      strength: string;
      form: string;
      composition: string;
      manufacturer: string;
      hsn: string;
      gst_rate: number;
      base_unit: string;
      rack: string;
      barcode: string | null;
      reorder_level: number;
      active: number;
    }>('SELECT * FROM products WHERE id = ?', [id]);
    if (!r) throw new DomainError('NOT_FOUND', `Product #${id} not found`);
    const units = this.db
      .all<{ unit: Unit; factor: number }>('SELECT unit, factor FROM product_units WHERE product_id = ? ORDER BY factor', [id])
      .map((u) => ({ unit: u.unit, factor: u.factor }));
    return {
      id: r.id,
      sku: r.sku,
      name: r.name,
      strength: r.strength,
      form: r.form,
      composition: r.composition,
      manufacturer: r.manufacturer,
      hsn: r.hsn,
      gstRate: r.gst_rate,
      baseUnit: r.base_unit as Unit,
      rack: r.rack,
      barcode: r.barcode,
      reorderLevel: r.reorder_level,
      active: r.active === 1,
      units,
    };
  }

  batch(id: number): BatchRecord {
    const r = this.db.get<{
      id: number;
      product_id: number;
      batch_no: string;
      expiry: string;
      mrp_paise: number;
      purchase_rate_paise: number;
      price_unit: string;
      price_unit_factor: number;
      rack: string;
      stock: number;
    }>(
      `SELECT b.*, COALESCE(s.qty, 0) AS stock FROM batches b LEFT JOIN batch_stock s ON s.batch_id = b.id WHERE b.id = ?`,
      [id],
    );
    if (!r) throw new DomainError('NOT_FOUND', `Batch #${id} not found`);
    return {
      id: r.id,
      productId: r.product_id,
      batchNo: r.batch_no,
      expiry: r.expiry,
      mrpPaise: r.mrp_paise,
      purchaseRatePaise: r.purchase_rate_paise,
      priceUnit: r.price_unit as Unit,
      priceUnitFactor: r.price_unit_factor,
      rack: r.rack,
      stock: r.stock,
    };
  }

  productStock(productId: number): number {
    return this.db.int(
      'SELECT COALESCE(SUM(s.qty), 0) FROM batches b JOIN batch_stock s ON s.batch_id = b.id WHERE b.product_id = ?',
      [productId],
    );
  }

  /** Batches with stock, earliest expiry first (FEFO order). */
  batchesFefo(productId: number): BatchRecord[] {
    return this.db
      .all<{ id: number }>(
        `SELECT b.id FROM batches b JOIN batch_stock s ON s.batch_id = b.id
         WHERE b.product_id = ? AND s.qty > 0 ORDER BY b.expiry ASC, b.id ASC`,
        [productId],
      )
      .map((r) => this.batch(r.id));
  }

  /**
   * Earliest-expiry-first allocation across batches, skipping expired batches.
   * `taken` carries quantities already allocated by earlier lines of the same bill.
   */
  allocateFefo(productId: number, baseQty: number, taken: Map<number, number>): { batch: BatchRecord; qty: number }[] {
    const today = this.clock.now();
    const product = this.product(productId);
    let remaining = baseQty;
    let expiredStock = 0;
    const out: { batch: BatchRecord; qty: number }[] = [];
    for (const b of this.batchesFefo(productId)) {
      const free = b.stock - (taken.get(b.id) ?? 0);
      if (free <= 0) continue;
      if (isExpired(b.expiry, today)) {
        expiredStock += free;
        continue;
      }
      const q = Math.min(free, remaining);
      out.push({ batch: b, qty: q });
      remaining -= q;
      if (remaining === 0) break;
    }
    if (remaining > 0) {
      const available = baseQty - remaining;
      const name = productDisplayName(product);
      if (available === 0 && expiredStock > 0) {
        throw new DomainError('EXPIRED_STOCK_ONLY', `${name}: only expired stock is left (${expiredStock} ${plural(product.baseUnit, expiredStock)}). Expired medicine cannot be sold.`, {
          productId,
          expiredStock,
        });
      }
      throw new DomainError(
        'INSUFFICIENT_STOCK',
        `Not enough stock of ${name}: ${available} ${plural(product.baseUnit, available)} available, ${baseQty} needed.`,
        { productId, available, requested: baseQty },
      );
    }
    for (const p of out) taken.set(p.batch.id, (taken.get(p.batch.id) ?? 0) + p.qty);
    return out;
  }

  // ───────────────────────────── pricing (shared by preview + commit) ─────────────────────────────

  priceSale(rawInput: SaleInput): PricedBill {
    const input = parse(SaleInputSchema, rawInput);
    const taken = new Map<number, number>();
    const today = this.clock.now();
    const warnings: string[] = [];
    const runningStock = new Map<number, number>();

    const lines: PricedLine[] = input.lines.map((line, i) => {
      const product = this.product(line.productId);
      const { base } = qtyToBase(product.units, line.unit, line.qty);
      if (base <= 0) throw new DomainError('VALIDATION', 'Quantity must be more than zero');
      let allocation: { batch: BatchRecord; qty: number }[];
      if (line.batchId !== undefined) {
        const b = this.batch(line.batchId);
        if (b.productId !== product.id) throw new DomainError('VALIDATION', 'Chosen batch belongs to another product');
        if (isExpired(b.expiry, today)) throw new DomainError('EXPIRED_STOCK_ONLY', `Batch ${b.batchNo} is expired and cannot be sold`);
        const free = b.stock - (taken.get(b.id) ?? 0);
        if (free < base) {
          throw new DomainError('INSUFFICIENT_STOCK', `Batch ${b.batchNo} has only ${free} ${plural(product.baseUnit, free)}`, {
            available: free,
            requested: base,
          });
        }
        taken.set(b.id, (taken.get(b.id) ?? 0) + base);
        allocation = [{ batch: b, qty: base }];
      } else {
        allocation = this.allocateFefo(product.id, base, taken);
      }
      for (const a of allocation) {
        if (a.batch.expiry === localMonth(today)) {
          warnings.push(`${productDisplayName(product)} batch ${a.batch.batchNo} expires this month`);
        }
      }
      const portions: PricedPortion[] = allocation.map((a) => ({
        batchId: a.batch.id,
        batchNo: a.batch.batchNo,
        expiry: a.batch.expiry,
        baseQty: a.qty,
        mrpPaise: a.batch.mrpPaise,
        priceUnit: a.batch.priceUnit,
        priceUnitFactor: a.batch.priceUnitFactor,
        purchaseRatePaise: a.batch.purchaseRatePaise,
        grossPaise: mulDivRound(a.batch.mrpPaise, a.qty, a.batch.priceUnitFactor),
        discountPaise: 0,
        taxablePaise: 0,
        taxPaise: 0,
        amountPaise: 0,
        costPaise: mulDivRound(a.batch.purchaseRatePaise, a.qty, a.batch.priceUnitFactor),
      }));
      const gross = portions.reduce((s, p) => s + p.grossPaise, 0);
      const lineDisc = mulDivRound(gross, line.discountBp, 10_000);
      allocateProportionally(
        lineDisc,
        portions.map((p) => p.grossPaise),
      ).forEach((d, k) => {
        const portion = portions[k];
        if (portion) portion.discountPaise = d;
      });
      const before = runningStock.get(product.id) ?? this.productStock(product.id);
      runningStock.set(product.id, before - base);
      return {
        lineNo: i + 1,
        productId: product.id,
        productName: productDisplayName(product),
        unit: line.unit,
        qty: line.qty,
        baseQty: base,
        gstRate: product.gstRate,
        discountBp: line.discountBp,
        portions,
        grossPaise: gross,
        discountPaise: lineDisc,
        taxPaise: 0,
        amountPaise: 0,
        stockBefore: before,
        stockAfter: before - base,
      };
    });

    const allPortions = lines.flatMap((l) => l.portions);
    const afterLineDisc = allPortions.map((p) => p.grossPaise - p.discountPaise);
    const subtotalBeforeBillDisc = afterLineDisc.reduce((s, v) => s + v, 0);
    if (input.billDiscountPaise > subtotalBeforeBillDisc) {
      throw new DomainError('VALIDATION', 'Bill discount is larger than the bill amount');
    }
    const billDiscShares = allocateProportionally(input.billDiscountPaise, afterLineDisc);
    allPortions.forEach((p, k) => {
      p.discountPaise += billDiscShares[k] ?? 0;
      const net = p.grossPaise - p.discountPaise;
      const rate = lines.find((l) => l.portions.includes(p))?.gstRate ?? 0;
      const split = input.gstMode === 'gst' ? splitInclusive(net, rate) : { taxable: net, tax: 0 };
      p.taxablePaise = split.taxable;
      p.taxPaise = split.tax;
      p.amountPaise = net;
    });
    for (const l of lines) {
      l.discountPaise = l.portions.reduce((s, p) => s + p.discountPaise, 0);
      l.taxPaise = l.portions.reduce((s, p) => s + p.taxPaise, 0);
      l.amountPaise = l.portions.reduce((s, p) => s + p.amountPaise, 0);
    }
    const sum = (f: (p: PricedPortion) => number) => allPortions.reduce((s, p) => s + f(p), 0);
    const subtotal = sum((p) => p.amountPaise);
    const roundOff = input.roundOff ? roundOffToRupee(subtotal) : 0;
    return {
      lines,
      grossPaise: sum((p) => p.grossPaise),
      discountPaise: sum((p) => p.discountPaise),
      taxablePaise: sum((p) => p.taxablePaise),
      taxPaise: sum((p) => p.taxPaise),
      subtotalPaise: subtotal,
      roundOffPaise: roundOff,
      totalPaise: subtotal + roundOff,
      costPaise: sum((p) => p.costPaise),
      warnings: [...new Set(warnings)],
    };
  }

  // ───────────────────────────── setup, users, settings ─────────────────────────────

  ensureSystemUser(): void {
    const exists = this.db.int('SELECT COUNT(*) FROM users WHERE id = ?', [SYSTEM_USER_ID]);
    if (!exists) {
      this.db.run(
        `INSERT INTO users (id, name, role, pin_salt, pin_hash, active, created_at) VALUES (?, 'System', 'owner', '', '!', 0, ?)`,
        [SYSTEM_USER_ID, this.clock.now().toISOString()],
      );
    }
  }

  isSetUp(): boolean {
    return this.db.int("SELECT COUNT(*) FROM users WHERE id <> 'system' AND active = 1") > 0;
  }

  setup(opId: string, raw: SetupInput): { ownerId: string } {
    const input = parse(SetupInputSchema, raw);
    if (this.isSetUp()) throw new DomainError('DUPLICATE', 'This shop is already set up');
    return this.op(opId, 'setup', { userId: SYSTEM_USER_ID, source: 'manual' }, (ctx) => {
      const ownerId = crypto.randomUUID();
      const salt = randomHex(16);
      this.db.run(
        'INSERT INTO users (id, name, role, pin_salt, pin_hash, active, created_at) VALUES (?,?,?,?,?,1,?)',
        [ownerId, input.ownerName, 'owner', salt, hashPin(input.ownerPin, salt), ctx.at],
      );
      this.auditRow(ctx, { action: 'user.create', entity: 'user', entityId: ownerId, after: { name: input.ownerName, role: 'owner' } });
      const shop = { name: input.shopName, address: input.shopAddress, gstin: input.shopGstin };
      this.putSetting(ctx, 'shop', shop);
      return { result: { ownerId }, summary: `Shop set up: ${input.shopName}` };
    });
  }

  createUser(opId: string, actor: Actor, raw: UserInput): { userId: string } {
    const input = parse(UserInputSchema, raw);
    return this.op(opId, 'user_create', actor, (ctx) => {
      this.assertOwner(actor.userId);
      const id = crypto.randomUUID();
      const salt = randomHex(16);
      this.db.run('INSERT INTO users (id, name, role, pin_salt, pin_hash, active, created_at) VALUES (?,?,?,?,?,1,?)', [
        id,
        input.name,
        input.role,
        salt,
        hashPin(input.pin, salt),
        ctx.at,
      ]);
      this.auditRow(ctx, { action: 'user.create', entity: 'user', entityId: id, after: { name: input.name, role: input.role } });
      return { result: { userId: id }, summary: `Added user ${input.name} (${input.role})` };
    });
  }

  changePin(opId: string, actor: Actor, userId: string, newPin: string): void {
    parse(PinSchema, newPin);
    this.op(opId, 'user_pin', actor, (ctx) => {
      if (actor.userId !== userId) this.assertOwner(actor.userId);
      const salt = randomHex(16);
      const r = this.db.run('UPDATE users SET pin_salt = ?, pin_hash = ? WHERE id = ? AND id <> ?', [
        salt,
        hashPin(newPin, salt),
        userId,
        SYSTEM_USER_ID,
      ]);
      if (r.changes !== 1) throw new DomainError('NOT_FOUND', 'User not found');
      this.auditRow(ctx, { action: 'user.pin_change', entity: 'user', entityId: userId });
      return { result: null, summary: 'PIN changed' };
    });
  }

  /** Disable or re-enable a staff user (owner only). Disabled users cannot sign in or write. */
  setUserActive(opId: string, actor: Actor, userId: string, active: boolean): void {
    this.op(opId, 'user_pin', actor, (ctx) => {
      this.assertOwner(actor.userId);
      if (userId === actor.userId && !active) throw new DomainError('VALIDATION', 'You cannot disable yourself');
      const before = this.db.get<{ active: number; role: string }>('SELECT active, role FROM users WHERE id = ? AND id <> ?', [userId, SYSTEM_USER_ID]);
      if (!before) throw new DomainError('NOT_FOUND', 'User not found');
      if (!active && before.role === 'owner' && this.db.int("SELECT COUNT(*) FROM users WHERE role = 'owner' AND active = 1 AND id <> ?", [SYSTEM_USER_ID]) <= 1) {
        throw new DomainError('VALIDATION', 'The last owner cannot be disabled');
      }
      this.db.run('UPDATE users SET active = ? WHERE id = ?', [active ? 1 : 0, userId]);
      this.auditRow(ctx, { action: active ? 'user.enable' : 'user.disable', entity: 'user', entityId: userId, before: { active: before.active === 1 }, after: { active } });
      return { result: null, summary: `${active ? 'Enabled' : 'Disabled'} user` };
    });
  }

  verifyPin(userId: string, pin: string): boolean {
    const u = this.db.get<{ pin_salt: string; pin_hash: string; active: number }>(
      'SELECT pin_salt, pin_hash, active FROM users WHERE id = ?',
      [userId],
    );
    if (!u || !u.active || u.pin_hash === '!') return false;
    return hashPin(pin, u.pin_salt) === u.pin_hash;
  }

  private putSetting(ctx: OpCtx, key: string, value: unknown): void {
    const before = this.db.get<{ value_json: string }>('SELECT value_json FROM settings WHERE key = ?', [key]);
    this.db.run(
      `INSERT INTO settings (key, value_json, updated_at) VALUES (?,?,?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      [key, JSON.stringify(value), ctx.at],
    );
    this.auditRow(ctx, {
      action: 'setting.update',
      entity: 'setting',
      entityId: key,
      before: before ? JSON.parse(before.value_json) : null,
      after: value,
    });
  }

  setSetting(opId: string, actor: Actor, key: string, value: unknown): void {
    if (!/^[a-z0-9_.]{1,64}$/.test(key)) throw new DomainError('VALIDATION', 'Bad setting key');
    this.op(opId, 'setting', actor, (ctx) => {
      if (OWNER_SETTINGS.has(key)) this.assertOwner(actor.userId);
      this.putSetting(ctx, key, value);
      return { result: null, summary: `Setting ${key} changed` };
    });
  }

  getSetting<T>(key: string): T | undefined {
    const r = this.db.get<{ value_json: string }>('SELECT value_json FROM settings WHERE key = ?', [key]);
    return r ? (JSON.parse(r.value_json) as T) : undefined;
  }

  // ───────────────────────────── seed + products + batches ─────────────────────────────

  importSeed(opId: string, items: readonly SeedItem[], seedSha256: string): { inserted: number } {
    if (this.db.int('SELECT COUNT(*) FROM products') > 0) return { inserted: 0 };
    return this.op(opId, 'seed', { userId: SYSTEM_USER_ID, source: 'manual' }, (ctx) => {
      let inserted = 0;
      for (const it of items) {
        const p = parse(ProductInputSchema, { ...it, rack: '', reorderLevel: it.reorderLevel ?? 0 });
        validateLevels(p.units);
        const id = this.insertProduct(p, ctx.at);
        inserted++;
        ctx.productIds.add(id);
      }
      this.auditRow(ctx, {
        action: 'seed.import',
        entity: 'products',
        entityId: 'seed',
        after: { count: inserted, sha256: seedSha256 },
      });
      return { result: { inserted }, summary: `Imported ${inserted} products from the bundled list` };
    });
  }

  private insertProduct(p: z.output<typeof ProductInputSchema>, at: string): number {
    const base = baseUnitOf(p.units);
    try {
      const { lastId } = this.db.run(
        `INSERT INTO products (sku, name, strength, form, composition, manufacturer, hsn, gst_rate, base_unit, rack,
           barcode, reorder_level, active, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          p.sku ?? null,
          p.name,
          p.strength,
          p.form,
          p.composition,
          p.manufacturer,
          p.hsn,
          p.gstRate,
          base,
          p.rack,
          p.barcode || null,
          p.reorderLevel,
          p.active ? 1 : 0,
          at,
          at,
        ],
      );
      for (const u of p.units) {
        this.db.run('INSERT INTO product_units (product_id, unit, factor) VALUES (?,?,?)', [lastId, u.unit, u.factor]);
      }
      return lastId;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('UNIQUE') && msg.includes('barcode')) throw new DomainError('DUPLICATE', 'Another product already has this barcode');
      if (msg.includes('UNIQUE')) throw new DomainError('DUPLICATE', `${p.name} ${p.strength} (${p.form}) already exists`);
      throw err;
    }
  }

  upsertProduct(opId: string, actor: Actor, raw: ProductInput): { productId: number; created: boolean } {
    const p = parse(ProductInputSchema, raw);
    validateLevels(p.units);
    return this.op<{ productId: number; created: boolean }>(opId, 'product_upsert', actor, (ctx) => {
      if (p.id === undefined) {
        const id = this.insertProduct(p, ctx.at);
        ctx.productIds.add(id);
        this.auditRow(ctx, { action: 'product.create', entity: 'product', entityId: id, after: this.product(id) });
        return { result: { productId: id, created: true }, summary: `Added product ${p.name}` };
      }
      const before = this.product(p.id);
      const newBase = baseUnitOf(p.units);
      const hasStockHistory = this.db.int(
        'SELECT COUNT(*) FROM stock_movements m JOIN batches b ON b.id = m.batch_id WHERE b.product_id = ?',
        [p.id],
      );
      if (hasStockHistory && newBase !== before.baseUnit) {
        throw new DomainError('VALIDATION', `The base unit (${before.baseUnit}) cannot change once stock exists; stock is counted in it.`);
      }
      try {
        this.db.run(
          `UPDATE products SET name=?, strength=?, form=?, composition=?, manufacturer=?, hsn=?, gst_rate=?, base_unit=?,
             rack=?, barcode=?, reorder_level=?, active=?, updated_at=? WHERE id=?`,
          [
            p.name,
            p.strength,
            p.form,
            p.composition,
            p.manufacturer,
            p.hsn,
            p.gstRate,
            newBase,
            p.rack,
            p.barcode || null,
            p.reorderLevel,
            p.active ? 1 : 0,
            ctx.at,
            p.id,
          ],
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('UNIQUE')) throw new DomainError('DUPLICATE', 'Another product already has this name/strength/form or barcode');
        throw err;
      }
      this.db.run('DELETE FROM product_units WHERE product_id = ?', [p.id]);
      for (const u of p.units) {
        this.db.run('INSERT INTO product_units (product_id, unit, factor) VALUES (?,?,?)', [p.id, u.unit, u.factor]);
      }
      ctx.productIds.add(p.id);
      this.auditRow(ctx, { action: 'product.update', entity: 'product', entityId: p.id, before, after: this.product(p.id) });
      return { result: { productId: p.id, created: false }, summary: `Edited product ${p.name}` };
    });
  }

  editBatch(opId: string, actor: Actor, raw: BatchEdit): void {
    const e = parse(BatchEditSchema, raw);
    this.op(opId, 'batch_edit', actor, (ctx) => {
      const before = this.batch(e.batchId);
      this.db.run(
        `UPDATE batches SET expiry = COALESCE(?, expiry), mrp_paise = COALESCE(?, mrp_paise),
           purchase_rate_paise = COALESCE(?, purchase_rate_paise), rack = COALESCE(?, rack) WHERE id = ?`,
        [e.expiry ?? null, e.mrpPaise ?? null, e.purchaseRatePaise ?? null, e.rack ?? null, e.batchId],
      );
      const after = this.batch(e.batchId);
      ctx.productIds.add(before.productId);
      this.auditRow(ctx, { action: 'batch.update', entity: 'batch', entityId: e.batchId, before, after });
      return { result: null, summary: `Edited batch ${before.batchNo}` };
    });
  }

  private findOrCreateBatch(
    ctx: OpCtx,
    product: ProductRecord,
    row: { batchNo: string; expiry: string; mrpPaise: number; ratePaise: number; unit: Unit; factor: number; rack?: string | undefined },
  ): BatchRecord {
    const batchNo = row.batchNo.trim().toUpperCase();
    const existing = this.db.get<{ id: number }>('SELECT id FROM batches WHERE product_id = ? AND batch_no = ?', [product.id, batchNo]);
    if (existing) {
      const b = this.batch(existing.id);
      const sameMrpPerBase = b.mrpPaise * row.factor === row.mrpPaise * b.priceUnitFactor;
      if (b.expiry !== row.expiry || !sameMrpPerBase) {
        throw new DomainError(
          'BATCH_CONFLICT',
          `Batch ${batchNo} of ${productDisplayName(product)} already exists with expiry ${b.expiry} and MRP ${b.mrpPaise} paise per ${b.priceUnit}. ` +
            'Check the invoice, or edit the existing batch first.',
          { batchId: b.id },
        );
      }
      return b;
    }
    const { lastId } = this.db.run(
      `INSERT INTO batches (product_id, batch_no, expiry, mrp_paise, purchase_rate_paise, price_unit, price_unit_factor, rack, created_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      [product.id, batchNo, row.expiry, row.mrpPaise, row.ratePaise, row.unit, row.factor, row.rack ?? product.rack, ctx.at],
    );
    this.auditRow(ctx, { action: 'batch.create', entity: 'batch', entityId: lastId, after: this.batch(lastId) });
    return this.batch(lastId);
  }

  private findOrCreateSupplier(ctx: OpCtx, name: string, gstin?: string): number {
    const s = this.db.get<{ id: number }>('SELECT id FROM suppliers WHERE lower(name) = lower(?)', [name.trim()]);
    if (s) return s.id;
    const { lastId } = this.db.run('INSERT INTO suppliers (name, gstin, created_at) VALUES (?,?,?)', [name.trim(), gstin ?? '', ctx.at]);
    this.auditRow(ctx, { action: 'supplier.create', entity: 'supplier', entityId: lastId, after: { name, gstin: gstin ?? '' } });
    return lastId;
  }

  private findOrCreateCustomer(ctx: OpCtx, c: { id?: number | undefined; name: string; phone: string }): number | null {
    if (c.id !== undefined) {
      if (!this.db.int('SELECT COUNT(*) FROM customers WHERE id = ?', [c.id])) throw new DomainError('NOT_FOUND', 'Customer not found');
      return c.id;
    }
    if (!c.name.trim()) return null;
    const existing = this.db.get<{ id: number }>('SELECT id FROM customers WHERE lower(name) = lower(?) AND phone = ?', [c.name.trim(), c.phone]);
    if (existing) return existing.id;
    const { lastId } = this.db.run('INSERT INTO customers (name, phone, created_at, updated_at) VALUES (?,?,?,?)', [
      c.name.trim(),
      c.phone,
      ctx.at,
      ctx.at,
    ]);
    this.auditRow(ctx, { action: 'customer.create', entity: 'customer', entityId: lastId, after: { name: c.name, phone: c.phone } });
    return lastId;
  }

  upsertCustomer(opId: string, actor: Actor, raw: CustomerInput): { customerId: number } {
    const c = parse(CustomerInputSchema, raw);
    return this.op(opId, 'customer_upsert', actor, (ctx) => {
      if (c.id === undefined) {
        const id = this.findOrCreateCustomer(ctx, { name: c.name, phone: c.phone });
        return { result: { customerId: id as number }, summary: `Customer ${c.name}` };
      }
      const before = this.db.get('SELECT name, phone FROM customers WHERE id = ?', [c.id]);
      if (!before) throw new DomainError('NOT_FOUND', 'Customer not found');
      this.db.run('UPDATE customers SET name = ?, phone = ?, updated_at = ? WHERE id = ?', [c.name, c.phone, ctx.at, c.id]);
      this.auditRow(ctx, { action: 'customer.update', entity: 'customer', entityId: c.id, before, after: { name: c.name, phone: c.phone } });
      return { result: { customerId: c.id }, summary: `Edited customer ${c.name}` };
    });
  }

  // ───────────────────────────── stock writes ─────────────────────────────

  receivePurchase(opId: string, actor: Actor, raw: PurchaseInput): { purchaseId: number; totalPaise: number; batchIds: number[] } {
    const input = parse(PurchaseInputSchema, raw);
    return this.op(opId, 'purchase', actor, (ctx) => {
      const today = this.clock.now();
      const supplierId = this.findOrCreateSupplier(ctx, input.supplierName, input.supplierGstin);
      const dup = this.db.get<{ id: number }>(
        `SELECT p.id FROM purchases p WHERE p.supplier_id = ? AND lower(p.invoice_no) = lower(?)
           AND NOT EXISTS (SELECT 1 FROM operations u WHERE u.kind = 'undo' AND u.target_op_id = p.op_id)`,
        [supplierId, input.invoiceNo],
      );
      if (dup) throw new DomainError('DUPLICATE', `Invoice ${input.invoiceNo} from ${input.supplierName} is already entered`);

      const rows = input.rows.map((r) => {
        const product = this.product(r.productId);
        const level = resolveUnit(product.units, r.unit);
        if (!level) throw new DomainError('UNIT_NOT_AVAILABLE', `${productDisplayName(product)} has no unit "${r.unit}"`);
        if (isExpired(r.expiry, today)) {
          throw new DomainError('VALIDATION', `${productDisplayName(product)} batch ${r.batchNo} is already expired (${r.expiry})`);
        }
        const { taxable, tax, amount } = purchaseRowAmounts(r);
        return { r, product, level, baseQty: (r.qty + r.freeQty) * level.factor, taxable, tax, amount };
      });
      const taxable = rows.reduce((s, x) => s + x.taxable, 0);
      const tax = rows.reduce((s, x) => s + x.tax, 0);
      const total = taxable + tax;
      if (input.invoiceTotalPaise !== undefined && Math.abs(input.invoiceTotalPaise - total) > INVOICE_TOTAL_TOLERANCE_PAISE) {
        throw new DomainError(
          'VALIDATION',
          `Rows add up to ${total} paise but the invoice total is ${input.invoiceTotalPaise} paise (more than ₹1 apart)`,
          { computed: total, printed: input.invoiceTotalPaise },
        );
      }
      const { lastId: purchaseId } = this.db.run(
        `INSERT INTO purchases (op_id, supplier_id, invoice_no, invoice_date, taxable_paise, tax_paise, total_paise, source,
           evidence_id, user_id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        [opId, supplierId, input.invoiceNo, input.invoiceDate, taxable, tax, total, actor.source, input.evidenceId ?? null, actor.userId, ctx.at],
      );
      const batchIds: number[] = [];
      for (const x of rows) {
        const batch = this.findOrCreateBatch(ctx, x.product, {
          batchNo: x.r.batchNo,
          expiry: x.r.expiry,
          mrpPaise: x.r.mrpPaise,
          ratePaise: x.r.ratePaise,
          unit: x.level.unit,
          factor: x.level.factor,
          rack: x.r.rack,
        });
        batchIds.push(batch.id);
        this.db.run(
          `INSERT INTO purchase_items (purchase_id, product_id, batch_id, unit, qty, free_qty, base_qty, rate_paise, mrp_paise,
             discount_bp, gst_rate, taxable_paise, tax_paise, amount_paise) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [purchaseId, x.product.id, batch.id, x.level.unit, x.r.qty, x.r.freeQty, x.baseQty, x.r.ratePaise, x.r.mrpPaise, x.r.discountBp, x.r.gstRate, x.taxable, x.tax, x.amount],
        );
        this.move(ctx, { batchId: batch.id, qtyDelta: x.baseQty, type: 'purchase', refId: `purchase:${purchaseId}` });
      }
      this.auditRow(ctx, {
        action: 'purchase.create',
        entity: 'purchase',
        entityId: purchaseId,
        after: { supplier: input.supplierName, invoiceNo: input.invoiceNo, invoiceDate: input.invoiceDate, rows: rows.length, taxable, tax, total },
      });
      return {
        result: { purchaseId, totalPaise: total, batchIds },
        summary: `Purchase ${input.invoiceNo} from ${input.supplierName}: ${rows.length} item(s)`,
      };
    });
  }

  sell(opId: string, actor: Actor, raw: SaleInput): SaleResult {
    const input = parse(SaleInputSchema, raw);
    return this.op(opId, 'sale', actor, (ctx) => {
      const priced = this.priceSale(input);
      const customerId = input.customer ? this.findOrCreateCustomer(ctx, input.customer) : null;
      const customer = customerId ? this.db.get<{ name: string; phone: string }>('SELECT name, phone FROM customers WHERE id = ?', [customerId]) : undefined;
      if (input.paymentMode === 'credit' && !customerId) throw new DomainError('VALIDATION', 'Credit (udhar) needs a customer');
      const seq = this.db.int('SELECT COALESCE(MAX(seq), 0) + 1 FROM bills');
      const prefix = this.getSetting<string>('bill_prefix') ?? 'CV-';
      const billNo = `${prefix}${String(seq).padStart(5, '0')}`;
      const { lastId: billId } = this.db.run(
        `INSERT INTO bills (op_id, seq, bill_no, customer_id, customer_name, customer_phone, doctor_name, gst_mode, payment_mode,
           gross_paise, discount_paise, taxable_paise, tax_paise, round_off_paise, total_paise, cost_paise, user_id, biz_date, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          opId,
          seq,
          billNo,
          customerId,
          customer?.name ?? '',
          customer?.phone ?? '',
          input.doctorName,
          input.gstMode,
          input.paymentMode,
          priced.grossPaise,
          priced.discountPaise,
          priced.taxablePaise,
          priced.taxPaise,
          priced.roundOffPaise,
          priced.totalPaise,
          priced.costPaise,
          actor.userId,
          localDate(this.clock.now()),
          ctx.at,
        ],
      );
      const movements: { batchId: number; qtyDelta: number }[] = [];
      for (const line of priced.lines) {
        for (const p of line.portions) {
          this.db.run(
            `INSERT INTO bill_items (bill_id, line_no, product_id, batch_id, unit, line_qty_n, line_qty_d, base_qty, mrp_paise,
               price_unit_factor, gst_rate, gross_paise, discount_paise, taxable_paise, tax_paise, amount_paise, cost_paise)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            [billId, line.lineNo, line.productId, p.batchId, line.unit, line.qty.n, line.qty.d, p.baseQty, p.mrpPaise, p.priceUnitFactor, line.gstRate, p.grossPaise, p.discountPaise, p.taxablePaise, p.taxPaise, p.amountPaise, p.costPaise],
          );
          this.move(ctx, { batchId: p.batchId, qtyDelta: -p.baseQty, type: 'sale', refId: `bill:${billId}` });
          movements.push({ batchId: p.batchId, qtyDelta: -p.baseQty });
        }
      }
      if (input.paymentMode === 'credit' && customerId) {
        this.db.run(
          `INSERT INTO ledger_entries (customer_id, op_id, kind, amount_paise, mode, bill_id, note, user_id, created_at)
           VALUES (?,?,?,?,?,?,?,?,?)`,
          [customerId, opId, 'credit_sale', priced.totalPaise, 'credit', billId, billNo, actor.userId, ctx.at],
        );
        this.auditRow(ctx, { action: 'khata.credit_sale', entity: 'customer', entityId: customerId, after: { billNo, amountPaise: priced.totalPaise } });
      }
      this.auditRow(ctx, {
        action: 'bill.create',
        entity: 'bill',
        entityId: billId,
        after: {
          billNo,
          paymentMode: input.paymentMode,
          gstMode: input.gstMode,
          totalPaise: priced.totalPaise,
          lines: priced.lines.map((l) => ({ productId: l.productId, unit: l.unit, qty: l.qty, baseQty: l.baseQty, amountPaise: l.amountPaise })),
        },
      });
      return {
        result: { billId, billNo, totalPaise: priced.totalPaise, movements },
        summary: `Bill ${billNo}: ${priced.lines.length} item(s), ${priced.totalPaise} paise (${input.paymentMode})`,
      };
    });
  }

  quickSale(opId: string, actor: Actor, raw: QuickSaleInput): QuickSaleResult {
    const input = parse(QuickSaleInputSchema, raw);
    return this.op(opId, 'quick_sale', actor, (ctx) => {
      const taken = new Map<number, number>();
      const movements: { batchId: number; qtyDelta: number }[] = [];
      const lines: QuickSaleResult['lines'] = [];
      let value = 0;
      const parts: string[] = [];
      for (const l of input.lines) {
        const product = this.product(l.productId);
        const { base } = qtyToBase(product.units, l.unit, l.qty);
        for (const a of this.allocateFefo(product.id, base, taken)) {
          this.move(ctx, { batchId: a.batch.id, qtyDelta: -a.qty, type: 'quick_sale', reason: input.note, refId: `quick:${opId}` });
          movements.push({ batchId: a.batch.id, qtyDelta: -a.qty });
          value += mulDivRound(a.batch.mrpPaise, a.qty, a.batch.priceUnitFactor);
        }
        lines.push({ productId: product.id, baseQty: base, stockAfter: this.productStock(product.id) });
        const isOne = l.qty.n === 1 && l.qty.d === 1;
        parts.push(`${formatQty(l.qty)} ${plural(l.unit, isOne ? 1 : 2)} ${productDisplayName(product)}`);
      }
      return { result: { lines, valuePaise: value, movements }, summary: `Quick sale: ${parts.join(', ')}` };
    });
  }

  adjust(opId: string, actor: Actor, raw: AdjustInput): { stockAfter: number } {
    const input = parse(AdjustInputSchema, raw);
    return this.op(opId, 'adjustment', actor, (ctx) => {
      const b = this.batch(input.batchId);
      const reason = input.note ? `${input.reason}: ${input.note}` : input.reason;
      this.move(ctx, { batchId: b.id, qtyDelta: input.qtyDelta, type: 'adjustment', reason, refId: `batch:${b.id}` });
      const product = this.product(b.productId);
      return {
        result: { stockAfter: b.stock + input.qtyDelta },
        summary: `Adjusted ${productDisplayName(product)} batch ${b.batchNo} by ${input.qtyDelta} (${reason})`,
      };
    });
  }

  customerReturn(opId: string, actor: Actor, raw: CustomerReturnInput): { refundPaise: number } {
    const input = parse(CustomerReturnInputSchema, raw);
    return this.op(opId, 'customer_return', actor, (ctx) => {
      const bill = this.db.get<{ id: number; bill_no: string; customer_id: number | null; op_id: string }>(
        'SELECT id, bill_no, customer_id, op_id FROM bills WHERE id = ?',
        [input.billId],
      );
      if (!bill) throw new DomainError('NOT_FOUND', 'Bill not found');
      if (this.isUndone(bill.op_id)) throw new DomainError('NOT_UNDOABLE', `Bill ${bill.bill_no} was cancelled`);
      let refund = 0;
      for (const it of input.items) {
        const item = this.db.get<{ id: number; bill_id: number; batch_id: number; base_qty: number; amount_paise: number }>(
          'SELECT id, bill_id, batch_id, base_qty, amount_paise FROM bill_items WHERE id = ?',
          [it.billItemId],
        );
        if (!item || item.bill_id !== bill.id) throw new DomainError('VALIDATION', 'Item is not on this bill');
        const already = this.db.int(
          `SELECT COALESCE(SUM(m.qty_delta), 0) FROM stock_movements m WHERE m.ref_id = ? AND m.type = 'return'
             AND NOT EXISTS (SELECT 1 FROM operations u WHERE u.kind = 'undo' AND u.target_op_id = m.op_id)`,
          [`bill_item:${item.id}`],
        );
        if (already + it.baseQty > item.base_qty) {
          throw new DomainError('VALIDATION', `Only ${item.base_qty - already} can still be returned for this item`);
        }
        this.move(ctx, { batchId: item.batch_id, qtyDelta: it.baseQty, type: 'return', reason: `customer return ${bill.bill_no}`, refId: `bill_item:${item.id}` });
        refund += mulDivRound(item.amount_paise, it.baseQty, item.base_qty);
      }
      if (input.refundMode === 'credit_note' && bill.customer_id) {
        this.db.run(
          `INSERT INTO ledger_entries (customer_id, op_id, kind, amount_paise, mode, bill_id, note, user_id, created_at)
           VALUES (?,?,?,?,?,?,?,?,?)`,
          [bill.customer_id, opId, 'return_credit', -refund, 'credit_note', bill.id, `Return against ${bill.bill_no}`, actor.userId, ctx.at],
        );
        this.auditRow(ctx, { action: 'khata.return_credit', entity: 'customer', entityId: bill.customer_id, after: { amountPaise: -refund } });
      }
      this.auditRow(ctx, { action: 'bill.return', entity: 'bill', entityId: bill.id, after: { refundPaise: refund, mode: input.refundMode, items: input.items } });
      return { result: { refundPaise: refund }, summary: `Customer return on ${bill.bill_no}: refund ${refund} paise` };
    });
  }

  supplierReturn(opId: string, actor: Actor, raw: SupplierReturnInput): { stockAfter: number } {
    const input = parse(SupplierReturnInputSchema, raw);
    return this.op(opId, 'supplier_return', actor, (ctx) => {
      const b = this.batch(input.batchId);
      const reason = `return to supplier: ${input.reason}${input.note ? ` — ${input.note}` : ''}`;
      this.move(ctx, { batchId: b.id, qtyDelta: -input.baseQty, type: 'return', reason, refId: `batch:${b.id}` });
      return { result: { stockAfter: b.stock - input.baseQty }, summary: `Returned ${input.baseQty} of batch ${b.batchNo} to supplier` };
    });
  }

  // ───────────────────────────── undo ─────────────────────────────

  isUndone(opId: string): boolean {
    return this.db.int("SELECT COUNT(*) FROM operations WHERE kind = 'undo' AND target_op_id = ?", [opId]) > 0;
  }

  /** Most recent undoable, not-yet-undone operation by this user (for "UNDO_LAST"). */
  lastUndoable(userId: string): { id: string; kind: OpKind; summary: string; createdAt: string } | null {
    const r = this.db.get<{ id: string; kind: OpKind; summary: string; created_at: string }>(
      `SELECT o.id, o.kind, o.summary, o.created_at FROM operations o
       WHERE o.user_id = ? AND o.kind IN (${UNDOABLE_KINDS.map(() => '?').join(',')})
         AND NOT EXISTS (SELECT 1 FROM operations u WHERE u.kind = 'undo' AND u.target_op_id = o.id)
       ORDER BY o.created_at DESC, o.rowid DESC LIMIT 1`,
      [userId, ...UNDOABLE_KINDS],
    );
    return r ? { id: r.id, kind: r.kind, summary: r.summary, createdAt: r.created_at } : null;
  }

  /** Undo = write reversing movements (and reversing ledger entries). Nothing is deleted. */
  undo(opId: string, actor: Actor, raw: UndoInput): { reversed: number } {
    const input = parse(UndoInputSchema, raw);
    return this.op(opId, 'undo', actor, (ctx) => {
      const target = this.db.get<{ id: string; kind: OpKind; summary: string; user_id: string }>(
        'SELECT id, kind, summary, user_id FROM operations WHERE id = ?',
        [input.targetOpId],
      );
      if (!target) throw new DomainError('NOT_FOUND', 'Nothing to undo: operation not found');
      if (!UNDOABLE_KINDS.includes(target.kind)) throw new DomainError('NOT_UNDOABLE', `"${target.kind}" cannot be undone`);
      if (this.isUndone(target.id)) throw new DomainError('ALREADY_UNDONE', `Already undone: ${target.summary}`);
      if (target.user_id !== actor.userId) this.assertOwner(actor.userId);

      const movements = this.db.all<{ batch_id: number; qty_delta: number }>(
        'SELECT batch_id, qty_delta FROM stock_movements WHERE op_id = ? ORDER BY id',
        [target.id],
      );
      // Check everything first so the message names the real problem (e.g. stock already sold).
      const net = new Map<number, number>();
      for (const m of movements) net.set(m.batch_id, (net.get(m.batch_id) ?? 0) - m.qty_delta);
      for (const [batchId, delta] of net) {
        const b = this.batch(batchId);
        if (b.stock + delta < 0) {
          const product = this.product(b.productId);
          throw new DomainError(
            'UNDO_WOULD_GO_NEGATIVE',
            `Cannot undo "${target.summary}": batch ${b.batchNo} of ${productDisplayName(product)} now has only ` +
              `${b.stock} ${plural(product.baseUnit, b.stock)} — some of it was already sold or used. Use a stock adjustment instead.`,
            { batchId, stock: b.stock, needed: -delta },
          );
        }
      }
      for (const m of movements) {
        this.move(ctx, { batchId: m.batch_id, qtyDelta: -m.qty_delta, type: 'undo', reason: input.reason || `undo ${target.kind}`, refId: target.id });
      }
      const ledger = this.db.all<{ customer_id: number; amount_paise: number; bill_id: number | null }>(
        'SELECT customer_id, amount_paise, bill_id FROM ledger_entries WHERE op_id = ?',
        [target.id],
      );
      for (const le of ledger) {
        this.db.run(
          `INSERT INTO ledger_entries (customer_id, op_id, kind, amount_paise, mode, bill_id, note, user_id, created_at)
           VALUES (?,?,?,?,?,?,?,?,?)`,
          [le.customer_id, opId, 'reversal', -le.amount_paise, '', le.bill_id, `Undo: ${target.summary}`, actor.userId, ctx.at],
        );
        this.auditRow(ctx, { action: 'khata.reversal', entity: 'customer', entityId: le.customer_id, after: { amountPaise: -le.amount_paise } });
      }
      this.auditRow(ctx, {
        action: 'operation.undo',
        entity: 'operation',
        entityId: target.id,
        before: { kind: target.kind, summary: target.summary },
        after: { reversedMovements: movements.length, reason: input.reason },
      });
      return {
        result: { reversed: movements.length },
        summary: `Undo: ${target.summary}`,
        targetOpId: target.id,
      };
    });
  }

  // ───────────────────────────── khata ─────────────────────────────

  customerBalance(customerId: number): number {
    return this.db.int('SELECT COALESCE(SUM(amount_paise), 0) FROM ledger_entries WHERE customer_id = ?', [customerId]);
  }

  recordPayment(opId: string, actor: Actor, raw: PaymentInput): { balancePaise: number } {
    const input = parse(PaymentInputSchema, raw);
    return this.op(opId, 'payment', actor, (ctx) => {
      if (!this.db.int('SELECT COUNT(*) FROM customers WHERE id = ?', [input.customerId])) throw new DomainError('NOT_FOUND', 'Customer not found');
      const before = this.customerBalance(input.customerId);
      this.db.run(
        `INSERT INTO ledger_entries (customer_id, op_id, kind, amount_paise, mode, note, user_id, created_at) VALUES (?,?,?,?,?,?,?,?)`,
        [input.customerId, opId, 'payment', -input.amountPaise, input.mode, input.note, actor.userId, ctx.at],
      );
      const after = before - input.amountPaise;
      this.auditRow(ctx, {
        action: 'khata.payment',
        entity: 'customer',
        entityId: input.customerId,
        before: { balancePaise: before },
        after: { balancePaise: after, amountPaise: input.amountPaise, mode: input.mode },
      });
      return { result: { balancePaise: after }, summary: `Payment ${input.amountPaise} paise (${input.mode})` };
    });
  }

  // ───────────────────────────── aliases + evidence ─────────────────────────────

  setAlias(opId: string, actor: Actor, raw: AliasInput, normalisedPhrase: string): void {
    const input = parse(AliasInputSchema, raw);
    if (!normalisedPhrase) throw new DomainError('VALIDATION', 'Alias phrase is empty after normalising');
    this.op(opId, 'alias', actor, (ctx) => {
      this.product(input.productId);
      const before = this.db.get<{ product_id: number }>('SELECT product_id FROM aliases WHERE phrase = ?', [normalisedPhrase]);
      this.db.run(
        `INSERT INTO aliases (phrase, product_id, created_by, created_at, updated_at) VALUES (?,?,?,?,?)
         ON CONFLICT(phrase) DO UPDATE SET product_id = excluded.product_id, updated_at = excluded.updated_at`,
        [normalisedPhrase, input.productId, actor.userId, ctx.at, ctx.at],
      );
      ctx.productIds.add(input.productId);
      this.auditRow(ctx, {
        action: 'alias.set',
        entity: 'alias',
        entityId: normalisedPhrase,
        before: before ? { productId: before.product_id } : null,
        after: { productId: input.productId, heard: input.phrase },
      });
      return { result: null, summary: `Taught "${input.phrase}"` };
    });
  }

  deleteAlias(opId: string, actor: Actor, phrase: string): void {
    this.op(opId, 'alias_delete', actor, (ctx) => {
      const before = this.db.get<{ product_id: number }>('SELECT product_id FROM aliases WHERE phrase = ?', [phrase]);
      if (!before) throw new DomainError('NOT_FOUND', 'Alias not found');
      this.db.run('DELETE FROM aliases WHERE phrase = ?', [phrase]);
      this.auditRow(ctx, { action: 'alias.delete', entity: 'alias', entityId: phrase, before: { productId: before.product_id } });
      return { result: null, summary: `Removed alias "${phrase}"` };
    });
  }

  addEvidence(opId: string, actor: Actor, e: { kind: 'invoice_image' | 'audio' | 'other'; mime: string; bytes: Uint8Array; meta?: unknown }): { evidenceId: number; sha256: string } {
    if (e.bytes.byteLength > 8 * 1024 * 1024) throw new DomainError('VALIDATION', 'Evidence file is larger than 8 MB');
    return this.op(opId, 'evidence', actor, (ctx) => {
      const digest = sha256Hex(e.bytes);
      const { lastId } = this.db.run('INSERT INTO evidence (kind, mime, sha256, bytes, meta_json, created_at) VALUES (?,?,?,?,?,?)', [
        e.kind,
        e.mime,
        digest,
        e.bytes,
        JSON.stringify(e.meta ?? {}),
        ctx.at,
      ]);
      this.auditRow(ctx, { action: 'evidence.add', entity: 'evidence', entityId: lastId, after: { kind: e.kind, mime: e.mime, sha256: digest, bytes: e.bytes.byteLength } });
      return { result: { evidenceId: lastId, sha256: digest }, summary: `Stored ${e.kind}` };
    });
  }

  // ───────────────────────────── integrity ─────────────────────────────

  /** batch_stock must equal SUM(stock_movements.qty_delta) for every batch. */
  verifyStockCache(): { ok: boolean; mismatches: { batchId: number; cached: number; summed: number }[] } {
    const mismatches = this.db.all<{ batchId: number; cached: number; summed: number }>(
      `SELECT b.id AS batchId, COALESCE(s.qty, 0) AS cached, COALESCE(m.summed, 0) AS summed
       FROM batches b
       LEFT JOIN batch_stock s ON s.batch_id = b.id
       LEFT JOIN (SELECT batch_id, SUM(qty_delta) AS summed FROM stock_movements GROUP BY batch_id) m ON m.batch_id = b.id
       WHERE COALESCE(s.qty, 0) <> COALESCE(m.summed, 0)`,
    );
    return { ok: mismatches.length === 0, mismatches };
  }
}

export interface SeedItem {
  sku: string;
  name: string;
  strength: string;
  form: string;
  composition: string;
  manufacturer: string;
  hsn: string;
  gstRate: number;
  units: UnitLevel[];
  reorderLevel?: number;
}

function mapSqliteError(err: unknown): unknown {
  if (err instanceof DomainError) return err;
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('CHECK constraint failed') && msg.includes('qty >= 0')) {
    return new DomainError('INSUFFICIENT_STOCK', 'Stock cannot go below zero');
  }
  if (msg.includes('append-only')) return new DomainError('INTERNAL', 'Refused: history records cannot be changed');
  if (msg.includes('FOREIGN KEY constraint failed')) return new DomainError('VALIDATION', 'Refers to a record that does not exist');
  if (/SQLITE_FULL|disk is full|QuotaExceeded/i.test(msg)) {
    return new DomainError('STORAGE', 'Device storage is full. Nothing was saved. Free some space, then try again.');
  }
  if (/SQLITE_IOERR|disk I\/O error/i.test(msg)) {
    return new DomainError('STORAGE', 'The database file could not be written. Nothing was saved. Reload the app and try again.');
  }
  return err;
}

export type { Source };
