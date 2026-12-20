import { describe, expect, it } from 'vitest';
import { isDomainError } from '../../src/domain/errors.ts';
import { openShop, uuid } from '../support/memory-host.ts';

describe('DbApi (worker entry points, in-memory host)', () => {
  it('seeds 300 medicines on first open and sets up a shop with demo stock', async () => {
    const { api, first } = await openShop();
    expect(first).toMatchObject({ isSetUp: false, productCount: 300, hasStock: false });
    const { ownerId } = api.setup(uuid(), { shopName: 'Test Medical', ownerName: 'Asha', ownerPin: '2580', loadDemoStock: true });
    const info = api.appInfo();
    expect(info.isSetUp).toBe(true);
    expect(info.hasStock).toBe(true);
    expect(info.users).toEqual([{ id: ownerId, name: 'Asha', role: 'owner' }]);
    expect(api.verifyPin(ownerId, '2580')).toBe(true);
    expect(api.verifyAudit().ok).toBe(true);
  });

  it('parses a typed command against the shop and sells exactly what the card showed', async () => {
    const { api } = await openShop();
    const { ownerId } = api.setup(uuid(), { shopName: 'Test Medical', ownerName: 'Asha', ownerPin: '2580', loadDemoStock: true });
    const r = api.parseCommand('sold 2 tablets Combiflam');
    expect(r.decision.kind).toBe('write');
    if (r.decision.kind !== 'write') return;
    const p = r.decision.options[0]!;
    expect(p.name).toMatch(/^Combiflam/);
    expect(p.baseQty).toBe(2);
    const before = api.product(p.productId).stock;
    api.quickSale(uuid(), { userId: ownerId, source: 'voice', transcript: r.text, confidence: p.score }, {
      lines: [{ productId: p.productId, unit: p.unit!, qty: p.qty! }],
    });
    expect(api.product(p.productId).stock).toBe(before - 2);
    expect(p.stockAfter).toBe(before - 2);
  });

  it('backs up, clears everything, restores, and the audit chain still verifies', async () => {
    const { api } = await openShop();
    const { ownerId } = api.setup(uuid(), { shopName: 'Test Medical', ownerName: 'Asha', ownerPin: '2580', loadDemoStock: true });
    const actor = { userId: ownerId, source: 'manual' as const };
    const head = api.appInfo().auditHead;
    const backup = await api.exportBackup(uuid(), actor, 'correct horse battery');
    expect(backup.fileName).toMatch(/^chemistvoice-Test-Medical-2026-12-19.*\.cvbackup$/);

    await api.wipeAllData(actor, 'DELETE');
    expect(api.appInfo()).toMatchObject({ isSetUp: false, hasStock: false, productCount: 300 });

    await expect(api.restoreBackup(backup.bytes, 'wrong passphrase', null)).rejects.toSatisfy((e) => isDomainError(e, 'BACKUP_WRONG_PASSPHRASE'));
    const tampered = backup.bytes.slice();
    tampered[tampered.length - 5]! ^= 0xff;
    await expect(api.restoreBackup(tampered, 'correct horse battery', null)).rejects.toSatisfy((e) => isDomainError(e));

    const restored = await api.restoreBackup(backup.bytes, 'correct horse battery', null);
    expect(restored.products).toBe(300);
    const info = api.appInfo();
    expect(info.isSetUp).toBe(true);
    expect(info.hasStock).toBe(true);
    // The restore itself is audited on top of the restored chain.
    expect(info.auditHead.count).toBeGreaterThan(head.count);
    expect(api.verifyAudit()).toMatchObject({ ok: true });
    expect(api.verifyStock().ok).toBe(true);
  });

  it('only lets the owner restore over a set-up shop', async () => {
    const { api } = await openShop();
    const { ownerId } = api.setup(uuid(), { shopName: 'Shop', ownerName: 'Asha', ownerPin: '2580' });
    const owner = { userId: ownerId, source: 'manual' as const };
    const { userId: staffId } = api.createUser(uuid(), owner, { name: 'Ravi', role: 'staff', pin: '1111' });
    const backup = await api.exportBackup(uuid(), owner, 'correct horse battery');
    await expect(api.restoreBackup(backup.bytes, 'correct horse battery', { userId: staffId, source: 'manual' })).rejects.toSatisfy((e) =>
      isDomainError(e, 'PERMISSION'),
    );
  });
});
