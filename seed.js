import { randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';

export const openingBalance = 170;

export async function seed(pool, secret) {
  const identities = await Promise.all(Array.from({ length: 5 }, async () => {
    const user = randomUUID();
    const token = await new SignJWT({}).setProtectedHeader({ alg: 'HS256' })
      .setSubject(user).setIssuer('wallet-transfer').setAudience('wallet-api')
      .setIssuedAt().setExpirationTime('1h').sign(secret);
    return { user, token };
  }));
  await pool.query('INSERT INTO wallets (user_id,balance) VALUES ($1,$2)', [identities[2].user, openingBalance]);
  const [a, b, sender, recipient, outsider] = identities;
  return { a, b, sender, recipient, outsider, openingBalance };
}
