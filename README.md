# Wallet Transfer API

A Node.js service backed by PostgreSQL. Wallets hold integer paise. Identity comes from a signed bearer token.

[Live API readiness](https://wallet-transfer-6f39.onrender.com/readyz) · [Public JSON logs](https://wallet-transfer-6f39.onrender.com/logs) · [Prometheus metrics](https://wallet-transfer-6f39.onrender.com/metrics)

## Run locally

With Docker and Compose installed, generate local configuration once and launch the stack.

```sh
umask 077
printf 'POSTGRES_PASSWORD=%s\nJWT_SECRET=%s\n' "$(openssl rand -hex 24)" "$(openssl rand -hex 32)" > .env
docker compose up --build --wait
```

Run the integration gate in one command. It provisions fresh demo identities and an opening balance in the local database.

```sh
docker compose exec -T app npm test
```

## API

Send `Authorization: Bearer <token>` for wallet and transfer calls. The operator issues HS256 JWTs with issuer `wallet-transfer`, audience `wallet-api`, an expiration and a subject containing 1–128 ASCII letters, digits, dots, underscores or hyphens.

| Method | Path | Result |
| --- | --- | --- |
| POST | `/accounts` | Get or create your wallet and return `{"balance":0}` for a new wallet |
| GET | `/accounts/me` | Current balance in paise, or 404 if absent |
| POST | `/transfers` | Accepts `{"to_user":"bob","amount_paise":50,"idempotency_key":"example"}` and returns `transfer_id` and `new_balance` |
| GET | `/transfers/{id}` | Returns `transfer_id`, `from_user`, `to_user`, and `amount_paise` to participants |
| GET | `/healthz` | Process liveness |
| GET | `/readyz` | Database readiness |
| GET | `/metrics` | Prometheus counters and latency histogram |
| POST | `/seed` | Creates isolated test identities and funds one demo wallet when `ENABLE_SEED=true` |
| GET | `/logs` | Recent structured events when `PUBLIC_LOGS=true` |

Errors are JSON objects with an `error` field. Transfer retries use the same key and payload after a timeout or 503. Keys are case-sensitive and accept 1–128 visible ASCII characters.

### Thunder Client

Import [Wallet Transfer API](thunder-wallet-transfer.json) from **Collections → Import**.
Import [Development](thunder-development.json) and [Production](thunder-production.json)
from **Env → Import**, then set the environment you want to use as active. All requests
use the active environment’s `base_url`. Set `wallet_token` in Thunder Client for
authenticated requests and fill in the transfer variables as needed.

## Deploy a container

The included [Render Blueprint](render.yaml) provisions the Docker web service and managed PostgreSQL on the free plans. Import this repository as a Blueprint in the [Render dashboard](https://dashboard.render.com). Render generates the signing secret and injects the database connection over its private network. The public logs link is the service's HTTPS URL followed by `/logs`. Free Render databases expire after 30 days. For a longer-lived demo, configure the web service with a separate managed PostgreSQL provider. [Render free tier](https://render.com/docs/free)

Build the checked-in Dockerfile on a container host and attach a managed PostgreSQL database. Set `DATABASE_URL` to its TLS connection string, set a randomly generated `JWT_SECRET` of at least 32 bytes in the host secret store, and configure the host to probe `/readyz`. The process listens on the injected `PORT`, default 8080. Migrations run at startup under a PostgreSQL advisory lock. Set `PUBLIC_LOGS=true` to expose the public logs link at `https://<host>/logs`.

For the live reviewer gate, run this from the repository with Node 22.

```sh
node scripts/burst.js https://wallet-transfer-6f39.onrender.com
```

The script calls `POST /seed` once per run to get five fresh test identities and
one 170-paise opening balance. Tokens expire after one hour. The other four
identities start without wallets. Set `ENABLE_SEED=true` only on a demo or test
deployment. Compose and the take-home Render Blueprint enable it.

For p99 use `histogram_quantile(0.99, sum by (le) (rate(wallet_http_duration_seconds_bucket[5m])))`. For HTTP server error rate divide `sum(rate(wallet_http_requests_total{status=~"5.."}[5m]))` by `sum(rate(wallet_http_requests_total[5m]))`. Transfer outcomes are counted in `wallet_transfer_outcomes_total`.

See [DESIGN.md](DESIGN.md) for the take-home write-up.
