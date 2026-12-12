import { randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import { database, migrate } from '../db.js';

export const openingBalance = 170;

export async function fixture() {
  const secret = Buffer.from(process.env.JWT_SECRET ?? '');
  if (secret.length < 32) throw new Error('JWT_SECRET must be at least 32 bytes');
  const pool = database();
  const identities = await Promise.all(Array.from({ length: 5 }, async () => {
    const user = randomUUID();
    const token = await new SignJWT({}).setProtectedHeader({ alg: 'HS256' })
      .setSubject(user).setIssuer('wallet-transfer').setAudience('wallet-api')
      .setIssuedAt().setExpirationTime('1h').sign(secret);
    return { user, token };
  }));
  try {
    await migrate(pool);
    await pool.query('INSERT INTO wallets (user_id,balance) VALUES ($1,$2)', [identities[2].user, openingBalance]);
    return identities;
  } finally {
    await pool.end();
  }
}
