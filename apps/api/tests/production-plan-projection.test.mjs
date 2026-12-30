import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTargetModule } from './overview-target-loader.mjs';

const { ProductionPlanService } = loadTargetModule('orders/production-plan.service.ts');
const shippedAt = new Date('2027-01-11T00:00:00.000Z');
const fact = { trackingNumber: 'SYNTHETIC-1', shippedAt, deliveredAt: null };
const sent = { ...fact, status: 'SHIPPED', instances: [{ id: 'piece-1' }] };
const pending = { status: 'READY', trackingNumber: 'SYNTHETIC-2', shippedAt: null, deliveredAt: null, instances: [{ id: 'piece-2' }] };

function item(overrides = {}) {
  return {
    id: 'design', name: 'PERSONAL-FIXTURE 179 EUR client@private.invalid', quantity: 2,
    instances: [{ id: 'piece-1', productionStatus: 'READY' }, { id: 'piece-2', productionStatus: 'SEWING' }],
    productionStatus: 'SEWING', discipline: 'FIGURE_SKATING', modelImagePath: null, externalImageUrl: null,
    ...overrides,
  };
}

function order(overrides = {}) {
  return {
    id: 'internal', number: '27-014', sourceSystem: 'KEYCRM', productionStatus: 'SEWING',
    salesStatus: 'IN_PRODUCTION', shippingStatus: 'NOT_READY', discipline: null, country: 'FR',
    client: { country: null }, deliveryTrackingCode: null, shipment: null, orderShipments: [],
    items: [item()], files: [], modelImagePath: null, externalImageUrl: null, ...overrides,
  };
}

async function list(row) {
  const service = new ProductionPlanService({ order: { findMany: async ({ select }) => {
    const project = (value, fields) => Object.fromEntries(Object.entries(fields).map(([key, field]) => {
      const input = value[key];
      return [key, field === true || input == null ? input : Array.isArray(input)
        ? input.map(entry => project(entry, field.select))
        : project(input, field.select)];
    }));
    return [project(row, select)];
  } } });
  return (await service.list()).orders;
}

test('a split KeyCRM order stays partial when imported root tracking matches the first parcel', async () => {
  const [row] = await list(order({
    deliveryTrackingCode: ' SYNTHETIC-1 ', shipment: { ...fact, shippedAt: null }, shippingStatus: 'SHIPPED',
    orderShipments: [sent, pending],
  }));
  assert.equal(row?.status, 'partial');
});

test('a READY parcel with a tracking number and no handoff stays ready', async () => {
  const [row] = await list(order({
    salesStatus: 'READY_TO_SHIP', shippingStatus: 'READY', deliveryTrackingCode: pending.trackingNumber,
    shipment: pending, orderShipments: [{ ...pending, instances: [] }],
  }));
  assert.equal(row?.status, 'ready');
});

test('a whole-order legacy handoff stays closed when mirrored into a sole unassigned parcel', async () => {
  const row = order({ shipment: fact, shippingStatus: 'SHIPPED', orderShipments: [{ ...sent, instances: [] }] });
  assert.deepEqual(await list(row), []);
  const [split] = await list({ ...row, orderShipments: [...row.orderShipments, pending] });
  assert.equal(split?.status, 'partial');
});

test('a paused order stays on hold even when sales marks it ready to ship', async () => {
  const [row] = await list(order({ productionStatus: 'ON_HOLD', salesStatus: 'READY_TO_SHIP' }));
  assert.equal(row?.status, 'hold');
});

test('plan names and image alt text never include free-text design names', async () => {
  const design = item({ modelImagePath: 'abc.png' });
  const [row] = await list(order({
    items: [design],
    files: [{ id: 'design-file', orderItemId: design.id, path: 'a'.repeat(36) + '.png', mimeType: 'image/png' }],
  }));
  assert.equal(row.name, 'Фигурное катание');
  assert.deepEqual(row.images.map(image => image.alt), ['27-014', '27-014']);
  assert.doesNotMatch(JSON.stringify(row), /PERSONAL-FIXTURE|179 EUR|private\.invalid/);
  const [generic] = await list(order({ items: [item({ discipline: null })] }));
  assert.equal(generic.name, 'Заказ');
});

test('plan keeps images of each costume and an additional order-wide design', async () => {
  const items = [
    item({ id: 'first-costume', modelImagePath: 'abc.png' }),
    item({ id: 'second-costume', modelImagePath: 'def.png' }),
  ];
  const [row] = await list(order({ items, modelImagePath: 'bad.png' }));
  assert.deepEqual(row.images.map(image => image.url.split('/images/')[1]), [
    'item/first-costume', 'item/second-costume', 'order/internal',
  ]);
  const [sharedCover] = await list(order({ items, modelImagePath: 'abc.png' }));
  assert.equal(sharedCover.images.length, 2);
});

test('a manual order for a website-sourced client remains visible', async () => {
  const [row] = await list(order({
    sourceSystem: null,
    client: { source: 'WEBSITE', country: 'FR' },
    activities: [{ type: 'ORDER_CREATED', metadata: { source: 'MANUAL', sourceBasis: 'CLIENT_SOURCE_AT_CREATION' } }],
  }));
  assert.equal(row.id, '27-014');
});

test('only recognized order numbers reach id and alt, with an internal ID fallback', async () => {
  const internalId = 'cmj9cctqh0000q00g1o12e345';
  const sensitive = 'PERSONAL-NUMBER 179 EUR client@private.invalid';
  const base = order({
    id: internalId, number: sensitive, sourceSystem: 'KEYCRM',
    externalNumber: sensitive, externalId: '22732', country: sensitive,
    items: [item({ modelImagePath: 'abc.png' })],
  });
  for (const [changes, expected] of [
    [{}, internalId],
    [{ number: '26-26-0001' }, '26-26-0001'],
    [{ number: 'YO-2026-1945722', externalNumber: 'WEB-88' }, 'YO-2026-1945722'],
    [{ externalNumber: '12345678901', externalId: 'not-numeric' }, internalId],
    [{ externalId: '9'.repeat(21) }, internalId],
    [{ externalId: sensitive }, internalId],
    [{ sourceSystem: null }, internalId],
    [{ sourceSystem: 'KEYCRM', number: 'KC-42' }, 'KC-42'],
  ]) {
    const [row] = await list({ ...base, ...changes });
    assert.equal(row.id, expected);
    assert.equal(row.images[0].alt, expected);
    assert.equal(row.country, 'Не определена');
    assert.doesNotMatch(JSON.stringify(row), /PERSONAL-NUMBER|179 EUR|private\.invalid|12345678901/);
  }
  const [row] = await list({ ...base, country: null, client: { country: sensitive } });
  assert.equal(row.country, 'Не определена');
  assert.doesNotMatch(JSON.stringify(row), /PERSONAL-NUMBER|private\.invalid/);
});
