# Wallet Transfer API

A Node.js and PostgreSQL service for peer-to-peer transfers in integer paise.

[Live API](https://wallet-transfer-6f39.onrender.com) · [Readiness](https://wallet-transfer-6f39.onrender.com/readyz) · [Public logs](https://wallet-transfer-6f39.onrender.com/logs) · [Metrics](https://wallet-transfer-6f39.onrender.com/metrics) · [Design and diagrams](DESIGN.md)

## Run the live reviewer test

From the repository root with Node.js 22, run:

```sh
node scripts/burst.js https://wallet-transfer-6f39.onrender.com
```

The script uses `POST /seed` to get fresh demo users for each run. It checks concurrent wallet creation, retries, overspending, balance reconciliation, and authorization. No fixture file or dependency installation is required.

## Run locally

With Docker Compose installed, create `.env` once, then start the app and database.

```sh
(umask 077; set -o noclobber; printf 'POSTGRES_PASSWORD=%s\nJWT_SECRET=%s\n' "$(openssl rand -hex 24)" "$(openssl rand -hex 32)" > .env)
docker compose up --build --wait
docker compose exec -T app npm test
```

The local API is available at `http://localhost:8080`.

## API

Send `Authorization: Bearer <token>` on wallet and transfer requests. For an idempotent retry, resend the same key and payload.

| Method | Endpoint | Purpose |
| --- | --- | --- |
| POST | `/accounts` | Get or create your wallet |
| GET | `/accounts/me` | Read your balance in paise |
| POST | `/transfers` | Send `to_user`, `amount_paise`, and `idempotency_key`. Returns `transfer_id` and `new_balance` |
| GET | `/transfers/{id}` | Read a transfer as its sender or recipient |
| POST | `/seed` | Create isolated test identities and fund one demo wallet when `ENABLE_SEED=true` |
| GET | `/healthz` | Check process liveness |
| GET | `/readyz` | Check PostgreSQL readiness |
| GET | `/logs` | Read recent structured events when `PUBLIC_LOGS=true` |
| GET | `/metrics` | Read Prometheus counters and latency buckets |

For manual testing, import the [Thunder Client collection](thunder-wallet-transfer.json) and the [Development](thunder-development.json) and [Production](thunder-production.json) environments. Set `wallet_token` to a JWT for the active environment.

## Deploy

The [Render Blueprint](render.yaml) provisions the Docker service and managed PostgreSQL. It enables `/seed` for the assessment deployment. Keep seeding disabled on other deployments.
