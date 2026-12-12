import { randomUUID } from 'node:crypto';
import { transaction } from './db.js';

export const validUser = value => typeof value === 'string' && /^[a-zA-Z0-9._-]{1,128}$/.test(value);

export async function ensureWallet(client, user, event) {
  const existing = await client.query('SELECT 1 FROM wallets WHERE user_id = $1', [user]);
  if (existing.rowCount) return;
  const created = await client.query('INSERT INTO wallets (user_id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING 1', [user]);
  if (!created.rowCount) event('wallet_creation_race_lost');
}

export async function account(client, user) {
  const { rows } = await client.query('SELECT balance FROM wallets WHERE user_id = $1', [user]);
  return rows.length ? { balance: Number(rows[0].balance) } : null;
}

export function transfer(pool, sender, recipient, amount, key, event) {
  return transaction(pool, async client => {
    // The unique key reserves the request even while its outcome is being computed.
    const request = await client.query(
      `INSERT INTO transfer_requests (sender, request_key, recipient, amount, rejection)
       VALUES ($1,$2,$3,$4,'pending') ON CONFLICT (sender,request_key) DO NOTHING RETURNING 1`,
      [sender, key, recipient, amount],
    );
    if (!request.rowCount) {
      const { rows: [prior] } = await client.query(
        'SELECT * FROM transfer_requests WHERE sender=$1 AND request_key=$2', [sender, key],
      );
      if (prior.recipient !== recipient || Number(prior.amount) !== amount) return ['idempotency_conflict'];
      return ['idempotent_replay', prior];
    }

    // Acquire wallet insertion and row locks in the same order for all transfers.
    const wallets = Object.create(null);
    for (const user of [...new Set([sender, recipient])].sort()) {
      if (sender === recipient) break;
      await ensureWallet(client, user, event);
      const { rows: [row] } = await client.query('SELECT balance FROM wallets WHERE user_id=$1 FOR UPDATE', [user]);
      wallets[user] = BigInt(row.balance);
    }

    const delta = BigInt(amount);
    let rejection;
    if (sender === recipient) rejection = 'self_transfer';
    else if (wallets[sender] < delta) rejection = 'insufficient_funds';
    else if (wallets[recipient] + delta > BigInt(Number.MAX_SAFE_INTEGER)) rejection = 'balance_limit';
    if (rejection) {
      await client.query('UPDATE transfer_requests SET rejection=$3 WHERE sender=$1 AND request_key=$2', [sender, key, rejection]);
      return ['transfer_rejected', { rejection }];
    }

    const transfer_id = randomUUID();
    const new_balance = Number(wallets[sender] - delta);
    await client.query('UPDATE wallets SET balance=$2 WHERE user_id=$1', [sender, new_balance]);
    await client.query('UPDATE wallets SET balance=balance+$2 WHERE user_id=$1', [recipient, amount]);
    await client.query(
      'UPDATE transfer_requests SET transfer_id=$3,new_balance=$4,rejection=NULL WHERE sender=$1 AND request_key=$2',
      [sender, key, transfer_id, new_balance],
    );
    return ['transfer_applied', { transfer_id, new_balance }];
  });
}
