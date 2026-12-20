import type { Sqlite3Static } from '@sqlite.org/sqlite-wasm';
import type {
  Actor,
  AdjustInput,
  AliasInput,
  BatchEdit,
  CustomerInput,
  CustomerReturnInput,
  PaymentInput,
  ProductInput,
  PurchaseInput,
  QuickSaleInput,
  SaleInput,
  SetupInput,
  SupplierReturnInput,
  UndoInput,
  UserInput,
} from '../domain/schemas.ts';
import type { Clock } from '../domain/time.ts';
import { sha256Hex } from './audit.ts';
import { backupFileName, decryptBackup, encryptBackup } from './backup-format.ts';
import { buildDemoPurchases } from './demo.ts';
import { InventoryService, productDisplayName, SYSTEM_USER_ID, type CommitEvent, type PricedBill, type PricedLine, type SeedItem } from './inventory-service.ts';
import { migrate, SCHEMA_VERSION } from './migrations.ts';
import { Queries, type AuditFilter, type ProductListRow } from './queries.ts';
import { deserializeInto, SqlDb } from './sql.ts';
import { AuditLog } from './audit.ts';
import { ProductIndex, type SearchHit } from '../nlp/product-index.ts';
import { mentionPhrase, runPipeline, type PipelineResult } from '../nlp/pipeline.ts';
import { DomainError, serializeError, type SerializedError } from '../domain/errors.ts';
import type { EntryRow } from '../domain/purchase-entry.ts';
import { matchInvoiceItem } from '../ocr/invoice-match.ts';
import { parseInvoice, type ParsedInvoice } from '../ocr/invoice-parse.ts';
import { reviewHeader, reviewRows, type ProductInfo, type ReviewHeader } from '../ocr/invoice-review.ts';
import type { OcrPage } from '../ocr/types.ts';
import { jaroWinkler } from '../nlp/similarity.ts';

/** What the hosting environment provides: the browser worker (OPFS) or Node tests (memory). */
export interface DbHost {
  sqlite3: Sqlite3Static;
  persistent: boolean;
  vfs: string;
  open(): SqlDb;
  close(db: SqlDb): void;
  /** Replace the database file with these bytes (DB must be closed). */
  replaceFile(bytes: Uint8Array): Promise<void>;
  /** Delete all database files (DB must be closed). */
  wipe(): Promise<void>;
}

export interface SeedFile {
  version: number;
  count: number;
  items: SeedItem[];
}

export interface AppInfo {
  isSetUp: boolean;
  shop: { name: string; address: string; gstin: string } | null;
  users: { id: string; name: string; role: 'owner' | 'staff' }[];
  sqliteVersion: string;
  schemaVersion: number;
  persistent: boolean;
  vfs: string;
  productCount: number;
  batchCount: number;
  movementCount: number;
  lastBackupAt: string | null;
  /** First audit entry (shop set-up), for the "no backup for 7 days" reminder. */
  firstUseAt: string | null;
  auditHead: { count: number; hash: string };
  hasStock: boolean;
}

/** Commits that change product names or aliases: the matcher index must be rebuilt. */
const REBUILD_INDEX_KINDS: ReadonlySet<CommitEvent['kind']> = new Set(['product_upsert', 'alias', 'alias_delete', 'seed']);

export interface SalePreview {
  lines: ({ ok: true; priced: PricedLine | null } | { ok: false; error: SerializedError })[];
  bill: PricedBill | null;
  /** Bill-level problem (e.g. bill discount larger than the bill). */
  error: SerializedError | null;
}

export class DbApi {
  private readonly host: DbHost;
  private readonly clock: Clock;
  private readonly seed: SeedFile;
  private readonly appVersion: string;
  private db!: SqlDb;
  private svc!: InventoryService;
  private q!: Queries;
  private index: ProductIndex | null = null;
  onChange: (e: CommitEvent | { kind: 'reset' }) => void = () => {};

  constructor(host: DbHost, clock: Clock, seed: SeedFile, appVersion: string) {
    this.host = host;
    this.clock = clock;
    this.seed = seed;
    this.appVersion = appVersion;
  }

