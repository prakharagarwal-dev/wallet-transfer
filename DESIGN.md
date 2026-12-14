# Wallet Transfer · design and trade-offs

## Architecture

```text
Reviewer script / API client
  |
  | HTTPS (Bearer JWT on wallet routes)
  v
Node.js container on Render
  |-- Parameterized SQL ------------> PostgreSQL primary
  |-- Structured events ------------> stdout and GET /logs
  |-- Counters and latency buckets --> GET /metrics
  `-- SELECT 1 ---------------------> database readiness
```

A Node.js HTTP container verifies identity, validates requests, and executes parameterized SQL against one managed PostgreSQL primary. The API holds no wallet state in memory. PostgreSQL owns the transaction boundary, and explicit SQL makes the order of inserts, locks, and updates visible. Startup applies versioned migrations in a transaction under an advisory lock so concurrent instances can start safely.

## Data model

`wallets` stores one row per JWT subject, keyed by `user_id`. The balance is a checked, non-negative `bigint` in integer paise, capped at JavaScript’s maximum safe integer for lossless JSON responses. `transfer_requests` is keyed by `(sender, request_key)` and stores the recipient, amount, and final result. Successful rows store a unique transfer UUID and the original post-transfer balance. Rejected rows store a reason code.

```text
wallets                     transfer_requests
-------------------------   ----------------------------------------
PK  user_id  text           PK  sender        text
    balance  bigint         PK  request_key   text
                                recipient     text
schema_migrations               amount        bigint
-------------------------   UQ  transfer_id   uuid
PK  version  integer            new_balance   bigint
                                rejection     text

Wallet identity: JWT sub -> wallets.user_id
Transfer identity: (sender, request_key) -> one stored result
```

The sender and recipient are logical wallet IDs. They have no foreign-key constraints because the request is reserved before missing wallets are created. See the [migration](migrations/001.sql).

## Get-or-create and concurrent transfers

```text
Example: Alice has 170 paise, Bob has no wallet, transfer = 50 paise

Client -> POST /transfers with JWT, recipient, amount, and key
  HTTP handler -> assign request ID, verify JWT, validate body
  PostgreSQL   -> BEGIN
               -> reserve (alice, key)
               -> ensure both wallets and lock them in sorted order
               -> check funds against the locked balances
               -> set Alice to 120, credit Bob to 50
               -> save transfer ID and Alice's original new_balance
               -> COMMIT
Client <- 200 OK with transfer ID, new_balance, and X-Request-ID
```

The [HTTP handler](server.js) calls the [wallet transfer logic](wallet.js), which uses one connection from [BEGIN through commit or rollback](db.js).

1. **Reserve the request.** Inside the transaction, insert the sender-scoped key before touching either wallet. A concurrent duplicate waits on the unique constraint and reads the committed outcome. Matching recipient and amount replay that outcome, including a rejection or the original post-transfer balance. Changing either field returns `409`.
2. **Create and lock wallets.** Insert missing rows using `ON CONFLICT DO NOTHING`, backed by the wallet primary key. The preceding existence read lets us log requests that actually lost the insert race. Lock both wallets with `SELECT … FOR UPDATE` in sorted user-ID order, including for transfers in opposite directions.
3. **Decide and commit.** Check funds under the lock. Debit and credit the same integer amount, save the result, and commit together. A rollback discards the reservation and any partial changes. A business rejection saves the reason without moving funds. Missing wallets created before that rejection can persist at zero balance.

The unique constraints and ordered row locks cover these races at PostgreSQL’s default isolation level. Serializable isolation would add serialization-failure retries. Distributed locks would add a dependency and lease failure modes.

## Idempotency

The first transaction stores the sender, key, recipient, and amount before any balance mutation. A concurrent retry waits for the reservation to resolve. Once committed, the saved result determines the response. A retry of an applied transfer returns the same transfer ID and the original post-transfer balance, even if the sender’s current balance has changed. Rejected requests also replay their original rejection. Keys have no automatic expiry, so late retries stay safe at the cost of growing storage.

```text
POST /transfers
  |-- Invalid token or input -------------> 401 or 400
  |-- Key exists
  |     |-- Same recipient and amount ----> replay the stored outcome
  |     `-- Changed recipient or amount --> 409
  `-- New key
        |-- Transfer allowed ------------> commit both balances and result, 200
        |-- Business rule rejects -------> commit the rejection reason, 422
        `-- Database failure or timeout -> 503, retry the same key and payload
```

## Identity and authorization

The server verifies HS256, issuer, audience, expiry, and subject. The verified subject determines the sender and wallet owner. Transfer reads filter by both participants and return `404` to outsiders.

## Edge cases and API responses

An unknown, well-formed recipient gets a zero-balance wallet. Invalid amounts, including zero, negative, and fractional values, return `400` before reserving a key. Insufficient funds, self-transfer, and recipient balance overflow return `422` because the request is valid but fails a transfer rule.

## Consistency and availability

Conservation and retry safety come first. Balance reads use the primary and return committed data, accepting the same availability dependency as writes. Database failures and lock or statement timeouts return `503`. After an ambiguous commit, retry with the same key and payload. A ten-connection pool and bounded connection, statement, and lock waits limit pressure on the primary.

## Containerization and deployment

A multi-stage Node Alpine image runs as a non-root user. Compose starts the app and database, with secrets supplied through environment variables. `/healthz` checks process liveness and `/readyz` queries PostgreSQL. The container health check uses readiness.

## Observability

Structured stdout logs and HTTP responses share a request ID. Public `/logs` retains the last 500 events per process, including applied transfers, insufficient funds, replays, lost wallet-creation races, and auth failures. The public feed omits tokens, user IDs, and request bodies. `/metrics` exposes request counts by route and status, latency buckets for p99, and transfer outcomes. The HTTP error rate comes from status counters.

## Reviewer correctness gate

The take-home deployment enables `POST /seed`. Each call issues five one-hour demo tokens and funds one sender with 170 paise. The other identities start without wallets, so independent runs can exercise first-transfer races without resetting shared data. Run the [reviewer command](README.md#run-the-live-reviewer-test) to check concurrency, retries, overspending, reconciliation, and authorization against the live service.

## AI usage

I made the final architecture and design decisions. I used AI to help implement the design.

## Cost

The Render Blueprint uses the free container service and free managed PostgreSQL plans. Compose supports local development and the application exposes its own logs and metrics, so the reviewer setup requires no paid component. The deployment target is ₹0.
