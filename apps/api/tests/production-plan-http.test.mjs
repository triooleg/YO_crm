import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import sharp from 'sharp';

const require = createRequire(import.meta.url);
require('reflect-metadata');
const modules = new Map();
function loadTargetModule(relative) {
  const filename = resolve(fileURLToPath(new URL('../src/', import.meta.url)), relative);
  if (modules.has(filename)) return modules.get(filename).exports;
  const mod = { exports: {} };
  modules.set(filename, mod);
  const result = ts.transpileModule(readFileSync(filename, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
    experimentalDecorators: true, emitDecoratorMetadata: true,
  } });
  const localRequire = name => {
    if (!name.startsWith('.')) return require(name);
    const typeScript = resolve(dirname(filename), name + '.ts');
    return existsSync(typeScript) ? loadTargetModule(typeScript) : createRequire(filename)(name);
  };
  new Function('require', 'module', 'exports', result.outputText)(localRequire, mod, mod.exports);
  return mod.exports;
}
const { Module, UnauthorizedException } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const { AuthService } = loadTargetModule('auth/auth.service.ts');
const { SessionGuard } = loadTargetModule('auth/session.guard.ts');
const { RolesGuard } = loadTargetModule('auth/roles.guard.ts');
const { PrismaService } = loadTargetModule('prisma.service.ts');
const { ProductionPlanController } = loadTargetModule('orders/production-plan.controller.ts');
const { ProductionPlanService } = loadTargetModule('orders/production-plan.service.ts');
const { ProductionPlanAccessService, ProductionPlanAccessGuard } = loadTargetModule('orders/production-plan-access.ts');

const roles = ['OWNER', 'ADMIN', 'MANAGER', 'PRODUCTION', 'VIEWER'];
const basePath = '/api/production-plan';
const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#aa00cc' } })
  .withExif({ IFD0: { ImageDescription: 'internal-only-test-metadata' } })
  .png().toBuffer();
const slot = { endsAt: new Date('2027-01-12T00:00:00Z') };

function order(id, overrides) {
  return {
    id, number: id, type: 'CUSTOM_ORDER', archivedAt: null, sourceSystem: null, externalNumber: null, externalId: null,
    salesStatus: 'ORDER_CONFIRMED', salesStatusOption: null, productionStatus: 'NOT_SCHEDULED', shippingStatus: 'NOT_READY',
    productionSlot: null, requiredDeliveryAt: null, discipline: null, country: null, deliveryAddressSet: false,
    modelImagePath: null, externalImageUrl: null, deliveryTrackingCode: null, shipment: null, orderShipments: [],
    files: [], items: [], _count: { items: 0 }, compositionOperations: [],
    client: { country: 'Ukraine', displayName: 'PRIVATE CLIENT', email: 'private@mail.test' },
    priceMinor: 98172, buyerComment: 'PRIVATE BUYER', ...overrides,
  };
}

function item(id, overrides) {
  return {
    id, name: 'Azure Orbit', archivedAt: null, discipline: 'RHYTHMIC_GYMNASTICS', quantity: 5,
    productionStatus: 'READY', instances: [], modelImagePath: 'abc.png', externalImageUrl: null,
    ...overrides,
  };
}

// Apply the slice's Prisma filters and projection at the test boundary.
function matches(row, where = {}) {
  return Object.entries(where).every(([key, condition]) => {
    const value = row[key];
    if (key === 'OR') return condition.some(clause => matches(row, clause));
    if (condition === null || typeof condition !== 'object') return value === condition;
    if ('notIn' in condition) return !condition.notIn.includes(value);
    if ('in' in condition) return condition.in.includes(value);
    if ('is' in condition) return condition.is === null ? value === null : value != null && matches(value, condition.is);
    throw new Error('Unhandled filter: ' + key);
  });
}

function project(row, select) {
  return Object.fromEntries(Object.entries(select).map(([key, field]) => {
    assert.ok(!/minor|payment|address(line|text)|displayName|recipient|email|phone|comment|notes|measurement/i.test(key), key);
    const value = row[key];
    if (field === true || value == null) return [key, value];
    if (Array.isArray(value)) return [key, value.filter(entry => matches(entry, field.where)).map(entry => project(entry, field.select))];
    if (key === '_count') return [key, value];
    return [key, project(value, field.select)];
  }));
}