  init(): AppInfo {
    this.db = this.host.open();
    migrate(this.db);
    this.svc = new InventoryService(this.db, this.clock);
    this.q = new Queries(this.db, this.clock);
    this.db.tx(() => this.svc.ensureSystemUser());
    if (this.db.int('SELECT COUNT(*) FROM products') === 0) {
      this.svc.importSeed(crypto.randomUUID(), this.seed.items, sha256Hex(JSON.stringify(this.seed.items)));
    }
    this.svc.onCommit((e) => {
      this.updateIndexAfter(e);
      this.onChange(e);
    });
    return this.appInfo();
  }

  /** Close the connection (tab handing the database over to another tab). */
  close(): void {
    this.host.close(this.db);
    this.index = null;
  }

  /**
   * Keep the matcher index fresh without rebuilding it after every sale: stock-only changes patch
   * the affected products; name or alias changes rebuild it on next use.
   */
  private updateIndexAfter(e: CommitEvent): void {
    if (!this.index) return;
    if (REBUILD_INDEX_KINDS.has(e.kind)) {
      this.index = null;
      return;
    }
    if (!e.productIds.length) return;
    const rows = this.q.listProducts(e.productIds).filter((p) => p.active);
    if (rows.length !== e.productIds.length || !this.index.patchRows(rows)) this.index = null;
  }

  private productIndex(): ProductIndex {
    if (!this.index) {
      this.index = new ProductIndex(this.q.listProducts().filter((p) => p.active), this.q.aliases(), this.q.salesFrequency());
    }
    return this.index;
  }

  // ───────────── reads ─────────────

  appInfo(): AppInfo {
    const shop = this.svc.getSetting<{ name: string; address: string; gstin: string }>('shop') ?? null;
    return {
      isSetUp: this.svc.isSetUp(),
      shop,
      users: this.q.users().filter((u) => u.active === 1).map((u) => ({ id: u.id, name: u.name, role: u.role })),
      sqliteVersion: this.host.sqlite3.version.libVersion,
      schemaVersion: SCHEMA_VERSION,
      persistent: this.host.persistent,
      vfs: this.host.vfs,
      productCount: this.db.int('SELECT COUNT(*) FROM products'),
      batchCount: this.db.int('SELECT COUNT(*) FROM batches'),
      movementCount: this.db.int('SELECT COUNT(*) FROM stock_movements'),
      lastBackupAt: this.svc.getSetting<string>('last_backup_at') ?? null,
      firstUseAt: this.db.value<string>('SELECT MIN(created_at) FROM audit_log') ?? null,
      auditHead: this.svc.audit.head(),
      hasStock: this.db.int('SELECT COUNT(*) FROM batch_stock WHERE qty > 0') > 0,
    };
  }

  listProducts(): ProductListRow[] {
    return this.q.listProducts();
  }

  product(id: number) {
    const p = this.svc.product(id);
    return { ...p, displayName: productDisplayName(p), stock: this.svc.productStock(id), batches: this.q.productBatches(id) };
  }

  /**
   * Price a bill exactly as `sell` will, line by line: lines that cannot be sold (not enough stock,
   * only expired stock, unit not sold, fractional base units) get their own error instead of
   * failing the whole preview. The bill totals cover the sellable lines.
   */
  previewSale(input: SaleInput): SalePreview {
    const results: SalePreview['lines'] = [];
    const ok: SaleInput['lines'] = [];
    for (const line of input.lines) {
      try {
        this.svc.priceSale({ ...input, lines: [...ok, line], billDiscountPaise: 0 });
        ok.push(line);
        results.push({ ok: true, priced: null });
      } catch (err) {
        results.push({ ok: false, error: serializeError(err) });
      }
    }
    let bill: PricedBill | null = null;
    let error: SerializedError | null = null;
    if (ok.length) {
      try {
        bill = this.svc.priceSale({ ...input, lines: ok });
      } catch (err) {
        error = serializeError(err);
      }
    }
    let k = 0;
    for (const r of results) {
      if (r.ok) {
        r.priced = bill?.lines[k] ?? null;
        k++;
      }
    }
    return { lines: results, bill, error };
  }

  bills(f: { from?: string; to?: string; text?: string; limit?: number } = {}) {
    return this.q.bills(f);
  }

