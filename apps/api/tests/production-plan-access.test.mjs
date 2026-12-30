import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const require = createRequire(import.meta.url);
require('reflect-metadata');
const argon2 = require('argon2');
const { Controller, Get, Module, Post, UnauthorizedException, UseGuards } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const { json } = require('express');
const src = fileURLToPath(new URL('../src/', import.meta.url));
const modules = new Map();

function loadModule(filename) {
  if (modules.has(filename)) return modules.get(filename).exports;
  const source = readFileSync(filename, 'utf8');
  const mod = { exports: {} };
  modules.set(filename, mod);
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    esModuleInterop: true,
    experimentalDecorators: true,
    emitDecoratorMetadata: true,
  } });
  const localRequire = name => {
    const target = resolve(dirname(filename), name + '.ts');
    return name.startsWith('.') && existsSync(target) ? loadModule(target) : require(name);
  };
  new Function('require', 'module', 'exports', outputText)(localRequire, mod, mod.exports);
  return mod.exports;
}

const access = loadModule(join(src, 'orders/production-plan-access.ts'));
const { AuthService } = loadModule(join(src, 'auth/auth.service.ts'));
const { Roles } = loadModule(join(src, 'auth/roles.decorator.ts'));
const { RolesGuard } = loadModule(join(src, 'auth/roles.guard.ts'));
const { SessionGuard } = loadModule(join(src, 'auth/session.guard.ts'));
const planPath = '/api/production-plan';
const imagePath = planPath + '/order-1/images/item/design-1';
const cookieName = 'yoleotard_production_plan_access';

class TestPlanController {
  read() { return { orders: [] }; }
  image() { return { image: 'synthetic' }; }
  exportPlan() { return { crmOnly: true }; }
  update() { return { crmOnly: true }; }
}
for (const [decorator, handler] of [
  [Get(), 'read'],
  [Get(':orderId/images/:kind/:designId'), 'image'],
  [Get('export'), 'exportPlan'],
  [Post(), 'update'],
]) {
  decorator(TestPlanController.prototype, handler, Object.getOwnPropertyDescriptor(TestPlanController.prototype, handler));
}
Controller('production-plan')(TestPlanController);
Roles('PRODUCTION')(TestPlanController);
UseGuards(access.ProductionPlanAccessGuard)(TestPlanController);

async function fixture(t, configState = 'valid') {
  const directory = await mkdtemp(join(tmpdir(), 'crm-plan-access-'));
  const file = join(directory, 'access.json');
  const invite = randomBytes(32).toString('base64url');
  const password = 'Синтетический пароль';
  const config = {
    inviteSha256: createHash('sha256').update(invite).digest('hex'),
    passwordHash: await argon2.hash(password, { type: argon2.argon2id }),
    signingKey: randomBytes(32).toString('base64url'),
  };
  const restoreEnv = (name, value) => {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  };
  t.after(() => rm(directory, { recursive: true, force: true }));
  restoreEnv('PRODUCTION_PLAN_ACCESS_FILE', file);
  if (configState !== 'missing') {
    await writeFile(file, JSON.stringify(configState === 'valid' ? config : configState(config)));
  }

  // A loopback RESP counter exercises the shared limiter without connecting to a configured Redis.
  const counts = new Map();
  const redis = createServer(socket => {
    let buffer = '';
    socket.on('data', chunk => {
      buffer += chunk.toString();
      const key = buffer.match(/\r\n(auth:production-plan-[a-z]+:[a-f0-9]{64})\r\n\$\d+\r\n\d+\r\n$/)?.[1];
      if (!key) return;
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      socket.end(`:${count}\r\n`);
    });
  });
  await new Promise(resolve => redis.listen(0, '127.0.0.1', resolve));
  restoreEnv('REDIS_URL', 'redis://127.0.0.1:' + redis.address().port);
  t.after(() => new Promise(resolve => redis.close(resolve)));

  class TestModule {}
  Module({
    controllers: [access.ProductionPlanAccessController, TestPlanController],
    providers: [
      access.ProductionPlanAccessService, access.ProductionPlanAccessGuard, SessionGuard, RolesGuard,
      { provide: AuthService, useValue: { userForToken: async token => {
        if (!['PRODUCTION', 'ACCOUNTANT'].includes(token)) throw new UnauthorizedException();
        return { role: token };
      } } },
    ],
  })(TestModule);
  const app = await NestFactory.create(TestModule, { logger: false, abortOnError: false, bodyParser: false });
  t.after(() => app.close());
  app.use(planPath + '/access', access.productionPlanAccessBodyParser);
  app.use(json({ limit: '8mb' }));
  app.setGlobalPrefix('api');
  app.use(require('cookie-parser')());
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  const request = (path, { method, cookie, body, rawJson, contentType = 'application/json' } = {}) => fetch(base + path, {
    method,
    headers: {
      ...(cookie && { Cookie: cookie }),
      ...((body || rawJson) && { 'Content-Type': contentType }),
    },
    body: rawJson ?? (body && JSON.stringify(body)),
  });
  const login = (fields = {}) => request(planPath + '/access', {
    method: 'POST', body: { invite, password, ...fields },
  });
  return { request, login, config, invite, password, counts };
}

