import pg from 'pg';
import { readFile } from 'node:fs/promises';

export function database() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL required');
  return new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    max: 10,
    connectionTimeoutMillis: 2000,
    statement_timeout: 3000,
    lock_timeout: 2000,
    idle_in_transaction_session_timeout: 5000,
  });
}

export async function transaction(pool, run) {
  const client = await pool.connect();
  let discard;
  try {
    await client.query('BEGIN');
    const result = await run(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (rollbackError) { discard = rollbackError; }
    throw error;
  } finally {
    client.release(discard);
  }
}

export async function migrate(pool) {
  await transaction(pool, async client => {
    await client.query('SELECT pg_advisory_xact_lock(724619)');
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY)');
    const migration = await client.query('INSERT INTO schema_migrations VALUES (1) ON CONFLICT DO NOTHING RETURNING version');
    if (migration.rowCount) await client.query(await readFile(new URL('./migrations/001.sql', import.meta.url), 'utf8'));
  });
}
