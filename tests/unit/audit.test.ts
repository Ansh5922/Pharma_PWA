import { describe, expect, it } from 'vitest';
import { computeAuditHash, GENESIS_HASH, auditPayload, type AuditRow } from '../../src/db/audit.ts';
import { addTabletProduct, makeService, purchase, uuid } from './helpers.ts';

async function withHistory() {
  const ctx = await makeService();
  const pid = addTabletProduct(ctx.svc, ctx.actor);
  purchase(ctx.svc, ctx.actor, [{ productId: pid, batchNo: 'A1', expiry: '2027-06', strips: 3 }]);
  ctx.svc.quickSale(uuid(), ctx.actor, { lines: [{ productId: pid, unit: 'tablet', qty: { n: 2, d: 1 } }] });
  return ctx;
}

describe('audit hash chain', () => {
  it('links every row to the previous one from genesis', async () => {
    const { svc, db } = await withHistory();
    const rows = db.all<AuditRow>('SELECT * FROM audit_log ORDER BY id');
    expect(rows.length).toBeGreaterThan(5);
    expect(rows[0]!.prev_hash).toBe(GENESIS_HASH);
    for (let i = 1; i < rows.length; i++) expect(rows[i]!.prev_hash).toBe(rows[i - 1]!.hash);
    expect(rows[0]!.hash).toBe(computeAuditHash(GENESIS_HASH, auditPayload(rows[0]!)));
    const v = svc.audit.verify();
    expect(v.ok).toBe(true);
  });

  it('detects an edited row even if someone bypasses the append-only trigger', async () => {
    const { svc, db } = await withHistory();
    db.exec('DROP TRIGGER audit_log_no_update');
    db.run("UPDATE audit_log SET after_json = '{\"stock\":9999}' WHERE id = 3");
    const v = svc.audit.verify();
    expect(v).toMatchObject({ ok: false, brokenAtId: 3 });
  });

  it('detects a deleted row in the middle of the chain', async () => {
    const { svc, db } = await withHistory();
    db.exec('DROP TRIGGER audit_log_no_delete');
    db.run('DELETE FROM audit_log WHERE id = 2');
    expect(svc.audit.verify()).toMatchObject({ ok: false, brokenAtId: 2 });
  });

  it('detects truncation against a recorded head (as stored in backups)', async () => {
    const { svc, db } = await withHistory();
    const head = svc.audit.head();
    expect(svc.audit.verify(head).ok).toBe(true);
    db.exec('DROP TRIGGER audit_log_no_delete');
    db.run('DELETE FROM audit_log WHERE id = (SELECT MAX(id) FROM audit_log)');
    expect(svc.audit.verify().ok).toBe(true); // a chain alone cannot see a missing tail…
    expect(svc.audit.verify(head)).toMatchObject({ ok: false }); // …the recorded head can.
  });

  it('writes audit rows in the same transaction as the change (rollback drops both)', async () => {
    const { svc, actor, db } = await withHistory();
    const before = db.int('SELECT COUNT(*) FROM audit_log');
    expect(() =>
      svc.quickSale(uuid(), actor, { lines: [{ productId: 1, unit: 'tablet', qty: { n: 999, d: 1 } }] }),
    ).toThrow();
    expect(db.int('SELECT COUNT(*) FROM audit_log')).toBe(before);
  });
});
