import { createHash } from 'node:crypto';

export class WalletError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function requireAmount(amount) {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new WalletError(400, 'INVALID_AMOUNT', 'Enter a positive whole amount.');
  }
}

function requireAccountId(id) {
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new WalletError(400, 'VALIDATION_ERROR', 'We could not process this request.');
  }
}

function requireIdempotencyKey(key) {
  if (typeof key !== 'string' || key.trim() === '') {
    throw new WalletError(400, 'VALIDATION_ERROR', 'We could not process this request.');
  }
  return key;
}

function hashRequest(request) {
  return createHash('sha256').update(JSON.stringify(request)).digest('hex');
}

function beginIdempotentOperation(db, key, request) {
  const requestHash = hashRequest(request);
  db.exec('BEGIN');

  const existing = db
    .prepare('SELECT request_hash, response_status, response_body FROM idempotency_keys WHERE key = ?')
    .get(key);

  if (existing) {
    if (existing.request_hash !== requestHash) {
      db.exec('ROLLBACK');
      throw new WalletError(
        409,
        'IDEMPOTENCY_KEY_MISMATCH',
        'We could not process this request because it conflicts with a previous transaction.'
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

function accountFromRow(row) {
  if (!row) {
    throw new WalletError(404, 'ACCOUNT_NOT_FOUND', 'We could not find that account.');
  }

  return { id: Number(row.id), balance: Number(row.balance) };
}

export function createAccount(db) {
  const result = db.prepare('INSERT INTO accounts (balance) VALUES (0)').run();
  return { id: Number(result.lastInsertRowid), balance: 0 };
}

export function deposit(db, id, amount, idempotencyKey) {
  requireAccountId(id);
  requireAmount(amount);
  const key = requireIdempotencyKey(idempotencyKey);
  const operation = beginIdempotentOperation(db, key, { type: 'deposit', id, amount });

  if (operation.replay) {
    db.exec('ROLLBACK');
    return operation.body;
  }

  try {
    const result = db
      .prepare('UPDATE accounts SET balance = balance + ? WHERE id = ?')
      .run(amount, id);

    if (result.changes !== 1) {
      throw new WalletError(404, 'ACCOUNT_NOT_FOUND', 'We could not find that account.');
    }

    const body = getBalance(db, id);
    storeIdempotentResponse(db, key, operation.requestHash, 200, body);
    db.exec('COMMIT');
    return body;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function getBalance(db, id) {
  requireAccountId(id);
  const row = db.prepare('SELECT id, balance FROM accounts WHERE id = ?').get(id);
  return accountFromRow(row);
}

export function transfer(db, fromId, toId, amount, idempotencyKey) {
  requireAccountId(fromId);
  requireAccountId(toId);
  requireAmount(amount);
  const key = requireIdempotencyKey(idempotencyKey);

  if (fromId === toId) {
    throw new WalletError(400, 'SAME_ACCOUNT', 'You cannot transfer money to the same account.');
  }

  const operation = beginIdempotentOperation(db, key, { type: 'transfer', fromId, toId, amount });
  if (operation.replay) {
    db.exec('ROLLBACK');
    return operation.body;
  }

  try {
    const debit = db
      .prepare('UPDATE accounts SET balance = balance - ? WHERE id = ? AND balance >= ?')
      .run(amount, fromId, amount);

    if (debit.changes !== 1) {
      const source = db.prepare('SELECT id FROM accounts WHERE id = ?').get(fromId);
      if (!source) {
        throw new WalletError(404, 'ACCOUNT_NOT_FOUND', 'We could not find that account.');
      }
      throw new WalletError(409, 'INSUFFICIENT_FUNDS', 'This account does not have enough money for this transfer.');
    }

    const credit = db
      .prepare('UPDATE accounts SET balance = balance + ? WHERE id = ?')
      .run(amount, toId);

    if (credit.changes !== 1) {
      throw new WalletError(404, 'ACCOUNT_NOT_FOUND', 'We could not find that account.');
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

    storeIdempotentResponse(db, key, operation.requestHash, 201, body);
    db.exec('COMMIT');
    return body;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