test('team sign-in remembers the device for thirty days and allows plan and image reads', async t => {
  const { request, login, config, invite, password } = await fixture(t);
  const response = await login();
  assert.equal(response.status, 204);
  assert.equal(await response.text(), '');
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const cookies = response.headers.getSetCookie();
  assert.equal(cookies.length, 1);
  const [cookie] = cookies[0].split(';');
  assert.ok(cookie.startsWith(cookieName + '='));
  assert.match(cookies[0], /; Path=\/api\/production-plan;/);
  assert.match(cookies[0], /; Max-Age=2592000;/);
  assert.match(cookies[0], /; HttpOnly; Secure; SameSite=Strict$/);
  assert.doesNotMatch(cookies[0], /; Domain=/i);
  for (const secret of [invite, password, ...Object.values(config)]) {
    assert.ok(!cookies[0].includes(secret));
  }
  for (const path of [planPath, imagePath]) {
    for (const method of ['GET', 'HEAD']) {
      const result = await request(path, { method, cookie });
      assert.equal(result.status, 200);
      assert.equal(result.headers.get('cache-control'), 'private, no-store');
      assert.deepEqual(result.headers.getSetCookie(), []);
    }
  }
});

test('opening the plan within the final week renews access on the same device', async t => {
  const { request, login } = await fixture(t);
  const [cookie] = (await login()).headers.getSetCookie()[0].split(';');
  const originalNow = Date.now;
  const start = Date.now();
  const day = 24 * 60 * 60 * 1000;
  try {
    Date.now = () => start + 25 * day;
    const head = await request(planPath, { method: 'HEAD', cookie });
    const image = await request(imagePath, { cookie });
    assert.equal(head.status, 200);
    assert.equal(image.status, 200);
    assert.deepEqual(head.headers.getSetCookie(), []);
    assert.deepEqual(image.headers.getSetCookie(), []);
    const plan = await request(planPath, { cookie });
    assert.equal(plan.status, 200);
    const [renewal] = plan.headers.getSetCookie();
    assert.match(renewal, /; Max-Age=2592000;/);
    const [renewedCookie] = renewal.split(';');
    assert.notEqual(renewedCookie, cookie);
    Date.now = () => start + 31 * day;
    assert.equal((await request(planPath, { cookie })).status, 401);
    assert.equal((await request(planPath, { cookie: renewedCookie })).status, 200);
  } finally {
    Date.now = originalNow;
  }
});

