import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const [url = 'http://localhost:8080'] = process.argv.slice(2);

async function request(path, identity, payload, method = payload ? 'POST' : 'GET') {
  const response = await fetch(new URL(path, url), {
    method,
    headers: {
      ...(identity && { authorization: `Bearer ${identity.token}` }),
      'content-type': 'application/json',
      ...(identity && { 'x-user-id': sender.user }),
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30000),
  });
  const requestId = response.headers.get('x-request-id') ?? 'unavailable';
  const context = `${method} ${path}: HTTP ${response.status}, request ID ${requestId}`;
  assert.ok(response.status < 500, context);
  const body = await response.json();
  return { status: response.status, body };
}

const move = (from, to, amount, key = randomUUID()) => request('/transfers', from, {
  to_user: to.user, amount_paise: amount, idempotency_key: key,
});
async function balance(identity, expected) {
  assert.deepEqual(await request('/accounts/me', identity), { status: 200, body: { balance: expected } });
}
const insufficient = { status: 422, body: { error: 'insufficient_funds' } };
assert.equal((await request('/readyz')).status, 200);
const seeded = await request('/seed', undefined, undefined, 'POST');
assert.equal(seeded.status, 201, 'POST /seed must be enabled on the test deployment');
const { a, b, sender, recipient, outsider, openingBalance } = seeded.body;
assert.equal(openingBalance, 170);
assert.equal((await request('/accounts/me')).status, 401);
for (const identity of [a, b, recipient]) assert.equal((await request('/accounts/me', identity)).status, 404);
const unfunded = await Promise.all(Array.from({ length: 30 }, (_, i) => i % 2 ? move(a, b, 1) : move(b, a, 1)));
for (const result of unfunded) assert.deepEqual(result, insufficient);
await balance(a, 0);
await balance(b, 0);

const key = randomUUID();
const retries = await Promise.all(Array.from({ length: 30 }, () => move(sender, recipient, 50, key)));
const original = retries[0];
assert.equal(original.status, 200);
assert.equal(original.body.new_balance, 120);
for (const result of retries) assert.deepEqual(result, original);
assert.equal((await move(sender, recipient, 51, key)).status, 409);

const pending = await Promise.all(Array.from({ length: 30 }, async () => {
  const requestKey = randomUUID();
  return { requestKey, result: await move(sender, recipient, 10, requestKey) };
}));
assert.equal(pending.filter(({ result }) => result.status === 200).length, 12);
for (const { result } of pending) if (result.status !== 200) assert.deepEqual(result, insufficient);
await balance(sender, 0);
await balance(recipient, openingBalance);
assert.deepEqual(await move(sender, recipient, 50, key), original);
const detail = `/transfers/${original.body.transfer_id}`;
assert.deepEqual(await request(detail, recipient), await request(detail, sender));
assert.equal((await request(detail, recipient)).body.amount_paise, 50);
assert.equal((await request(detail, outsider)).status, 404);
assert.deepEqual(await move(outsider, recipient, 1), insufficient);
for (const amount of [-1, 0, 1.5]) assert.equal((await move(recipient, sender, amount)).status, 400);
assert.equal((await move(recipient, recipient, 1)).body.error, 'self_transfer');
assert.equal((await move(recipient, sender, 10)).status, 200);
const rejected = pending.find(({ result }) => result.status === 422);
assert.deepEqual(await move(sender, recipient, 10, rejected.requestKey), insufficient);
await balance(sender, 10);
await balance(recipient, 160);

const newcomer = { user: randomUUID() };
const created = await Promise.all(Array.from({ length: 20 }, () => request('/accounts', outsider, undefined, 'POST')));
for (const result of created) assert.deepEqual(result, { status: 200, body: { balance: 0 } });
assert.equal((await move(sender, newcomer, 10)).status, 200);
await balance(sender, 0);
console.log('PASS: first-wallet races, concurrent retries, overspend prevention, conservation, authorization and validation');
