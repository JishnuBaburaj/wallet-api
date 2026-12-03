import { createHash } from 'node:crypto';

export class WalletError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function formatValue(value) {
  return value === undefined ? '<missing>' : JSON.stringify(value);
}

function requireAmount(amount) {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new WalletError(
      400,
      'INVALID_AMOUNT',
      `Field "amount" must be a positive whole number of paise; received ${formatValue(amount)}. Provide a valid amount.`
    );
  }
}

function requireAccountId(id, field) {
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new WalletError(
      400,
      'VALIDATION_ERROR',
      `Field "${field}" must be a positive whole number; received ${formatValue(id)}. Provide a valid account ID.`
    );
  }
}

function getIdempotencyKey(key) {
  if (key === undefined) {
    return null;
  }
  if (typeof key !== 'string' || key.trim() === '') {
    throw new WalletError(
      400,
      'VALIDATION_ERROR',
      `Header "Idempotency-Key" must be a non-empty string; received ${formatValue(key)}. Omit it or provide a valid key.`
    );
  }
  return key;
}

function hashRequest(request) {
  return createHash('sha256').update(JSON.stringify(request)).digest('hex');
}

function beginIdempotentOperation(db, key, request) {
  const requestHash = hashRequest(request);
  const existing = db
    .prepare('SELECT request_hash, response_status, response_body FROM idempotency_keys WHERE key = ?')
    .get(key);

  if (existing) {
    if (existing.request_hash !== requestHash) {
      db.exec('ROLLBACK');
      throw new WalletError(
        409,
        'IDEMPOTENCY_KEY_MISMATCH',
        `Header "Idempotency-Key" value ${formatValue(key)} was already used with different request data. Retry the original request or use a new key.`
      );
    }

    return {
      status: Number(existing.response_status),
      body: JSON.parse(existing.response_body),
      replay: true
    };
  }

  return { requestHash, replay: false };
}

function storeIdempotentResponse(db, key, requestHash, status, body) {
  db.prepare(
    `INSERT INTO idempotency_keys (key, request_hash, response_status, response_body)
     VALUES (?, ?, ?, ?)`
  ).run(key, requestHash, status, JSON.stringify(body));
}

function accountFromRow(row, field, value) {
  if (!row) {
    throw new WalletError(
      404,
      'ACCOUNT_NOT_FOUND',
      `Account identified by field "${field}" with value ${formatValue(value)} was not found. Provide an existing account ID.`
    );
  }

  return { id: Number(row.id), balance: Number(row.balance) };
}

export function createAccount(db) {
  const result = db.prepare('INSERT INTO accounts (balance) VALUES (0)').run();
  return { id: Number(result.lastInsertRowid), balance: 0 };
}

export function deposit(db, id, amount, idempotencyKey) {
  requireAccountId(id, 'id');
  requireAmount(amount);
  const key = getIdempotencyKey(idempotencyKey);
  db.exec('BEGIN');
  const operation = key
    ? beginIdempotentOperation(db, key, { type: 'deposit', id, amount })
    : null;

  if (operation?.replay) {
    db.exec('ROLLBACK');
    return { status: operation.status, body: operation.body };
  }

  try {
    const result = db
      .prepare('UPDATE accounts SET balance = balance + ? WHERE id = ?')
      .run(amount, id);

    if (result.changes !== 1) {
      throw new WalletError(
        404,
        'ACCOUNT_NOT_FOUND',
        `Account identified by field "id" with value ${formatValue(id)} was not found. Provide an existing account ID.`
      );
    }

    const body = getBalance(db, id);
    if (key) {
      storeIdempotentResponse(db, key, operation.requestHash, 200, body);
    }
    db.exec('COMMIT');
    return { status: 200, body };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function getBalance(db, id) {
  requireAccountId(id, 'id');
  const row = db.prepare('SELECT id, balance FROM accounts WHERE id = ?').get(id);
  return accountFromRow(row, 'id', id);
}

export function transfer(db, fromId, toId, amount, idempotencyKey) {
  requireAccountId(fromId, 'fromId');
  requireAccountId(toId, 'toId');
  requireAmount(amount);
  const key = getIdempotencyKey(idempotencyKey);

  if (fromId === toId) {
    throw new WalletError(
      400,
      'SAME_ACCOUNT',
      `Fields "fromId" and "toId" both have value ${formatValue(fromId)}. Provide two different account IDs.`
    );
  }

  db.exec('BEGIN');
  const operation = key
    ? beginIdempotentOperation(db, key, { type: 'transfer', fromId, toId, amount })
    : { requestHash: null, replay: false };
  if (operation.replay) {
    db.exec('ROLLBACK');
    return { status: operation.status, body: operation.body };
  }

  try {
    const debit = db
      .prepare('UPDATE accounts SET balance = balance - ? WHERE id = ? AND balance >= ?')
      .run(amount, fromId, amount);

    if (debit.changes !== 1) {
      const source = db.prepare('SELECT id FROM accounts WHERE id = ?').get(fromId);
      if (!source) {
        throw new WalletError(
          404,
          'ACCOUNT_NOT_FOUND',
          `Account identified by field "fromId" with value ${formatValue(fromId)} was not found. Provide an existing account ID.`
        );
      }
      throw new WalletError(
        409,
        'INSUFFICIENT_FUNDS',
        `Field "amount" value ${formatValue(amount)} exceeds the available funds in account "fromId" value ${formatValue(fromId)}. Reduce the amount or deposit funds first.`
      );
    }

    const credit = db
      .prepare('UPDATE accounts SET balance = balance + ? WHERE id = ?')
      .run(amount, toId);

    if (credit.changes !== 1) {
      throw new WalletError(
        404,
        'ACCOUNT_NOT_FOUND',
        `Account identified by field "toId" with value ${formatValue(toId)} was not found. Provide an existing account ID.`
      );
    }

    const record = db
      .prepare(
        `INSERT INTO transfers (from_id, to_id, amount)
         VALUES (?, ?, ?)`
      )
      .run(fromId, toId, amount);

    const transferId = Number(record.lastInsertRowid);
    const transferRow = db
      .prepare('SELECT id, from_id, to_id, amount, created_at FROM transfers WHERE id = ?')
      .get(transferId);

    const body = {
      id: transferId,
      fromId: Number(transferRow.from_id),
      toId: Number(transferRow.to_id),
      amount: Number(transferRow.amount),
      createdAt: transferRow.created_at
    };

    if (key) {
      storeIdempotentResponse(db, key, operation.requestHash, 201, body);
    }
    db.exec('COMMIT');
    return { status: 201, body };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
