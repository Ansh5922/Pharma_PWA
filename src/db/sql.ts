import type { BindingSpec, Database, Sqlite3Static, SqlValue } from '@sqlite.org/sqlite-wasm';
import { DomainError } from '../domain/errors.ts';

export type Row = Record<string, SqlValue>;
export type Params = BindingSpec | undefined;

/** sqlite-wasm throws "statement has no bindable parameters" for an empty array; pass undefined instead. */
const b = (p: Params): Params => (Array.isArray(p) && p.length === 0 ? undefined : p);

/**
 * Thin synchronous wrapper over the sqlite-wasm OO1 API. The same class runs in the browser
 * DB worker (OPFS-backed) and in Node unit tests (in-memory), so tests exercise production code.
 */
export class SqlDb {
  readonly raw: Database;
  private depth = 0;

  constructor(raw: Database) {
    this.raw = raw;
  }

  all<T = Row>(sql: string, params?: Params): T[] {
    return this.raw.selectObjects(sql, b(params)) as T[];
  }

  get<T = Row>(sql: string, params?: Params): T | undefined {
    return this.raw.selectObject(sql, b(params)) as T | undefined;
  }

  value<T extends SqlValue = SqlValue>(sql: string, params?: Params): T | undefined {
    return this.raw.selectValue(sql, b(params)) as T | undefined;
  }

  /** Integer scalar (COUNT/SUM); NULL → 0. Throws if SQLite hands back a non-safe integer. */
  int(sql: string, params?: Params): number {
    const v = this.raw.selectValue(sql, b(params));
    if (v === null || v === undefined) return 0;
    const n = typeof v === 'bigint' ? Number(v) : Number(v);
    if (!Number.isSafeInteger(n)) throw new DomainError('INTERNAL', `Expected an integer from: ${sql}`);
    return n;
  }

  run(sql: string, params?: Params): { changes: number; lastId: number } {
    this.raw.exec({ sql, bind: b(params) });
    return { changes: this.raw.changes(), lastId: Number(this.raw.selectValue('SELECT last_insert_rowid()')) };
  }

  exec(sql: string): void {
    this.raw.exec(sql);
  }

  /** BEGIN IMMEDIATE … COMMIT; nested calls join the outer transaction. Rolls back on throw. */
  tx<T>(fn: () => T): T {
    if (this.depth > 0) return fn();
    this.depth++;
    try {
      return this.raw.transaction('IMMEDIATE', () => fn());
    } finally {
      this.depth--;
    }
  }

  get inTransaction(): boolean {
    return this.depth > 0;
  }
}

/**
 * Load a serialized database image into an open (empty, in-memory) connection.
 * SQLite takes ownership of the copied buffer (FREEONCLOSE) and may grow it (RESIZEABLE).
 */
export function deserializeInto(sqlite3: Sqlite3Static, db: Database, bytes: Uint8Array): void {
  const p = sqlite3.wasm.allocFromTypedArray(bytes);
  const rc = sqlite3.capi.sqlite3_deserialize(
    db.pointer!,
    'main',
    p,
    bytes.byteLength,
    bytes.byteLength,
    sqlite3.capi.SQLITE_DESERIALIZE_FREEONCLOSE | sqlite3.capi.SQLITE_DESERIALIZE_RESIZEABLE,
  );
  if (rc !== 0) throw new DomainError('BACKUP_INVALID', `Database image could not be opened (SQLite code ${rc})`);
}
