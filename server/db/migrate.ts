import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { runner } from 'node-pg-migrate';
import { createPool } from '../src/lib/db.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: resolve(__dirname, '../.env') });

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required to run migrations.');
  }

  const pool = createPool(databaseUrl);
  const client = await pool.connect();

  try {
    const executed = await runner({
      dbClient: client,
      dir: resolve(__dirname, 'migrations'),
      direction: 'up',
      migrationsTable: 'pgmigrations',
    });

    // Ensure the migration tracking table itself is also locked down on Supabase Data API.
    await client.query(`
      ALTER TABLE public.pgmigrations ENABLE ROW LEVEL SECURITY;
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
          REVOKE ALL ON TABLE public.pgmigrations FROM anon;
        END IF;
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
          REVOKE ALL ON TABLE public.pgmigrations FROM authenticated;
        END IF;
      END $$;
    `);

    if (executed.length === 0) {
      console.log('Migrations complete: already up to date.');
    } else {
      console.log(
        `Migrations complete: applied ${executed.map((m) => m.name).join(', ')}.`,
      );
    }
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : 'Migration failed';
  console.error(message);
  process.exitCode = 1;
});
