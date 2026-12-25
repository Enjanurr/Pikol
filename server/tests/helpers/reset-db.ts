import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = resolve(__dirname, '../../db/migrations');

export async function applyCoreMigrations(pool: Pool): Promise<void> {
  const authSql = (await readFile(resolve(MIGRATIONS_DIR, '0001_phase1_auth.sql'), 'utf8')).split(
    '-- Down Migration',
  )[0];
  await pool.query(
    authSql
      .replace('CREATE TABLE public.users', 'CREATE TABLE IF NOT EXISTS public.users')
      .replace(
        'CREATE TABLE public.refresh_tokens',
        'CREATE TABLE IF NOT EXISTS public.refresh_tokens',
      )
      .replaceAll('CREATE UNIQUE INDEX ', 'CREATE UNIQUE INDEX IF NOT EXISTS ')
      .replaceAll('CREATE INDEX ', 'CREATE INDEX IF NOT EXISTS '),
  );

  await pool.query(
    'DROP TABLE IF EXISTS public.booking_audit_logs, public.bookings, public.courts, public.venue_settings, public.venues CASCADE',
  );
  await pool.query('DROP FUNCTION IF EXISTS public.prevent_booking_audit_logs_mutation()');

  for (const filename of [
    '0002_slice1_bookings.sql',
    '0003_court_owner_scoping.sql',
    '0004_multi_owner_venues.sql',
    '0005_split_hour_bookings.sql',
    '0006_booking_audit_trail.sql',
  ]) {
    const sql = (await readFile(resolve(MIGRATIONS_DIR, filename), 'utf8')).split(
      '-- Down Migration',
    )[0];
    await pool.query(sql);
  }
}

/**
 * Privileged test-only database reset.
 * Temporarily disables the statement-level TRUNCATE guard on public.booking_audit_logs
 * inside a single transaction, truncates all test tables, and immediately re-enables
 * the guard before committing. Row-level UPDATE/DELETE guards remain enabled at all times.
 */
export async function resetTestDatabase(pool: Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existsRes = await client.query<{
      has_audit: boolean;
      has_bookings: boolean;
    }>(
      `SELECT
         to_regclass('public.booking_audit_logs') IS NOT NULL AS has_audit,
         to_regclass('public.bookings') IS NOT NULL AS has_bookings`,
    );
    const { has_audit: hasAuditTable, has_bookings: hasBookingsTable } = existsRes.rows[0] ?? {
      has_audit: false,
      has_bookings: false,
    };

    if (hasAuditTable) {
      await client.query(
        'ALTER TABLE public.booking_audit_logs DISABLE TRIGGER booking_audit_logs_no_truncate',
      );
      await client.query(
        'TRUNCATE TABLE public.booking_audit_logs, public.bookings, public.courts, public.venue_settings, public.venues, public.refresh_tokens, public.users RESTART IDENTITY CASCADE',
      );
      await client.query(
        'ALTER TABLE public.booking_audit_logs ENABLE TRIGGER booking_audit_logs_no_truncate',
      );
    } else if (hasBookingsTable) {
      await client.query(
        'TRUNCATE TABLE public.bookings, public.courts, public.venue_settings, public.venues, public.refresh_tokens, public.users RESTART IDENTITY CASCADE',
      );
    } else {
      await client.query('TRUNCATE TABLE public.refresh_tokens, public.users RESTART IDENTITY CASCADE');
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
