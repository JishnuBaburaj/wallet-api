# AGENTS.md

Instructions for coding agents working in this repository.

## What this is
A small wallet API (take-home task). Accounts hold a balance in **paise**. You can create an account, deposit, transfer between two accounts, and read a balance. Correctness matters more than features.

## How to work with me
- **Plan first.** Before writing code, propose a short plan and wait for my approval.
- **Small steps.** One step at a time: change, run `npm test`, then stop so I can review and commit.
- **Explain your choices.** I must be able to walk an engineer through every line, so keep code simple and explain anything non-obvious.
- **Ask before** adding a dependency, changing the folder structure, or changing an API contract.
- Do not commit, push, or edit git config.

## Stack (do not change)
- Node.js 26, **JavaScript with ES modules** (`"type": "module"`, `import`/`export`). No TypeScript.
- **Fastify** for HTTP.
- **`node:sqlite`** (`DatabaseSync`). A file database for normal runs; `:memory:` for tests. The database path is passed in, never hard-coded.
- **`node:test`** + **`node:assert/strict`** for tests; use Fastify `app.inject()`. No other test libraries.
- Keep dependencies to Fastify only, unless I approve another.

## Commands
- `npm start`: start the server (port from `PORT`, default 3000).
- `npm test`: run all tests.

## Structure
- `src/app.js`: builds and returns the Fastify app (takes the db as an argument), so tests can import it.
- `src/server.js`: opens the file database and starts the app.
- `src/db.js`: connection and schema.
- `src/wallet.js`: business logic (create account, deposit, transfer, get balance). No HTTP code here.
- `test/`: tests.

## API
| Action | Endpoint | Success |
|---|---|---|
| Create account | `POST /accounts` | 201, `{ id, balance: 0 }` |
| Deposit | `POST /accounts/:id/deposits` with `{ amount }` | 200, `{ id, balance }` |
| Transfer | `POST /transfers` with `{ fromId, toId, amount }` | 201, the transfer record |
| Read balance | `GET /accounts/:id` | 200, `{ id, balance }` |

## Money rules (must hold)
1. Amounts are **positive whole numbers of paise** (`Number.isSafeInteger(amount) && amount > 0`). Reject 0, negatives, decimals, strings, and missing values. Never use floats for money.
2. A transfer is **atomic**: debit and credit happen inside **one transaction**, with rollback on any error.
3. The debit is a **conditional update**: subtract only where `balance >= amount`, then check that exactly one row changed. If not, the transfer is refused. **Never** read the balance, check it in JavaScript, and then write.
4. The table has `CHECK (balance >= 0)` as a second safety net.
5. A transfer to the same account is rejected.
6. Every successful transfer is recorded in a `transfers` table (id, from, to, amount, created time).

## Errors
Every error uses one shape:
```json
{ "error": { "code": "INSUFFICIENT_FUNDS", "message": "A clear message a client developer can act on." } }
```
| Case | Status | Code |
|---|---|---|
| Invalid body or amount | 400 | `VALIDATION_ERROR` / `INVALID_AMOUNT` |
| Account not found | 404 | `ACCOUNT_NOT_FOUND` |
| Same account | 400 | `SAME_ACCOUNT` |
| Not enough balance | 409 | `INSUFFICIENT_FUNDS` |
| Idempotency key reused with a different body | 409 | `IDEMPOTENCY_KEY_MISMATCH` |

Never return a 500 for bad input. Never leak stack traces.

## Tests that must exist
- A transfer that works: both balances change correctly.
- A transfer that's refused for insufficient funds: 409, and **both balances unchanged**.
- Invalid amount, unknown account, same-account transfer.

## Stretches (only after the core passes and I say go)
1. **Idempotency:** `Idempotency-Key` header on deposit and transfer. Store key + request hash + response **in the same transaction** as the operation. Same key + same body returns the stored response; same key + different body returns 409.
2. **Concurrency test:** run many transfers at once (`Promise.all`), including some that should fail; assert the total money across accounts is unchanged and no balance is negative.
3. **Persistence:** the file database already survives a restart; add a test or a README note showing it.

## Never
- Commit secrets, `.env` files, or the database file.
- Add code copied from any employer or other project.
- Add features the brief doesn't ask for.

## README must include
How to run, how to test, the design decisions above (paise, conditional debit, status codes), one thing I'd change, and where I stopped.
