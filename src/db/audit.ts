import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import type { Source } from '../domain/schemas.ts';
import type { SqlDb } from './sql.ts';

export const GENESIS_HASH = '0'.repeat(64);

export interface AuditEntryInput {
  userId: string;
  action: string;
  entity: string;
  entityId: string | number;
  before?: unknown;
  after?: unknown;
  source: Source;
  transcript?: string | null;
  /** 0..1 — stored as integer per-mille so the hash input never contains a float. */
  confidence?: number | null;
  evidenceRef?: string | null;
  opId?: string | null;
}

export interface AuditRow {
  id: number;
  prev_hash: string;
  hash: string;
  user_id: string;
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
}

export const sha256Hex = (s: string | Uint8Array): string =>
  bytesToHex(sha256(typeof s === 'string' ? utf8ToBytes(s) : s));

/** Deterministic JSON: sorted object keys, bigint as string, undefined dropped. */
export function stableStringify(value: unknown): string {
  return JSON.stringify(normalise(value));
  function normalise(v: unknown): unknown {
    if (v === null || v === undefined) return v ?? null;
    if (typeof v === 'bigint') return v.toString();
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) throw new Error('Non-finite number in audit payload');
      return v;
    }
    if (Array.isArray(v)) return v.map(normalise);
    if (v instanceof Uint8Array) return { bytes: v.byteLength };
    if (typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(v as object).sort()) {
        const x = (v as Record<string, unknown>)[k];
        if (x !== undefined) out[k] = normalise(x);
      }
      return out;
    }
    return v;
  }
}

/** The exact byte sequence that is hashed for a row (everything except prev_hash/hash). */
export function auditPayload(r: Omit<AuditRow, 'hash' | 'prev_hash'>): string {
  return JSON.stringify([
    r.id,
    r.user_id,
    r.action,
    r.entity,
    r.entity_id,
    r.before_json,
    r.after_json,
    r.source,
    r.transcript,
    r.confidence,
    r.evidence_ref,
    r.op_id,
    r.created_at,
  ]);
}

/** hash = SHA-256(prev_hash + "\n" + row) */
export const computeAuditHash = (prevHash: string, payload: string): string => sha256Hex(`${prevHash}\n${payload}`);

export type ChainVerification =
  | { ok: true; count: number; headHash: string }
  | { ok: false; count: number; brokenAtId: number; reason: string };

export class AuditLog {
  private readonly db: SqlDb;

  constructor(db: SqlDb) {
    this.db = db;
  }

  /** Must run inside the same transaction as the change it describes. */
  append(e: AuditEntryInput, createdAt: string): { id: number; hash: string } {
    if (!this.db.inTransaction) throw new Error('Audit entries must be written inside a transaction');
    const last = this.db.get<{ id: number; hash: string }>('SELECT id, hash FROM audit_log ORDER BY id DESC LIMIT 1');
    const row: Omit<AuditRow, 'hash' | 'prev_hash'> = {
      id: (last?.id ?? 0) + 1,
      user_id: e.userId,
      action: e.action,
      entity: e.entity,
      entity_id: String(e.entityId),
      before_json: e.before === undefined ? null : stableStringify(e.before),
      after_json: e.after === undefined ? null : stableStringify(e.after),
      source: e.source,
      transcript: e.transcript ?? null,
      confidence:
        e.confidence === undefined || e.confidence === null ? null : Math.max(0, Math.min(1000, Math.round(e.confidence * 1000))),
      evidence_ref: e.evidenceRef ?? null,
      op_id: e.opId ?? null,
      created_at: createdAt,
    };
    const prevHash = last?.hash ?? GENESIS_HASH;
    const hash = computeAuditHash(prevHash, auditPayload(row));
    this.db.run(
      `INSERT INTO audit_log (id, prev_hash, hash, user_id, action, entity, entity_id, before_json, after_json,
         source, transcript, confidence, evidence_ref, op_id, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        row.id,
        prevHash,
        hash,
        row.user_id,
        row.action,
        row.entity,
        row.entity_id,
        row.before_json,
        row.after_json,
        row.source,
        row.transcript,
        row.confidence,
        row.evidence_ref,
        row.op_id,
        row.created_at,
      ],
    );
    return { id: row.id, hash };
  }

  head(): { count: number; hash: string } {
    const last = this.db.get<{ id: number; hash: string }>('SELECT id, hash FROM audit_log ORDER BY id DESC LIMIT 1');
    return { count: this.db.int('SELECT COUNT(*) FROM audit_log'), hash: last?.hash ?? GENESIS_HASH };
  }

  /**
   * Walk the chain from genesis: ids must be contiguous from 1, each prev_hash must equal the
   * previous row's hash, and each hash must recompute. Detects edits, deletions and re-orderings.
   * (Truncation of the newest rows is detected by comparing with a recorded head, e.g. in backups.)
   */
  verify(expectedHead?: { count: number; hash: string }): ChainVerification {
    let prev = GENESIS_HASH;
    let expectedId = 1;
    let count = 0;
    let hashAtRecordedHead = expectedHead && expectedHead.count === 0 ? GENESIS_HASH : null;
    const pageSize = 2000;
    for (;;) {
      const rows = this.db.all<AuditRow>('SELECT * FROM audit_log WHERE id >= ? ORDER BY id LIMIT ?', [expectedId, pageSize]);
      if (rows.length === 0) break;
      for (const r of rows) {
        if (r.id !== expectedId) return { ok: false, count, brokenAtId: expectedId, reason: `Row ${expectedId} is missing` };
        if (r.prev_hash !== prev) return { ok: false, count, brokenAtId: r.id, reason: 'prev_hash does not link to the previous row' };
        const recomputed = computeAuditHash(r.prev_hash, auditPayload(r));
        if (recomputed !== r.hash) return { ok: false, count, brokenAtId: r.id, reason: 'Row content does not match its hash' };
        prev = r.hash;
        expectedId++;
        count++;
        if (expectedHead && count === expectedHead.count) hashAtRecordedHead = r.hash;
      }
    }
    const total = this.db.int('SELECT COUNT(*) FROM audit_log');
    if (total !== count) return { ok: false, count, brokenAtId: expectedId, reason: 'Rows exist outside the chain' };
    if (expectedHead) {
      if (count < expectedHead.count) {
        return { ok: false, count, brokenAtId: count + 1, reason: `Chain has ${count} rows but ${expectedHead.count} were recorded (rows removed)` };
      }
      if (hashAtRecordedHead !== expectedHead.hash) {
        return { ok: false, count, brokenAtId: expectedHead.count, reason: 'Chain does not match the recorded head hash' };
      }
    }
    return { ok: true, count, headHash: prev };
  }
}
