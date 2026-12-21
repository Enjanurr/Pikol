import pg, { type Pool, type PoolClient } from 'pg';

const { Pool: PgPool } = pg;

function shouldUseSsl(connectionString: string): boolean {
  try {
    const parsed = new URL(connectionString);
    const sslMode = parsed.searchParams.get('sslmode');
    if (sslMode === 'disable') return false;
    if (sslMode === 'require' || sslMode === 'verify-ca' || sslMode === 'verify-full') {
      return true;
    }
    const host = parsed.hostname.toLowerCase();
    return host !== 'localhost' && host !== '127.0.0.1' && host !== '::1';
  } catch {
    return false;
  }
}

export interface CreatePoolOptions {
  max?: number;
  connectionTimeoutMillis?: number;
}

export function createPool(connectionString: string, options: CreatePoolOptions = {}): Pool {
  const useSsl = shouldUseSsl(connectionString);
  return new PgPool({
    connectionString,
    max: options.max ?? 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: options.connectionTimeoutMillis ?? 30_000,
    ssl: useSsl ? { rejectUnauthorized: false } : false,
  });
}

export async function withTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Preserve the original error if rollback also fails.
    }
    throw err;
  } finally {
    client.release();
  }
}
