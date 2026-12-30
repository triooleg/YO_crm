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

test('website designs require a raster catalog path and an empty query on an approved host', async () => {
  const urls = [
    'https://www.yoleotard.com/wp-content/uploads/2027/one.jpg',
    'https://calendar.yoleotard.com/wp-content/uploads/2027/two.webp',
    'https://yoleotard.com/wp-content/uploads/three.PNG',
    'https://www.yoleotard.com/design.png',
    'https://www.yoleotard.com/wp-content/uploads/design.svg',
    'https://www.yoleotard.com/wp-content/uploads/design.png?size=small',
    'https://www.yoleotard.com/wp-content/uploads/design.png?',
    'https://cdn.yoleotard.com/wp-content/uploads/design.png',
    'https://www.yoleotard.com/wp-content/uploads/%2e%2e/design.png',
    'https://www.yoleotard.com/wp-content/uploads/sub%2fdesign.png',
  ];
  const [row] = await list(order({
    sourceSystem: 'YOLEOTARD_WEBSITE',
    items: urls.map((externalImageUrl, index) => item({ id: 'site-' + index, externalImageUrl })),
  }));
  assert.deepEqual(row.images.map(image => image.url.split('/').at(-1)), ['site-0', 'site-1', 'site-2']);
});

test('only recognized order numbers reach id and alt, with a numeric website ID or internal ID as fallback', async () => {
  const internalId = 'cmj9cctqh0000q00g1o12e345';
  const sensitive = 'PERSONAL-NUMBER 179 EUR client@private.invalid';
  const base = order({
    id: internalId, number: sensitive, sourceSystem: 'YOLEOTARD_WEBSITE',
    externalNumber: sensitive, externalId: '22732', country: sensitive,
    items: [item({ modelImagePath: 'abc.png' })],
  });
  for (const [changes, expected] of [
    [{}, 'WEB-22732'],
    [{ externalNumber: '26-26-0001' }, '26-26-0001'],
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
