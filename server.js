import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { jwtVerify } from 'jose';
import { Counter, Histogram, register } from 'prom-client';
import { database, migrate } from './db.js';
import { seed } from './seed.js';
import { account, ensureWallet, transfer, validUser } from './wallet.js';

const secret = Buffer.from(process.env.JWT_SECRET ?? '');
if (secret.length < 32) throw new Error('JWT_SECRET must be at least 32 bytes');
const pool = database();
const seedEnabled = process.env.ENABLE_SEED === 'true';
const publicLogs = process.env.PUBLIC_LOGS === 'true' ? [] : null;
const log = (event, fields = {}) => {
  const line = JSON.stringify({ time: new Date().toISOString(), event, ...fields });
  console.log(line);
  if (publicLogs && fields.route !== '/logs') {
    publicLogs.push(line);
    if (publicLogs.length > 500) publicLogs.shift();
  }
};
pool.on('error', error => log('idle_database_error', { code: error.code }));
await migrate(pool);

const requests = new Counter({ name: 'wallet_http_requests_total', help: 'HTTP responses by route and status', labelNames: ['route', 'status'] });
const latency = new Histogram({ name: 'wallet_http_duration_seconds', help: 'HTTP latency (use histogram_quantile for p99)', labelNames: ['route'], buckets: [.005, .01, .025, .05, .1, .25, .5, 1, 2, 5, 15] });
const transfers = new Counter({ name: 'wallet_transfer_outcomes_total', help: 'Transfer request outcomes', labelNames: ['outcome'] });
const routes = new Set(['/accounts','/accounts/me','/transfers','/healthz','/readyz','/metrics','/logs','/seed']);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const rejectionStatus = { self_transfer: 422, insufficient_funds: 422, balance_limit: 422 };

async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 8192) {
      req.resume();
      return null;
    }
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString()); } catch { return null; }
}

const server = createServer(async (req, res) => {
  const request_id = randomUUID();
  const path = req.url.split('?')[0];
  const id = path.startsWith('/transfers/') ? path.slice('/transfers/'.length) : '';
  const route = routes.has(path) ? path : uuid.test(id) ? '/transfers/:id' : 'unknown';
  const event = (name, fields) => log(name, { request_id, ...fields });
  const end = latency.startTimer({ route });
  res.setHeader('x-request-id', request_id);
  res.setHeader('cache-control', 'no-store');
  res.on('finish', () => {
    const duration = end();
    requests.inc({ route, status: res.statusCode });
    event('http_request', { method: req.method, route, status: res.statusCode, duration_ms: duration * 1000 });
  });
  const send = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const fail = (status, error) => send(status, { error });
  const get = req.method === 'GET';
  const post = req.method === 'POST';
  try {
    if (get && path === '/healthz') return send(200, { status: 'ok' });
    if (get && path === '/readyz') {
      try { await pool.query('SELECT 1'); } catch { return fail(503, 'database_unavailable'); }
      return send(200, { status: 'ready' });
    }
    if (get && path === '/logs' && publicLogs) {
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      return res.end(publicLogs.length ? publicLogs.join('\n') + '\n' : '');
    }
    if (get && path === '/metrics') {
      res.writeHead(200, { 'content-type': register.contentType });
      return res.end(await register.metrics());
    }
    if (post && path === '/seed' && seedEnabled) {
      const result = await seed(pool, secret);
      event('test_run_seeded');
      return send(201, result);
    }
    if (!(post && ['/accounts', '/transfers'].includes(path)) &&
        !(get && (path === '/accounts/me' || route === '/transfers/:id'))) return fail(404, 'not_found');

    let user;
    try {
      const token = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
      const { payload } = await jwtVerify(token, secret, {
        algorithms: ['HS256'], issuer: 'wallet-transfer', audience: 'wallet-api', requiredClaims: ['sub', 'exp'],
      });
      if (!validUser(payload.sub)) throw new Error('invalid subject');
      user = payload.sub;
    } catch {
      event('auth_failed');
      res.setHeader('www-authenticate', 'Bearer');
      return fail(401, 'invalid_token');
    }
    if (post && path === '/accounts') await ensureWallet(pool, user, event);
    if (path === '/accounts' || path === '/accounts/me') {
      const result = await account(pool, user);
      return result ? send(200, result) : fail(404, 'wallet_not_found');
    }
    if (get) {
      const { rows: [row] } = await pool.query(
        `SELECT transfer_id, sender AS from_user, recipient AS to_user, amount AS amount_paise
         FROM transfer_requests WHERE transfer_id=$1 AND (sender=$2 OR recipient=$2)`, [id, user],
      );
      return row ? send(200, { ...row, amount_paise: Number(row.amount_paise) }) : fail(404, 'not_found');
    }
    const body = await readBody(req);
    const { to_user, amount_paise, idempotency_key } = body ?? {};
    if (!validUser(to_user) || !Number.isSafeInteger(amount_paise) || amount_paise <= 0 ||
        typeof idempotency_key !== 'string' || !/^[!-~]{1,128}$/.test(idempotency_key) ||
        Object.keys(body).length !== 3) {
      transfers.inc({ outcome: 'invalid_request' });
      return fail(400, 'invalid_transfer');
    }
    const [outcome, result] = await transfer(pool, user, to_user, amount_paise, idempotency_key, event);
    transfers.inc({ outcome: result?.rejection && outcome !== 'idempotent_replay' ? result.rejection : outcome });
    event(outcome, { transfer_id: result?.transfer_id, reason: result?.rejection });
    if (outcome === 'idempotency_conflict') return fail(409, outcome);
    if (result.rejection) return fail(rejectionStatus[result.rejection], result.rejection);
    return send(200, { transfer_id: result.transfer_id, new_balance: Number(result.new_balance) });
  } catch (error) {
    event('request_failed', { code: error.code });
    if (!res.headersSent) fail(503, 'temporarily_unavailable');
    else res.destroy();
  }
});
server.requestTimeout = 15000;
server.listen(Number(process.env.PORT ?? 8080), '0.0.0.0');
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => server.close(() => pool.end()));
