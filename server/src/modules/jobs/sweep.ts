import { createHash, timingSafeEqual } from 'node:crypto';
import type { Pool } from 'pg';

export interface SweepResult {
  expiredCount: number;
  completedCount: number;
}

export function verifySweepSecret(
  expected: string | undefined,
  provided: string | undefined,
): boolean {
  if (!expected || !provided) return false;
  const a = createHash('sha256').update(expected, 'utf8').digest();
  const b = createHash('sha256').update(provided, 'utf8').digest();
  return timingSafeEqual(a, b);
}

export async function runSweep(pool: Pool): Promise<SweepResult> {
  const expiredRes = await pool.query(
    `UPDATE public.bookings
     SET status = 'EXPIRED', updated_at = now()
     WHERE status = 'PENDING' AND expires_at <= now()`,
  );

  const completedRes = await pool.query(
    `UPDATE public.bookings
     SET status = 'COMPLETED', updated_at = now()
     WHERE status = 'CONFIRMED' AND end_at <= now()`,
  );

  return {
    expiredCount: expiredRes.rowCount ?? 0,
    completedCount: completedRes.rowCount ?? 0,
  };
}
