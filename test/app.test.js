import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { buildApp } from '../src/app.js';
import { openDatabase } from '../src/db.js';

let app;
let db;

beforeEach(async () => {
  db = openDatabase(':memory:');
  app = await buildApp(db);
  await app.ready();
});

afterEach(async () => {
  await app.close();
  db.close();
});

async function createAccount() {
  const response = await app.inject({ method: 'POST', url: '/accounts' });
  assert.equal(response.statusCode, 201);
  return response.json().id;
}

test('creates an account and reads its zero balance', async () => {
  const id = await createAccount();
  const response = await app.inject({ method: 'GET', url: `/accounts/${id}` });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { id, balance: 0 });
});

test('deposits paise and replays a duplicate request', async () => {
  const id = await createAccount();
  const request = {
    method: 'POST',
    url: `/accounts/${id}/deposits`,
    headers: { 'idempotency-key': 'deposit-1' },
    payload: { amount: 1500 }
  };
  const first = await app.inject(request);
  const second = await app.inject(request);
  assert.equal(first.statusCode, 200);
  assert.deepEqual(second.json(), first.json());
  assert.equal((await app.inject({ method: 'GET', url: `/accounts/${id}` })).json().balance, 1500);
});

test('rejects an idempotency key reused with a different body', async () => {
  const id = await createAccount();
  const headers = { 'idempotency-key': 'deposit-2' };
  await app.inject({ method: 'POST', url: `/accounts/${id}/deposits`, headers, payload: { amount: 100 } });
  const response = await app.inject({ method: 'POST', url: `/accounts/${id}/deposits`, headers, payload: { amount: 200 } });
  assert.equal(response.statusCode, 409);
  assert.equal(response.json().error.code, 'IDEMPOTENCY_KEY_MISMATCH');
});

test('transfers atomically and replays a double-click', async () => {
  const fromId = await createAccount();
  const toId = await createAccount();
  await app.inject({
    method: 'POST',
    url: `/accounts/${fromId}/deposits`,
    headers: { 'idempotency-key': 'deposit-3' },
    payload: { amount: 1000 }
  });
  const request = {
    method: 'POST',
    url: '/transfers',
    headers: { 'idempotency-key': 'transfer-1' },
    payload: { fromId, toId, amount: 400 }
  };
  const first = await app.inject(request);
  const second = await app.inject(request);
  assert.equal(first.statusCode, 201);
  assert.deepEqual(second.json(), first.json());
  assert.equal((await app.inject({ method: 'GET', url: `/accounts/${fromId}` })).json().balance, 600);
  assert.equal((await app.inject({ method: 'GET', url: `/accounts/${toId}` })).json().balance, 400);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM transfers').get().count, 1);
});

test('rejects insufficient funds without changing either account', async () => {
  const fromId = await createAccount();
  const toId = await createAccount();
  const response = await app.inject({
    method: 'POST',
    url: '/transfers',
    headers: { 'idempotency-key': 'transfer-2' },
    payload: { fromId, toId, amount: 1 }
  });
  assert.equal(response.statusCode, 409);
  assert.equal(response.json().error.code, 'INSUFFICIENT_FUNDS');
  assert.equal((await app.inject({ method: 'GET', url: `/accounts/${fromId}` })).json().balance, 0);
  assert.equal((await app.inject({ method: 'GET', url: `/accounts/${toId}` })).json().balance, 0);
});

test('rejects invalid amounts, unknown accounts, and same-account transfers', async () => {
  const id = await createAccount();
  const invalid = await app.inject({
    method: 'POST',
    url: `/accounts/${id}/deposits`,
    headers: { 'idempotency-key': 'deposit-4' },
    payload: { amount: 1.5 }
  });
  const unknown = await app.inject({ method: 'GET', url: '/accounts/999' });
  const same = await app.inject({
    method: 'POST',
    url: '/transfers',
    headers: { 'idempotency-key': 'transfer-3' },
    payload: { fromId: id, toId: id, amount: 1 }
  });
  assert.equal(invalid.statusCode, 400);
  assert.equal(invalid.json().error.code, 'INVALID_AMOUNT');
  assert.equal(unknown.statusCode, 404);
  assert.equal(unknown.json().error.code, 'ACCOUNT_NOT_FOUND');
  assert.equal(same.statusCode, 400);
  assert.equal(same.json().error.code, 'SAME_ACCOUNT');
});

test('allows deposits and transfers without idempotency keys', async () => {
  const id = await createAccount();
  const deposit = await app.inject({
    method: 'POST',
    url: `/accounts/${id}/deposits`,
    payload: { amount: 1 }
  });
  const toId = await createAccount();
  const transfer = await app.inject({
    method: 'POST',
    url: '/transfers',
    payload: { fromId: id, toId, amount: 1 }
  });

  assert.equal(deposit.statusCode, 200);
  assert.equal(deposit.json().balance, 1);
  assert.equal(transfer.statusCode, 201);
});

test('rejects zero, negative, string, and missing amounts', async () => {
  const id = await createAccount();
  const amounts = [0, -1, '100', undefined];

  for (const [index, amount] of amounts.entries()) {
    const payload = amount === undefined ? {} : { amount };
    const response = await app.inject({
      method: 'POST',
      url: `/accounts/${id}/deposits`,
      headers: { 'idempotency-key': `invalid-amount-${index}` },
      payload
    });
    assert.equal(response.statusCode, 400);
    assert.equal(response.json().error.code, 'INVALID_AMOUNT');
  }
});

