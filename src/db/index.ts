import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

export function isExpectedIdlePoolTermination(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const record = err as { code?: unknown; message?: unknown };
  const code = typeof record.code === 'string' ? record.code : '';
  const message = typeof record.message === 'string' ? record.message : '';
  if (['57P01', '57P02', '57P03', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT'].includes(code)) {
    return true;
  }
  return /terminating connection due to administrator command|connection terminated unexpectedly/i.test(message);
}

export const createPool = () => {
  if (!global._postgresPool) {
    global._postgresPool = new Pool({
      host: process.env.SQL_HOST,
      user: process.env.SQL_USER,
      password: process.env.SQL_PASSWORD,
      database: process.env.SQL_DB_NAME,
      max: 10,
      idleTimeoutMillis: 15000,
      connectionTimeoutMillis: 20000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10000,
    });

    global._postgresPool.on('error', (err) => {
      if (isExpectedIdlePoolTermination(err)) {
        // Cloud SQL scale-to-zero / idle connection recycling; pg.Pool automatically evicts this client.
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      console.error('Unexpected SQL pool client error:', message);
    });
  }
  return global._postgresPool;
};

const pool = createPool();

export const db = drizzle(pool, { schema });

export async function safeDbQuery<T>(fn: () => Promise<T>, message = 'Terjadi kesalahan saat mengakses database.'): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error);
    console.error('Database query failed:', errMsg);
    throw new Error(message, { cause: error });
  }
}