test('production plan HTTP filters inactive orders, returns fresh safe data, and scopes every design request', async t => {
  const ready = order('internal-ready', {
    number: '27-014', salesStatus: 'READY_TO_SHIP',
    productionSlot: slot, requiredDeliveryAt: new Date('2027-01-14T00:00:00Z'), country: 'FR France',
    items: [item('active-item'), item('archived-item', { archivedAt: new Date(), quantity: 99, modelImagePath: 'def.png' })],
    files: [
      { id: 'design-file', orderItemId: 'active-item', archivedAt: null, role: 'DESIGN_BACK', path: 'a'.repeat(36) + '.png', mimeType: 'image/png', noteId: null },
      { id: 'general-file', orderItemId: null, archivedAt: null, role: 'GENERAL', path: 'b'.repeat(36) + '.png', mimeType: 'image/png', noteId: null },
      { id: 'item-general-photo', orderItemId: 'active-item', archivedAt: null, role: 'GENERAL', path: 'f'.repeat(36) + '.png', mimeType: 'image/png', noteId: null },
      { id: 'document-file', orderItemId: null, archivedAt: null, role: 'GENERAL', path: 'c'.repeat(36) + '.pdf', mimeType: 'application/pdf', noteId: null },
      { id: 'note-photo', orderItemId: null, archivedAt: null, role: 'NOTE_ATTACHMENT', path: 'd'.repeat(36) + '.png', mimeType: 'image/png', noteId: 'private-note' },
      { id: 'archived-photo', orderItemId: null, archivedAt: new Date(), role: 'GENERAL', path: 'e'.repeat(36) + '.png', mimeType: 'image/png', noteId: null },
    ],
  });
  const split = order('split', {
    shippingStatus: 'SHIPPED',
    items: [item('split-item', { quantity: 2, instances: [{ id: 'sent', archivedAt: null, productionStatus: 'READY' }, { id: 'pending', archivedAt: null, productionStatus: 'SEWING' }] })],
    orderShipments: [{ archivedAt: null, status: 'SHIPPED', trackingNumber: 'PRIVATE TRACKING', shippedAt: new Date('2027-01-11'), deliveredAt: null, instances: [{ id: 'sent' }] }],
    shipment: { trackingNumber: 'PRIVATE TRACKING', shippedAt: new Date('2027-01-11'), deliveredAt: null },
  });
  const external = order('external', {
    sourceSystem: 'YOLEOTARD_WEBSITE',
    items: [
      item('external-design', { modelImagePath: null, externalImageUrl: 'https://www.yoleotard.com/wp-content/uploads/2026/12/design.png' }),
      item('unlisted-host', { modelImagePath: null, externalImageUrl: 'https://cdn.yoleotard.com/wp-content/uploads/2026/12/design.png' }),
      item('unsafe-design', { modelImagePath: null, externalImageUrl: 'https://www.yoleotard.com/wp-content/uploads/2026/12/design.png?email=example%40invalid.example&price=123' }),
      item('unlisted-path', { modelImagePath: null, externalImageUrl: 'https://www.yoleotard.com/account/private.png' }),
    ],
  });
  const rows = [
    ready, split, external, order('old-active', { createdAt: new Date('2021-01-01') }),
    order('website-type', { type: 'WEBSITE_SALE', items: [item('website-item')] }),
    order('website-legacy', {
      sourceSystem: 'KEYCRM', sourceAccount: 'test-keycrm', sourceLinkMode: 'IMPORTED', externalId: '101',
      activities: [{ type: 'KEYCRM_ORDER_IMPORTED', metadata: { keycrmOrderId: 101, sourceName: 'https://yoleotard.com/' } }],
      items: [item('legacy-item')],
    }),
    order('lost', { salesStatus: 'SHIPPED', shippingStatus: 'LOST', productionStatus: 'READY' }),
    order('returned', { salesStatus: 'DELIVERED', shippingStatus: 'RETURNED' }),
    order('archived', { archivedAt: new Date() }), order('completed', { salesStatus: 'COMPLETED' }),
    order('cancelled', { salesStatus: 'CANCELLED' }), order('cancelled-production', { productionStatus: 'CANCELLED' }),
    order('cancelled-option', { salesStatusOption: { baseStatus: 'CANCELLED' }, items: [item('cancelled-option-item')] }),
    order('reserved', {
      salesStatus: 'NEW_LEAD',
      salesStatusOption: { id: 'custom-reserved', baseStatus: 'NEW_LEAD', label: ' Зарезервировано ' },
      items: [item('reserved-item')],
    }),
    order('manual-booking', {
      salesStatus: 'NEW_LEAD',
      salesStatusOption: { id: 'manual-booking', baseStatus: 'NEW_LEAD', label: 'Бронь' },
      items: [item('booking-item')],
    }),
    order('new-order', { salesStatus: 'NEW_LEAD' }),
    order('cancelled-items', { items: [item('cancelled-item', { productionStatus: 'CANCELLED' })] }),
    order('cancelled-instances', {
      items: [item('cancelled-instances-item', { instances: [{ id: 'cancelled-piece', archivedAt: null, productionStatus: 'CANCELLED' }] })],
    }),
    order('shipped', { salesStatus: 'SHIPPED' }), order('delivered', { shippingStatus: 'DELIVERED' }),
    order('fully-covered', {
      items: [item('full-item', { quantity: 1, instances: [{ id: 'covered', archivedAt: null, productionStatus: 'READY' }] })],
      orderShipments: [{ archivedAt: null, status: 'SHIPPED', instances: [{ id: 'covered' }] }],
    }),
    order('label', { salesStatus: 'READY_TO_SHIP', shippingStatus: 'LABEL_CREATED', orderShipments: [{ archivedAt: null, status: 'LABEL_CREATED', trackingNumber: 'LABEL ONLY', instances: [{ id: 'label-instance' }] }], items: [item('label-item', { quantity: 1, instances: [{ id: 'label-instance', archivedAt: null, productionStatus: 'READY' }] })] }),
  ];
  const db = { order: {
    findMany: async ({ where, select }) => rows.filter(row => matches(row, where)).map(row => project(row, select)),
    findFirst: async ({ where, select }) => {
      const row = rows.find(candidate => matches(candidate, where));
      return row ? project(row, select) : null;
    },
  } };
  class TestModule {}
  Module({
    controllers: [ProductionPlanController],
    providers: [
      ProductionPlanService, ProductionPlanAccessService, ProductionPlanAccessGuard, SessionGuard, RolesGuard,
      { provide: PrismaService, useValue: db },
      { provide: AuthService, useValue: { userForToken: async token => {
        if (![...roles, 'ACCOUNTANT'].includes(token)) throw new UnauthorizedException();
        return { active: true, role: token };
      } } },
    ],
  })(TestModule);

  const uploads = await mkdtemp(join(tmpdir(), 'production-plan-'));
  t.after(() => rm(uploads, { recursive: true, force: true }));
  const priorUploads = process.env.UPLOADS_DIR;
  t.after(() => { if (priorUploads === undefined) delete process.env.UPLOADS_DIR; else process.env.UPLOADS_DIR = priorUploads; });
  process.env.UPLOADS_DIR = uploads;
  await mkdir(join(uploads, 'order-models'));
  await mkdir(join(uploads, 'order-files'));
  for (const name of ['abc.png', 'def.png']) await writeFile(join(uploads, 'order-models', name), png);
  for (const file of ['a', 'b', 'd', 'e', 'f']) {
    await writeFile(join(uploads, 'order-files', file.repeat(36) + '.png'), png);
  }

  const app = await NestFactory.create(TestModule, { logger: false, abortOnError: false });
  t.after(() => app.close());
  app.setGlobalPrefix('api');
  app.use(require('cookie-parser')());
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  const get = (path, role, options = {}) => fetch(base + path, {
    redirect: 'manual', headers: role ? { Cookie: 'yoleotard_crm_session=' + role } : {}, ...options,
  });

  for (const [role, expected] of [[undefined, 401], ['ACCOUNTANT', 403]]) {
    const denial = await get(basePath, role);
    assert.equal(denial.status, expected);
    assert.equal(denial.headers.get('cache-control'), 'private, no-store');
  }
  assert.equal((await get(basePath, 'OWNER', { method: 'POST' })).status, 404);
  for (const role of roles) {
    const response = await get(basePath, role);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    const payload = await response.json();
    assert.deepEqual(Object.keys(payload), ['orders']);
    assert.deepEqual(payload.orders.map(row => row.id).sort(), ['27-014', 'label', 'lost', 'new-order', 'old-active', 'returned', 'split'].sort());
    assert.deepEqual(payload.orders.map(row => Object.keys(row)), payload.orders.map(() => ['id', 'name', 'sport', 'qty', 'finish', 'ship', 'country', 'status', 'images']));
    assert.doesNotMatch(JSON.stringify(payload), /private|internal-ready.*legacy-web|www\.yoleotard/i);
  }

  const { orders } = await (await get(basePath, 'VIEWER')).json();
  const row = orders.find(candidate => candidate.id === '27-014');
  assert.deepEqual({ ...row, images: undefined }, {
    id: '27-014', name: 'Художественная гимнастика', sport: 'Художественная гимнастика', qty: 5, finish: '2027-01-12', ship: '2027-01-14',
    country: 'Франция', status: 'ready', images: undefined,
  });
  assert.equal(orders.find(candidate => candidate.id === 'old-active').ship, null);
  assert.equal(orders.find(candidate => candidate.id === 'old-active').country, 'Украина');
  assert.equal(orders.find(candidate => candidate.id === 'label').status, 'ready');
  assert.equal(orders.find(candidate => candidate.id === 'split').status, 'partial');
  assert.equal(orders.find(candidate => candidate.id === 'lost').status, 'lost');
  assert.equal(orders.find(candidate => candidate.id === 'returned').status, 'returned');
  assert.equal(row.images.length, 3);
  assert.ok(row.images.some(image => image.url.endsWith('/file/general-file')));
  for (const image of row.images) {
    assert.deepEqual(Object.keys(image), ['url', 'alt']);
    for (const [role, expected] of [[undefined, 401], ['ACCOUNTANT', 403]]) {
      const denial = await get(image.url, role);
      assert.equal(denial.status, expected);
      assert.equal(denial.headers.get('cache-control'), 'private, no-store');
    }
    const response = await get(image.url, 'VIEWER');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('content-type'), 'image/webp');
    const metadata = await sharp(Buffer.from(await response.arrayBuffer())).metadata();
    assert.equal(metadata.width, 2);
    assert.equal(metadata.exif, undefined);
  }

  const model = row.images[0].url;
  const file = row.images[1].url;
  const generalPhoto = row.images.find(image => image.url.endsWith('/file/general-file')).url;
  for (const [orderId, designId] of [
    ['cancelled-option', 'cancelled-option-item'], ['cancelled-items', 'cancelled-item'],
    ['cancelled-instances', 'cancelled-instances-item'],
    ['reserved', 'reserved-item'], ['manual-booking', 'booking-item'],
    ['website-type', 'website-item'], ['website-legacy', 'legacy-item'], ['external', 'external-design'],
  ]) {
    assert.equal((await get(basePath + '/' + orderId + '/images/item/' + designId, 'VIEWER')).status, 404);
  }
  ready.salesStatusOption = { baseStatus: 'CANCELLED' };
  assert.equal((await get(model, 'VIEWER')).status, 404);
  assert.equal((await get(file, 'VIEWER')).status, 404);
  ready.salesStatusOption = { id: 'imported-booking', baseStatus: 'NEW_LEAD', label: 'Бронирование' };
  assert.equal((await get(model, 'VIEWER')).status, 404);
  assert.equal((await get(generalPhoto, 'VIEWER')).status, 404);
  assert.ok(!(await (await get(basePath, 'VIEWER')).json()).orders.some(candidate => candidate.id === '27-014'));
  ready.salesStatusOption = { baseStatus: 'READY_TO_SHIP' };
  assert.equal((await get(model.replace('internal-ready', 'split'), 'VIEWER')).status, 404);
  assert.equal((await get(model.replace('active-item', 'archived-item'), 'VIEWER')).status, 404);
  for (const excludedFile of ['item-general-photo', 'document-file', 'note-photo', 'archived-photo']) {
    assert.equal((await get(file.replace('design-file', excludedFile), 'VIEWER')).status, 404);
  }
  await mkdir(join(uploads, 'order-models', 'fff.png'));
  ready.items[0].modelImagePath = 'fff.png';
  const nonFile = await get(model, 'VIEWER');
  assert.equal(nonFile.status, 404);
  assert.equal(nonFile.headers.get('cache-control'), 'private, no-store');
  ready.items[0].modelImagePath = 'abc.png';
  ready.productionSlot = { endsAt: new Date('2027-01-13T00:00:00Z') };
  const refreshed = await (await get(basePath, 'VIEWER')).json();
  assert.equal(refreshed.orders.find(candidate => candidate.id === '27-014').finish, '2027-01-13');
  ready.salesStatus = 'COMPLETED';
  assert.equal((await get(model, 'VIEWER')).status, 404);
  assert.equal((await get(file, 'VIEWER')).status, 404);
  assert.ok(!(await (await get(basePath, 'VIEWER')).json()).orders.some(candidate => candidate.id === '27-014'));
});