test('validates transfer fields and reports the invalid field and value', async () => {
  const response = await app.inject({
    method: 'POST',
    url: '/transfers',
    payload: { fromId: 'one', toId: 2, amount: 1 }
  });

  assert.equal(response.statusCode, 400);
  assert.deepEqual(response.json(), {
    error: {
      code: 'VALIDATION_ERROR',
      message: 'Field "fromId" has invalid value "one". Provide a valid value.'
    }
  });
});

test('rejects deposits and transfers to unknown accounts', async () => {
  const deposit = await app.inject({
    method: 'POST',
    url: '/accounts/999/deposits',
    headers: { 'idempotency-key': 'unknown-deposit' },
    payload: { amount: 1 }
  });
  const fromId = await createAccount();
  await app.inject({
    method: 'POST',
    url: `/accounts/${fromId}/deposits`,
    headers: { 'idempotency-key': 'fund-unknown-transfer' },
    payload: { amount: 1 }
  });
  const transfer = await app.inject({
    method: 'POST',
    url: '/transfers',
    headers: { 'idempotency-key': 'unknown-transfer' },
    payload: { fromId, toId: 999, amount: 1 }
  });

  assert.equal(deposit.statusCode, 404);
  assert.equal(deposit.json().error.code, 'ACCOUNT_NOT_FOUND');
  assert.equal(transfer.statusCode, 404);
  assert.equal(transfer.json().error.code, 'ACCOUNT_NOT_FOUND');
  assert.equal((await app.inject({ method: 'GET', url: `/accounts/${fromId}` })).json().balance, 1);
});

test('rejects a transfer key reused with a different body', async () => {
  const fromId = await createAccount();
  const toId = await createAccount();
  const headers = { 'idempotency-key': 'transfer-mismatch' };
  const first = { fromId, toId, amount: 1 };
  await app.inject({
    method: 'POST',
    url: `/accounts/${fromId}/deposits`,
    headers: { 'idempotency-key': 'fund-transfer-mismatch' },
    payload: { amount: 3 }
  });
  await app.inject({ method: 'POST', url: '/transfers', headers, payload: first });
  const response = await app.inject({
    method: 'POST',
    url: '/transfers',
    headers,
    payload: { ...first, amount: 2 }
  });

  assert.equal(response.statusCode, 409);
  assert.equal(response.json().error.code, 'IDEMPOTENCY_KEY_MISMATCH');
});

test('does not save a failed transfer idempotency record', async () => {
  const fromId = await createAccount();
  const toId = await createAccount();
  const request = {
    method: 'POST',
    url: '/transfers',
    headers: { 'idempotency-key': 'retry-after-failure' },
    payload: { fromId, toId, amount: 100 }
  };

  const failed = await app.inject(request);
  assert.equal(failed.statusCode, 409);

  await app.inject({
    method: 'POST',
    url: `/accounts/${fromId}/deposits`,
    headers: { 'idempotency-key': 'fund-before-retry' },
    payload: { amount: 100 }
  });
  const retried = await app.inject(request);

  assert.equal(retried.statusCode, 201);
  assert.equal((await app.inject({ method: 'GET', url: `/accounts/${fromId}` })).json().balance, 0);
  assert.equal((await app.inject({ method: 'GET', url: `/accounts/${toId}` })).json().balance, 100);
});

test('handles concurrent transfers without creating money or negative balances', async () => {
  const fromId = await createAccount();
  const toId = await createAccount();
  await app.inject({
    method: 'POST',
    url: `/accounts/${fromId}/deposits`,
    headers: { 'idempotency-key': 'concurrency-funding' },
    payload: { amount: 1000 }
  });

  const responses = await Promise.all(
    Array.from({ length: 50 }, (_, index) =>
      app.inject({
        method: 'POST',
        url: '/transfers',
        headers: { 'idempotency-key': `concurrent-transfer-${index}` },
        payload: { fromId, toId, amount: 30 }
      })
    )
  );

  const successful = responses.filter((response) => response.statusCode === 201);
  const refused = responses.filter((response) => response.statusCode === 409);
  const from = (await app.inject({ method: 'GET', url: `/accounts/${fromId}` })).json();
  const to = (await app.inject({ method: 'GET', url: `/accounts/${toId}` })).json();

  assert.equal(successful.length, 33);
  assert.equal(refused.length, 17);
  assert.equal(from.balance, 10);
  assert.equal(to.balance, 990);
  assert.ok(from.balance >= 0);
  assert.ok(to.balance >= 0);
  assert.equal(from.balance + to.balance, 1000);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM transfers').get().count, 33);
});

test('uses the unified error shape for invalid JSON and unknown routes', async () => {
  const invalidJson = await app.inject({
    method: 'POST',
    url: '/transfers',
    headers: {
      'content-type': 'application/json',
      'idempotency-key': 'invalid-json'
    },
    payload: '{"fromId":'
  });
  const unknownRoute = await app.inject({ method: 'GET', url: '/does-not-exist' });

  assert.equal(invalidJson.statusCode, 400);
  assert.deepEqual(Object.keys(invalidJson.json()), ['error']);
  assert.equal(invalidJson.json().error.code, 'VALIDATION_ERROR');
  assert.equal(typeof invalidJson.json().error.message, 'string');
  assert.equal(unknownRoute.statusCode, 404);
  assert.deepEqual(unknownRoute.json(), {
    error: {
      code: 'NOT_FOUND',
      message: 'Route GET /does-not-exist was not found. Use a documented API route.'
    }
  });
});
