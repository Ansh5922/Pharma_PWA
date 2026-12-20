import sqlite3InitModule, { type Sqlite3Static } from '@sqlite.org/sqlite-wasm';
import seed from '../../src/data/medicines.json' with { type: 'json' };
import { DbApi, type DbHost, type SeedFile } from '../../src/db/api.ts';
import { deserializeInto, SqlDb } from '../../src/db/sql.ts';
import { fixedClock } from '../../src/domain/time.ts';

/** Same contract as the browser worker's in-memory host: close() keeps an image, replaceFile() swaps it. */
export function memoryHost(s3: Sqlite3Static): DbHost {
  let image: Uint8Array | null = null;
  return {
    sqlite3: s3,
    persistent: false,
    vfs: 'memory',
    open: () => {
      const raw = new s3.oo1.DB(':memory:', 'c');
      if (image) deserializeInto(s3, raw, image);
      return new SqlDb(raw);
    },
    close: (db) => {
      image = s3.capi.sqlite3_js_db_export(db.raw);
      db.raw.close();
    },
    replaceFile: async (bytes) => {
      image = bytes.slice();
    },
    wipe: async () => {
      image = null;
    },
  };
}

export const uuid = () => crypto.randomUUID();

export async function openShop() {
  const s3 = await sqlite3InitModule();
  const api = new DbApi(memoryHost(s3), fixedClock('2026-12-19T06:30:00.000Z', 1000), seed as unknown as SeedFile, 'test');
  const first = api.init();
  return { api, first };
}

