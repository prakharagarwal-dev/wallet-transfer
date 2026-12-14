import { database, migrate } from '../db.js';
import { seed } from '../seed.js';

export async function fixture() {
  const secret = Buffer.from(process.env.JWT_SECRET ?? '');
  if (secret.length < 32) throw new Error('JWT_SECRET must be at least 32 bytes');
  const pool = database();
  try {
    await migrate(pool);
    const { a, b, sender, recipient, outsider } = await seed(pool, secret);
    return [a, b, sender, recipient, outsider];
  } finally {
    await pool.end();
  }
}
