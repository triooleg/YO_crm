import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {loadTargetModule} from './overview-target-loader.mjs';

const schema=await readFile(new URL('../../../packages/database/prisma/schema.prisma',import.meta.url),'utf8');
const service=await readFile(new URL('../src/orders/orders.service.ts',import.meta.url),'utf8');
const controller=await readFile(new URL('../src/orders/orders.controller.ts',import.meta.url),'utf8');
const {buildOrderListPage}=loadTargetModule('orders/order-list-read-model.ts');

test('new website orders persist reviewable notices and expose role-protected read endpoints',()=>{
 assert.match(schema,/websiteNoticeAt\s+DateTime\?/);assert.match(schema,/websiteReviewedAt\s+DateTime\?/);
 assert.match(controller,/@Get\("website-notifications"\)/);assert.match(controller,/@Post\(":id\/website-notification\/read"\)/);
 assert.match(service,/archivedAt:\s*null,\s*websiteNoticeAt:\s*\{\s*not:\s*null\s*\},\s*websiteReviewedAt:\s*null/);
 assert.match(service,/async reviewWebsiteNotification/);assert.match(service,/tx\.auditLog\.create/);
});

test('order KPIs and website source totals are built only from the active server query',()=>{
 assert.match(service,/const where:Prisma\.OrderWhereInput=\{ archivedAt: null/);
 const manual = {
   id:'manual', number:'1', createdAt:'2027-01-01T00:00:00Z',
   client:{displayName:'Synthetic'}, items:[], payments:[], currency:'EUR',
   priceMinor:100, depositRequiredMinor:50, salesStatus:'NEW_LEAD',
   productionStatus:'NOT_SCHEDULED', shippingStatus:'NOT_READY', orderSource:'MANUAL',
 };
 const old = {...manual, id:'website', number:'2'};
 const website = {...old, orderSource:'WEBSITE'};
 const result = buildOrderListPage([manual, old, website], {source:'WEBSITE'});
 assert.deepEqual(result.items, [website]);
 assert.equal(result.metrics.total, 1);
 assert.equal(result.sources.total, 2);
 assert.equal(result.sources.websiteCount, 1);
 assert.equal(result.sources.breakdown.find(({source}) => source === 'MANUAL').count, 1);
});
