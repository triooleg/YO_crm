import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { loadTax } from './tax-service.test.mjs';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');
const { TaxesService } = loadTax('taxes.service.ts');
const { rows } = loadTax('tax-store.ts');
const { WAGE_CATALOG } = loadTax('tax-math.ts');
const url = process.env.TAX_CORRECTION_TEST_DATABASE_URL;
if (url) {
  const parsed = new URL(url);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.pathname !== '/tax_correction_test') {
    throw new Error('TAX_CORRECTION_TEST_DATABASE_URL must point at an isolated loopback tax_correction_test database');
  }
}

test('an evidenced transition corrects the open month without changing its original records', { skip: !url, timeout: 40000 }, async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-01-03T09:00:00Z') });
  const db = new PrismaClient({ datasourceUrl: url });
  const service = new TaxesService(db, {});
  const actor = await db.user.create({ data: { email: 'tax-correction@example.test', displayName: 'Tax test', passwordHash: 'synthetic', role: 'OWNER' } });
  const month = '2027-01';
  const readPeriod = async month => (await rows(db, 'SELECT * FROM "TaxPeriod" WHERE month=$1', month))[0];
  const taxEntries = id => rows(db, 'SELECT * FROM "TaxEntry" WHERE "periodId"=$1 ORDER BY sequence', id);
  try {
    await service.publishPolicy({
      operationKey: 'initial-policy', expectedRevision: 0, effectiveFrom: '2026-05-01', group: 3,
      unifiedMode: 'PERCENT', unifiedRateBps: 500, fixedUnifiedMinor: null, militaryRateBps: 100, esvRateBps: 2200,
    }, actor);
    await service.saveSettings({ enabled: true, operationKey: 'enable-taxes', expectedRevision: 1 }, actor);
    const wageIndex = WAGE_CATALOG.findIndex(wage => wage.version === 'UA-MIN-WAGE-2027-v1');
    assert.notEqual(wageIndex, -1);
    const [wage] = WAGE_CATALOG.splice(wageIndex, 1);
    try {
      await service.catchUpMonthly();
    } finally {
      WAGE_CATALOG.splice(wageIndex, 0, wage);
    }
    const december = await readPeriod('2026-12');
    const decemberEntries = await taxEntries(december.id);
    const opening = await readPeriod(month);
    const originalEntries = await taxEntries(opening.id);
    assert.deepEqual(originalEntries.map(entry => entry.kind), ['ROOT']);
    const beforeReport = await service.report({ from: month, to: month }, actor);
    assert.equal(beforeReport.incomplete, true);
    assert.equal(beforeReport.totals.accruedMinor, 0);

    const client = await db.client.create({ data: { firstName: 'Synthetic', displayName: 'Synthetic buyer' } });
    const order = await db.order.create({ data: { number: 'TAX-CORRECTION-TEST', clientId: client.id, type: 'CUSTOM_ORDER', currency: 'UAH', priceMinor: 10000, depositRequiredMinor: 5000 } });
    const makePayment = tx => tx.payment.create({ data: { orderId: order.id, amountMinor: 10000, currency: 'UAH', method: 'BANK_TRANSFER', receivedAt: new Date() } });
    const rollback = new Error('rollback synthetic negative probes');
    const protectedPreview = await service.openMonthCorrectionPreview(actor);
    await assert.rejects(db.$transaction(async tx => {
      const scoped = new TaxesService({ $transaction: async run => run(tx) }, {});
      await makePayment(tx);
      await assert.rejects(scoped.openMonthCorrectionPreview(actor), /поступления/);
      await assert.rejects(scoped.correctOpenMonth({
        effectiveFrom: protectedPreview.effectiveFrom, expectedRevision: protectedPreview.settingsRevision,
        expectedPeriodRevision: protectedPreview.periodRevision, unifiedWageRateBps: 2000,
        evidence: 'Synthetic registration card', operationKey: 'blocked-by-uncaptured-payment',
      }, actor), /поступления/);
      throw rollback;
    }), error => error === rollback);
    await assert.rejects(db.$transaction(async tx => {
      const scoped = new TaxesService({ $transaction: async run => run(tx) }, {});
      await scoped.catchUpMonthly();
      const settled = await rows(tx,`SELECT "amountMinor", snapshot FROM "TaxEntry" WHERE "rootId"=$1 AND kind='FINALIZE'`,originalEntries[0].id);
      assert.equal(settled[0].amountMinor, 210012);
      assert.equal((await scoped.openMonthCorrectionPreview(actor)).effectiveFrom, '2027-01-01');
      throw rollback;
    }), error => error === rollback);
    await assert.rejects(db.$transaction(async tx => {
      const scoped = new TaxesService({ $transaction: async run => run(tx) }, {});
      const category = await tx.expenseCategory.create({ data: { name: 'Synthetic tax settlement' } });
      await scoped.settle({ operationKey: 'test-settlement', expectedRevision: 2, component: 'ESV',
        amountMinor: 100, categoryId: category.id, incurredAt: new Date().toISOString() }, actor);
      await assert.rejects(scoped.openMonthCorrectionPreview(actor), /уплаты|распределения/);
      throw rollback;
    }), error => error === rollback);
    await assert.rejects(db.$transaction(async tx => {
      const scoped = new TaxesService({ $transaction: async run => run(tx) }, {});
      const payment = await makePayment(tx);
      await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', order.id);
      await scoped.capturePayment(tx, payment.id, 'CREATE', actor.id);
      await assert.rejects(scoped.openMonthCorrectionPreview(actor), /поступления|начисления|корректировки/);
      throw rollback;
    }), error => error === rollback);

    const preview = await service.openMonthCorrectionPreview(actor);
    assert.equal(preview.effectiveFrom, '2027-01-01');
    const input = {
      effectiveFrom: preview.effectiveFrom, expectedRevision: preview.settingsRevision,
      expectedPeriodRevision: preview.periodRevision, unifiedWageRateBps: 2000,
      evidence: 'Synthetic official registration card confirms group 2 effective 2027-01-01.',
      operationKey: 'correct-january',
    };
    await assert.rejects(service.correctOpenMonth(input, { ...actor, role: 'ADMIN' }), /прав/);
    await assert.rejects(service.correctOpenMonth({ ...input, expectedPeriodRevision: input.expectedPeriodRevision - 1 }, actor), /изменил/);
    await assert.rejects(service.correctOpenMonth({ ...input, effectiveFrom: '2026-10-01' }, actor), /период|дат/);
    const result = await service.correctOpenMonth(input, actor);
    assert.equal(result.currentPolicy.group, 2);
    assert.equal(result.currentPolicy.effectiveFrom, input.effectiveFrom);
    assert.equal(result.currentPolicy.snapshot.correctedPeriodId, opening.id);
    assert.equal(result.currentPolicy.snapshot.priorPolicyId, opening.policyId);
    assert.equal((await service.correctOpenMonth(input, actor)).currentPolicy.id, result.currentPolicy.id);
    assert.equal(await db.auditLog.count({ where: { requestId: 'tax:correct-january' } }), 1);
    await assert.rejects(service.correctOpenMonth({ ...input, operationKey: 'second-correction', expectedRevision: result.revision }, actor));

    const updated = await readPeriod(month);
    assert.equal(updated.policyId, opening.policyId);
    assert.deepEqual(updated.snapshot, opening.snapshot);
    assert.deepEqual(await readPeriod('2026-12'), december);
    assert.deepEqual(await taxEntries(december.id), decemberEntries);
    const report = await service.report({ from: month, to: month }, actor);
    assert.equal(report.incomplete, false);
    assert.deepEqual(Object.fromEntries(Object.entries(report.components).map(([component, totals]) => [component, totals.accruedMinor])),
      { UNIFIED: 190920, MILITARY: 95460, ESV: 210012 });
    await service.catchUpMonthly();
    const entries = await taxEntries(opening.id);
    assert.deepEqual(entries.slice(0, originalEntries.length), originalEntries);
    assert.equal(entries.filter(entry => entry.kind === 'FINALIZE').length, 3);
    const esv = entries.find(entry => entry.kind === 'FINALIZE' && entry.component === 'ESV');
    assert.equal(esv.rootId, originalEntries[0].id);
    assert.equal(esv.snapshot.valuationPolicy.id, result.currentPolicy.id);
    assert.deepEqual(esv.snapshot.basis.wage, wage);

    const payment = await makePayment(db);
    await db.$transaction(async tx => {
      await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', order.id);
      await service.capturePayment(tx, payment.id, 'CREATE', actor.id);
    });
    assert.deepEqual(await taxEntries(opening.id), entries);
  } finally {
    await db.$disconnect();
  }
});
