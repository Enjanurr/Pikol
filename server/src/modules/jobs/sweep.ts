import { createHash, timingSafeEqual } from 'node:crypto';
import type { Pool } from 'pg';
import { runBookingMaintenanceSweep } from '../bookings/service.js';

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
  return await runBookingMaintenanceSweep(pool);
}