  bill(id: number) {
    return this.q.bill(id);
  }

  customers(text = '') {
    return this.q.customers(text);
  }

  ledger(customerId: number) {
    return { balancePaise: this.svc.customerBalance(customerId), entries: this.q.ledger(customerId) };
  }

  suppliers() {
    return this.q.suppliers();
  }

  purchases(limit = 200) {
    return this.q.purchases(limit);
  }

  purchaseItems(purchaseId: number) {
    return this.q.purchaseItems(purchaseId);
  }

  evidence(id: number) {
    return this.q.evidence(id);
  }

  alerts(days = 90) {
    return this.q.alerts(days);
  }

  report(from: string, to: string) {
    return this.q.report(from, to);
  }

  dashboard() {
    return this.q.dashboard();
  }

  timeline(scope: { productId?: number; batchId?: number }, limit = 1000) {
    return this.q.timeline(scope, limit);
  }

  batchRecall(batchId: number) {
    return { batch: this.svc.batch(batchId), product: productDisplayName(this.svc.product(this.svc.batch(batchId).productId)), sales: this.q.batchRecall(batchId) };
  }

  audit(filter: AuditFilter, offset = 0, limit = 200) {
    return this.q.audit(filter, offset, limit);
  }

  verifyAudit() {
    const expected = this.svc.getSetting<{ count: number; hash: string }>('restored_audit_head');
    return this.svc.audit.verify(expected ?? undefined);
  }

  verifyStock() {
    return this.svc.verifyStockCache();
  }

  users() {
    return this.q.users();
  }

  verifyPin(userId: string, pin: string): boolean {
    return this.svc.verifyPin(userId, pin);
  }

  lastUndoable(userId: string) {
    return this.svc.lastUndoable(userId);
  }

  recentOperations(limit = 30) {
    return this.q.recentOperations(limit);
  }

  operation(opId: string) {
    return this.q.operation(opId) ?? null;
  }

  aliases() {
    return this.q.aliases();
  }

  getSetting(key: string): unknown {
    return this.svc.getSetting(key) ?? null;
  }

  /** Fuzzy product search (name, strength, composition, rack, barcode) for inventory and billing. */
  searchProducts(text: string, limit = 30): SearchHit[] {
    return this.productIndex().search(text, limit);
  }

  /** Products containing the named salt(s), e.g. "paracetamol". */
  byComposition(words: string[]) {
    return this.productIndex().byComposition(words);
  }

  substitutes(productId: number) {
    return this.productIndex().substitutesOf(productId);
  }

  productByBarcode(code: string): ProductListRow | null {
    const id = this.db.value<number>('SELECT id FROM products WHERE barcode = ?', [code.trim()]);
    if (id === undefined || id === null) return null;
    return this.q.listProducts().find((p) => p.id === id) ?? null;
  }

  /**
   * OCR words of an invoice photo → review header and rows (products matched against this shop's
   * catalogue, known supplier names reused). Never writes: the user reviews and presses Save.
   */
  readInvoice(page: OcrPage): { parsed: ParsedInvoice; header: ReviewHeader; rows: EntryRow[]; supplierKnown: boolean } {
    const index = this.productIndex();
    const parsed = parseInvoice(page);
    const matches = parsed.rows.map((r) => matchInvoiceItem(index, r.productText, r.pack));
    const products = new Map<number, ProductInfo>();
    for (const m of matches) {
      for (const c of m.candidates) {
        const it = index.get(c.productId);
        if (it) products.set(it.id, { id: it.id, displayName: it.row.displayName, units: it.row.units, gstRate: it.row.gstRate });
      }
    }
    const rows = reviewRows(parsed, matches, products, () => crypto.randomUUID());
    const header = reviewHeader(parsed);
    // Reuse an existing supplier's exact name (and GSTIN) when the read name is close to it.
    let supplierKnown = false;
    const key = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const known = this.q.suppliers();
    const byGstin = header.gstin ? known.find((k) => k.gstin && key(k.gstin) === key(header.gstin)) : undefined;
    const byName = known
      .map((k) => ({ k, s: jaroWinkler(key(k.name), key(header.supplier)) }))
      .filter((x) => x.s >= 0.92)
      .sort((a, b) => b.s - a.s)[0]?.k;
    const match = byGstin ?? byName;
    if (match) {
      supplierKnown = true;
      header.supplier = match.name;
      delete header.flags.supplier;
      if (match.gstin && (!header.gstin || header.flags.gstin)) {
        header.gstin = match.gstin;
        delete header.flags.gstin;
      }
    }
    return { parsed, header, rows, supplierKnown };
  }

