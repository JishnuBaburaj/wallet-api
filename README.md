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
The raw OpenAPI document is available at [http://localhost:3000/documentation/json](http://localhost:3000/documentation/json).

On successful startup, the server logs the API URL, port, Swagger UI URL, and raw OpenAPI URL.

## Test

```bash
npm test
```

Tests use Node's built-in test runner and Fastify `app.inject()` with an in-memory SQLite database.

## CLI examples

The examples below assume the server is running on `localhost:3000`. Create two accounts first and use the returned IDs in later commands.

Create an account:

```bash
curl -i -X POST http://localhost:3000/accounts
```

Deposit `1500` paise into account `1`:

```bash
curl -i -X POST http://localhost:3000/accounts/1/deposits \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: deposit-account-1-1500' \
  -d '{"amount":1500}'
```

The `Idempotency-Key` header is optional. Without it, the request runs normally. With it, repeating the same request replays the stored response instead of applying the deposit twice.

Read an account balance:

```bash
curl -i http://localhost:3000/accounts/1
```

Transfer `400` paise from account `1` to account `2`:

```bash
curl -i -X POST http://localhost:3000/transfers \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: transfer-account-1-to-2-400' \
  -d '{"fromId":1,"toId":2,"amount":400}'
```

Repeating that exact transfer command is safe: it returns the original transfer response and does not create another transfer. Reusing the same key with different request data returns `409 IDEMPOTENCY_KEY_MISMATCH`.

Transfer without an idempotency key:

```bash
curl -i -X POST http://localhost:3000/transfers \
  -H 'Content-Type: application/json' \
  -d '{"fromId":1,"toId":2,"amount":100}'
```

Example invalid amount:

```bash
curl -i -X POST http://localhost:3000/accounts/1/deposits \
  -H 'Content-Type: application/json' \
  -d '{"amount":1.5}'
```

The API rejects zero, negative, decimal, string, missing, and unsafe integer amounts. Validation messages identify the invalid field and received value.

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
- Fastify input schemas validate required fields, positive safe-integer IDs, and positive safe-integer amounts without coercing strings into numbers.
- Transfers use one SQLite transaction and a conditional debit (`balance >= amount`), so failed transfers leave both accounts unchanged.
- The accounts table has `CHECK (balance >= 0)` as a database safety net.
- Fastify's centralized error handlers provide one response structure for application errors, invalid JSON, validation errors, and unknown routes.
- Swagger/OpenAPI documentation is served through Fastify plugins at `/documentation` and `/documentation/json`.

One thing I would change with more time is adding authentication and authorization so accounts cannot be accessed by arbitrary callers.

## Where I stopped

The core wallet API, optional idempotency support, concurrency coverage, centralized errors, and interactive API documentation are implemented. Authentication and authorization are intentionally out of scope.