test('invalid credentials are rejected with a generic response and without a cookie', async t => {
  const { login, counts, invite, password, config } = await fixture(t);
  const wrongInvite = randomBytes(32).toString('base64url');
  const tooLong = 'я'.repeat(641);
  for (const fields of [{ invite: wrongInvite }, { invite: null }, { password: tooLong }]) {
    const result = await login(fields);
    assert.equal(result.status, 401);
    assert.equal(result.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(result.headers.getSetCookie(), []);
    assert.deepEqual(await result.json(), { message: 'Unauthorized', statusCode: 401 });
  }
  assert.equal(counts.size, 0);
  const wrongPassword = 'synthetic wrong password';
  const result = await login({ password: wrongPassword });
  assert.equal(result.status, 401);
  assert.equal(result.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(result.headers.getSetCookie(), []);
  const body = await result.text();
  for (const secret of [invite, password, wrongPassword, ...Object.values(config)]) {
    assert.ok(!body.includes(secret));
  }
  assert.deepEqual([...counts.values()], [1, 1]);
});

test('non-JSON, malformed and oversized bodies are rejected without echoing sensitive input', async t => {
  const { request, counts } = await fixture(t);
  const marker = 'ABCDE';
  for (const [rawJson, status, contentType] of [
    ['{"password":' + marker + '}', 400],
    [JSON.stringify({ password: marker.repeat(2000) }), 413],
    ['password=' + marker, 401, 'application/x-www-form-urlencoded'],
  ]) {
    const result = await request(planPath + '/access', { method: 'POST', rawJson, contentType });
    assert.equal(result.status, status);
    assert.ok(!(await result.text()).includes(marker));
    assert.equal(result.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(result.headers.getSetCookie(), []);
  }
  assert.equal(counts.size, 0);
});

test('a missing, changed, or expired cookie falls back to CRM session and role checks', async t => {
  const { request, login } = await fixture(t);
  const response = await login();
  assert.equal(response.status, 204);
  const [cookie] = response.headers.getSetCookie()[0].split(';');
  const tampered = cookie.replace(/\.(.)/, (_, char) => '.' + (char === 'A' ? 'B' : 'A'));
  for (const deniedCookie of [undefined, tampered]) {
    const result = await request(planPath, { cookie: deniedCookie });
    assert.equal(result.status, 401);
    assert.equal(result.headers.get('cache-control'), 'private, no-store');
  }
  const actualNow = Date.now;
  try {
    const start = Date.now();
    Date.now = () => start + 31 * 24 * 60 * 60 * 1000;
    assert.equal((await request(planPath, { cookie })).status, 401);
    assert.equal((await request(planPath, {
      cookie: cookie + '; yoleotard_crm_session=ACCOUNTANT',
    })).status, 403);
    assert.equal((await request(planPath, {
      cookie: cookie + '; yoleotard_crm_session=PRODUCTION',
    })).status, 200);
  } finally {
    Date.now = actualNow;
  }
});

test('a valid cookie grants neither CRM-only plan routes nor writes', async t => {
  const { request, login } = await fixture(t);
  const response = await login();
  assert.equal(response.status, 204);
  const [cookie] = response.headers.getSetCookie()[0].split(';');
  for (const [method, path, body] of [
    ['GET', planPath + '/export'],
    ['HEAD', planPath + '/order-1/images/unknown/design-1'],
    ['POST', planPath],
    ['POST', planPath + '/access', {}],
  ]) {
    assert.equal((await request(path, { method, cookie, body })).status, 401);
  }
  assert.equal((await request(planPath + '/export', {
    cookie: cookie + '; yoleotard_crm_session=PRODUCTION',
  })).status, 200);
});

test('missing and malformed config disable team access and leave CRM access available', async t => {
  const cases = [
    ['missing file', 'missing'],
    ['invalid signing key', config => ({ ...config, signingKey: 'invalid' })],
    ['non-Argon2id hash', config => ({ ...config, passwordHash: config.passwordHash.replace('argon2id', 'argon2i') })],
  ];
  for (const [name, state] of cases) {
    await t.test(name, async t => {
      const { request, login, counts } = await fixture(t, state);
      assert.equal((await login()).status, 401);
      assert.equal(counts.size, 0);
      assert.equal((await request(planPath, { cookie: 'yoleotard_crm_session=PRODUCTION' })).status, 200);
    });
  }
});

test('IP and shared limits deny invite holders before issuing a cookie', async t => {
  const { login, counts } = await fixture(t);
  const first = await login({ password: 'synthetic wrong password' });
  assert.equal(first.status, 401);
  const ipKey = [...counts.keys()].find(key => key.startsWith('auth:production-plan-ip:'));
  const sharedKey = [...counts.keys()].find(key => key.startsWith('auth:production-plan-shared:'));
  counts.set(ipKey, 10);
  const assertThrottled = async () => {
    const result = await login();
    assert.equal(result.status, 429);
    assert.deepEqual(result.headers.getSetCookie(), []);
    assert.equal(result.headers.get('cache-control'), 'private, no-store');
  };
  await assertThrottled();
  counts.set(sharedKey, 60);
  counts.delete(ipKey);
  await assertThrottled();
  assert.equal(counts.has(ipKey), false);
});

test('sign-in fails closed when the shared rate limiter is unavailable', async t => {
  const { login } = await fixture(t);
  delete process.env.REDIS_URL;
  const result = await login();
  assert.equal(result.status, 503);
  assert.deepEqual(result.headers.getSetCookie(), []);
  assert.equal(result.headers.get('cache-control'), 'private, no-store');
});