  /** Typed or transcribed command → every pipeline stage with scores and timings. Never writes. */
  parseCommand(text: string, opts: { rung?: string; inBill?: boolean } = {}): PipelineResult {
    return runPipeline(text, this.productIndex(), opts);
  }

  // ───────────── writes ─────────────

  setup(opId: string, input: SetupInput) {
    const r = this.svc.setup(opId, input);
    if (input.loadDemoStock) this.loadDemoStock(crypto.randomUUID(), { userId: r.ownerId, source: 'manual' });
    return r;
  }

  loadDemoStock(_opId: string, actor: Actor): { invoices: number; rows: number } {
    if (this.db.int('SELECT COUNT(*) FROM purchases') > 0) throw new DomainError('DUPLICATE', 'Demo stock can only be loaded into an empty shop');
    const invoices = buildDemoPurchases(this.db, this.clock);
    let rows = 0;
    for (const inv of invoices) {
      this.svc.receivePurchase(crypto.randomUUID(), actor, inv);
      rows += inv.rows.length;
    }
    return { invoices: invoices.length, rows };
  }

  upsertProduct(opId: string, actor: Actor, input: ProductInput) {
    return this.svc.upsertProduct(opId, actor, input);
  }

  editBatch(opId: string, actor: Actor, input: BatchEdit) {
    return this.svc.editBatch(opId, actor, input);
  }

  receivePurchase(opId: string, actor: Actor, input: PurchaseInput) {
    return this.svc.receivePurchase(opId, actor, input);
  }

  sell(opId: string, actor: Actor, input: SaleInput) {
    return this.svc.sell(opId, actor, input);
  }

  quickSale(opId: string, actor: Actor, input: QuickSaleInput) {
    return this.svc.quickSale(opId, actor, input);
  }

  adjust(opId: string, actor: Actor, input: AdjustInput) {
    return this.svc.adjust(opId, actor, input);
  }

  customerReturn(opId: string, actor: Actor, input: CustomerReturnInput) {
    return this.svc.customerReturn(opId, actor, input);
  }

  supplierReturn(opId: string, actor: Actor, input: SupplierReturnInput) {
    return this.svc.supplierReturn(opId, actor, input);
  }

  undo(opId: string, actor: Actor, input: UndoInput) {
    return this.svc.undo(opId, actor, input);
  }

  recordPayment(opId: string, actor: Actor, input: PaymentInput) {
    return this.svc.recordPayment(opId, actor, input);
  }

  upsertCustomer(opId: string, actor: Actor, input: CustomerInput) {
    return this.svc.upsertCustomer(opId, actor, input);
  }

  /**
   * Saves "heard phrase → product" so the matcher checks it first next time. The key is the product
   * part of the phrase as the pipeline extracts it, so "dolo wali goli" taught here also matches
   * inside "dolo wali goli 2 patta becho".
   */
  setAlias(opId: string, actor: Actor, input: AliasInput) {
    return this.svc.setAlias(opId, actor, input, mentionPhrase(input.phrase, this.productIndex()));
  }

  deleteAlias(opId: string, actor: Actor, phrase: string) {
    return this.svc.deleteAlias(opId, actor, phrase);
  }

  addEvidence(opId: string, actor: Actor, e: { kind: 'invoice_image' | 'audio' | 'other'; mime: string; bytes: Uint8Array; meta?: unknown }) {
    return this.svc.addEvidence(opId, actor, e);
  }

  setUserActive(opId: string, actor: Actor, userId: string, active: boolean) {
    return this.svc.setUserActive(opId, actor, userId, active);
  }

  createUser(opId: string, actor: Actor, input: UserInput) {
    return this.svc.createUser(opId, actor, input);
  }

