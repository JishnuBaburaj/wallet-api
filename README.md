# Wallet API

A small Fastify wallet API. Balances and transaction amounts are stored as whole numbers of paise.

## Run

```bash
npm install
npm start
```

The server listens on port `3000` by default. Configure `PORT` and `DATABASE_PATH` when needed:

```bash
PORT=4000 DATABASE_PATH=wallet.sqlite npm start
```

Interactive OpenAPI documentation is available at [http://localhost:3000/documentation](http://localhost:3000/documentation).

## Test

```bash
npm test
```

Tests use Node's built-in test runner and Fastify `app.inject()` with an in-memory SQLite database.

## API

### Create an account

```http
POST /accounts
```

Response `201`:

```json
{ "id": 1, "balance": 0 }
```

### Deposit paise

```http
POST /accounts/1/deposits
Content-Type: application/json
Idempotency-Key: deposit-1

{ "amount": 1500 }
```

Response `200`:

```json
{ "id": 1, "balance": 1500 }
```

`Idempotency-Key` is optional. When supplied, an identical retry returns the original response and does not repeat the deposit. A different request with the same key returns `409`.

### Read a balance

```http
GET /accounts/1
```

Response `200`:

```json
{ "id": 1, "balance": 1500 }
```

### Transfer paise

```http
POST /transfers
Content-Type: application/json
Idempotency-Key: transfer-1

{ "fromId": 1, "toId": 2, "amount": 400 }
```

Response `201`:

```json
{
  "id": 1,
  "fromId": 1,
  "toId": 2,
  "amount": 400,
  "createdAt": "2026-12-03 12:00:00"
}
```

Transfers are atomic. The debit is conditional on sufficient funds, and every successful transfer is recorded. `Idempotency-Key` is optional; when supplied, it prevents a double-click from creating a second transfer.

## Errors

Every error has this shape:

```json
{
  "error": {
    "code": "INSUFFICIENT_FUNDS",
    "message": "Field \"amount\" value 400 exceeds the available funds in account \"fromId\" value 1. Reduce the amount or deposit funds first."
  }
}
```

| Situation | Status | Code |
|---|---:|---|
| Invalid amount or request | 400 | `INVALID_AMOUNT` / `VALIDATION_ERROR` |
| Same source and destination account | 400 | `SAME_ACCOUNT` |
| Account not found | 404 | `ACCOUNT_NOT_FOUND` |
| Unknown route | 404 | `NOT_FOUND` |
| Insufficient funds | 409 | `INSUFFICIENT_FUNDS` |
| Idempotency key conflicts with an earlier request | 409 | `IDEMPOTENCY_KEY_MISMATCH` |

## Design decisions

- Money is represented as whole paise using integer arithmetic; floating-point values are rejected.
- Transfers use one SQLite transaction and a conditional debit (`balance >= amount`), so failed transfers leave both accounts unchanged.
- The accounts table has `CHECK (balance >= 0)` as a database safety net.
- Fastify's centralized error handlers provide one response structure for application errors, invalid JSON, validation errors, and unknown routes.
- Swagger/OpenAPI documentation is served through Fastify plugins at `/documentation`.

One thing I would change with more time is adding authentication and authorization so accounts cannot be accessed by arbitrary callers.

## Where I stopped

The core wallet API, optional idempotency support, concurrency coverage, centralized errors, and interactive API documentation are implemented. Authentication and authorization are intentionally out of scope.
