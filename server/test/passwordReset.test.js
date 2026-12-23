import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/auth.js';
import { proxyHops } from '../src/config.js';
import { openDb } from '../src/db.js';

const MINUTE = 60_000;
let db;
let app;
let base;
let sent;
let time;
let n = 0;

async function start(options = {}) {
  db = openDb(':memory:');
  sent = [];
  time = Date.now();
  app = createApp({
    db,
    smsProvider: { name: 'test', send: async (msg) => { sent.push(msg); return { id: 'x' }; } },
    now: () => new Date(time),
    schedulerIntervalMs: 0,
    trustProxy: 1,
    ...options,
  });
  await new Promise((resolve) => app.server.listen(0, resolve));
  base = `http://localhost:${app.server.address().port}`;
}
const stop = () => new Promise((resolve) => app.server.close(resolve));

async function call(method, path, { token, body, ip = '10.0.0.1' } = {}) {
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip, ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}
const signUp = async (extra = {}) => {
  const email = `user${++n}@test.com`;
  const res = await call('POST', '/auth/register', { body: { role: 'customer', name: 'Thandi', email, phone: '082 123 4567', password: 'old-password', ...extra } });
  assert.equal(res.status, 201);
  return { email, ...res.body };
};
const login = (email, password, ip) => call('POST', '/auth/login', { body: { email, password }, ip });
const forgot = async (email, ip) => {
  const res = await call('POST', '/auth/password/forgot', { body: { email }, ip });
  await app.notifier.idle();
  return res;
};
const lastCode = () => sent.at(-1).body.match(/\b\d{6}\b/)[0];
const otherCode = (code) => (code === '000000' ? '111111' : '000000');
const reset = (email, code, password = 'new-password') => call('POST', '/auth/password/reset', { body: { email, code, password } });

describe('password reset', () => {
  before(() => start());
  after(stop);
  beforeEach(() => { sent.length = 0; });

  test('a code changes the password, signs in, and ends other sessions', async () => {
    const user = await signUp();
    const socket = connect(base, { auth: { token: user.token }, reconnection: false });
    await new Promise((resolve, reject) => { socket.on('connect', resolve); socket.on('connect_error', reject); });
    const dropped = new Promise((resolve) => { socket.on('disconnect', resolve); });

    assert.equal((await forgot(user.email)).status, 200);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, '+27821234567');
    const done = await reset(user.email, lastCode());
    assert.equal(done.status, 200);
    assert.equal('token_version' in done.body.user, false);
    await dropped;

    assert.equal((await call('GET', '/me', { token: user.token })).status, 401);
    assert.equal((await call('GET', '/me', { token: done.body.token })).status, 200);
    assert.equal((await login(user.email, 'old-password')).status, 401);
    assert.equal((await login(user.email, 'new-password')).status, 200);
  });

  test('a code works once, and only the newest one works', async () => {
    const user = await signUp();
    await forgot(user.email);
    const first = lastCode();
    await forgot(user.email);
    const second = lastCode();
    if (first !== second) assert.equal((await reset(user.email, first)).status, 400);
    assert.equal((await reset(user.email, second)).status, 200);
    assert.equal((await reset(user.email, second, 'another-password')).status, 400);
  });

  test('codes expire after 10 minutes', async () => {
    const user = await signUp();
    await forgot(user.email);
    time += 10 * MINUTE;
    assert.equal((await reset(user.email, lastCode())).status, 400);
  });

  test('five wrong tries cancel the code; a short password does not use one up', async () => {
    const user = await signUp();
    await forgot(user.email);
    const code = lastCode();
    assert.match((await reset(user.email, code, 'short')).body.error, /8 characters/);
    for (let i = 0; i < 5; i++) assert.equal((await reset(user.email, otherCode(code))).status, 400);
    assert.equal((await reset(user.email, code)).status, 400);
  });

  test("a code doesn't work for someone else's account", async () => {
    const [a, b] = [await signUp(), await signUp()];
    await forgot(b.email);
    await forgot(a.email);
    const [codeB, codeA] = sent.map((m) => m.body.match(/\b\d{6}\b/)[0]);
    if (codeA !== codeB) assert.equal((await reset(b.email, codeA)).status, 400);
  });

  test('unknown emails, accounts without a number and admins get the same answer and no SMS', async () => {
    const noPhone = await signUp({ phone: '' });
    db.prepare("INSERT INTO users (role, name, email, phone, password_hash) VALUES ('admin', 'Ops', 'ops@test.com', '0821234567', ?)").run(hashPassword('admin-password'));
    for (const email of ['nobody@test.com', noPhone.email, 'ops@test.com', undefined]) {
      assert.deepEqual(await forgot(email), { status: 200, body: { ok: true } });
    }
    assert.equal(sent.length, 0);
  });

  test('at most 3 codes an hour per account', async () => {
    const user = await signUp();
    for (let i = 0; i < 4; i++) assert.equal((await forgot(user.email, '10.0.0.9')).status, 200);
    assert.equal(sent.length, 3);
    time += 61 * MINUTE;
    await forgot(user.email, '10.0.0.9');
    assert.equal(sent.length, 4);
  });

  test('one address can only ask 20 times an hour', async () => {
    for (let i = 0; i < 20; i++) assert.equal((await forgot('nobody@test.com', '10.0.0.50')).status, 200);
    assert.equal((await forgot('nobody@test.com', '10.0.0.50')).status, 429);
    assert.equal((await forgot('nobody@test.com', '10.0.0.51')).status, 200);
  });

  test('sent even with job texts off, and the code is not stored', async () => {
    const user = await signUp();
    await call('PATCH', '/me', { token: user.token, body: { smsEnabled: false } });
    await forgot(user.email);
    assert.equal(sent.length, 1);
    const log = db.prepare('SELECT * FROM sms_messages WHERE user_id = ?').get(user.user.id);
    assert.equal(log.status, 'sent');
    assert.match(log.body, /\[hidden\]/);
    assert.equal(log.body.includes(lastCode()), false);
  });

  test('a reset lifts a sign-in block', async () => {
    const user = await signUp();
    for (let i = 0; i < 10; i++) await login(user.email, 'wrong');
    assert.equal((await login(user.email, 'old-password')).status, 429);
    await forgot(user.email);
    await reset(user.email, lastCode());
    assert.equal((await login(user.email, 'new-password')).status, 200);
  });

  test("behind a proxy, one visitor's wrong guesses don't block another", async () => {
    const user = await signUp();
    for (let i = 0; i < 10; i++) await login(user.email, 'wrong', '10.0.0.66');
    assert.equal((await login(user.email, 'old-password', '10.0.0.66')).status, 429);
    // Adding a fake address in front doesn't get round the block.
    assert.equal((await login(user.email, 'old-password', '1.2.3.4, 10.0.0.66')).status, 429);
    assert.equal((await login(user.email, 'old-password', '10.0.0.67')).status, 200);
  });
});

describe('password reset setup', () => {
  test('says so when SMS is off', async () => {
    await start({ smsProvider: null });
    assert.equal((await forgot('nobody@test.com')).status, 503);
    await stop();
  });

  test('TRUST_PROXY takes only a number of proxies', () => {
    assert.equal(proxyHops(undefined), 0);
    assert.equal(proxyHops('1'), 1);
    assert.throws(() => proxyHops('true'));
    assert.throws(() => proxyHops('-1'));
  });
});