  changePin(opId: string, actor: Actor, userId: string, pin: string) {
    return this.svc.changePin(opId, actor, userId, pin);
  }

  setSetting(opId: string, actor: Actor, key: string, value: unknown) {
    return this.svc.setSetting(opId, actor, key, value);
  }

  // ───────────── backup / restore / wipe ─────────────

  async exportBackup(opId: string, actor: Actor, passphrase: string): Promise<{ bytes: Uint8Array; fileName: string; createdAt: string; auditCount: number }> {
    const createdAt = this.clock.now().toISOString();
    const head = this.svc.audit.head();
    const raw = this.host.sqlite3.capi.sqlite3_js_db_export(this.db.raw);
    const bytes = await encryptBackup(raw, { appVersion: this.appVersion, schemaVersion: SCHEMA_VERSION, auditHead: head, createdAt }, passphrase);
    this.svc.setSetting(opId, actor, 'last_backup_at', createdAt);
    const shop = this.svc.getSetting<{ name: string }>('shop');
    return { bytes, fileName: backupFileName(shop?.name ?? 'shop', createdAt), createdAt, auditCount: head.count };
  }

  /**
   * Decrypts and fully validates a backup in memory (integrity check, schema, audit chain against
   * the head recorded in the file, stock cache) before it replaces the current database.
   */
  async restoreBackup(file: Uint8Array, passphrase: string, actor: Actor | null): Promise<{ auditCount: number; products: number; createdAt: string }> {
    if (this.svc.isSetUp()) {
      if (!actor) throw new DomainError('PERMISSION', 'Switch to the owner to restore a backup');
      const role = this.db.value<string>('SELECT role FROM users WHERE id = ?', [actor.userId]);
      if (role !== 'owner') throw new DomainError('PERMISSION', 'Only the owner can restore a backup');
    }
    const { header, db: bytes } = await decryptBackup(file, passphrase);
    if (header.schemaVersion > SCHEMA_VERSION) {
      throw new DomainError('BACKUP_INVALID', 'This backup was made by a newer version of the app — update first');
    }
    const s3 = this.host.sqlite3;
    const mem = new s3.oo1.DB(':memory:', 'c');
    try {
      deserializeInto(s3, mem, bytes);
      const check = new SqlDb(mem);
      const integrity = check.value<string>('PRAGMA integrity_check');
      if (integrity !== 'ok') throw new DomainError('BACKUP_INVALID', `Backup database is damaged: ${integrity}`);
      const chain = new AuditLog(check).verify(header.auditHead);
      if (!chain.ok) throw new DomainError('BACKUP_INVALID', `Backup audit chain does not verify: ${chain.reason} (row ${chain.brokenAtId})`);
      const svc = new InventoryService(check, this.clock);
      if (!svc.verifyStockCache().ok) throw new DomainError('BACKUP_INVALID', 'Backup stock totals do not match its movements');
    } finally {
      mem.close();
    }
    this.host.close(this.db);
    await this.host.replaceFile(bytes);
    const info = this.init();
    // Record the restore in the audit chain itself, with the head it was verified against, so later
    // "Verify audit chain" runs can also detect truncation below that point.
    this.svc.setSetting(crypto.randomUUID(), { userId: SYSTEM_USER_ID, source: 'manual' }, 'restored_audit_head', header.auditHead);
    this.index = null;
    this.onChange({ kind: 'reset' });
    return { auditCount: info.auditHead.count, products: info.productCount, createdAt: header.createdAt };
  }

  async wipeAllData(actor: Actor | null, confirmText: string): Promise<{ ok: true }> {
    if (confirmText !== 'DELETE') throw new DomainError('VALIDATION', 'Type DELETE to confirm');
    if (this.svc.isSetUp()) {
      const role = actor ? this.db.value<string>('SELECT role FROM users WHERE id = ?', [actor.userId]) : undefined;
      if (role !== 'owner') throw new DomainError('PERMISSION', 'Only the owner can clear all data');
    }
    this.host.close(this.db);
    await this.host.wipe();
    this.init();
    this.index = null;
    this.onChange({ kind: 'reset' });
    return { ok: true };
  }
}
