import type { Pool } from 'pg';
import { withTransaction } from '../../lib/db.js';
import { hashPassword } from '../auth/password.js';
import type { Role } from '../auth/types.js';
import { BookingError } from '../bookings/types.js';
import type { CreateOwnerInput } from './validation.js';

export interface OwnerAccountView {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  role: 'OWNER';
  is_active: boolean;
  created_at: string;
}

interface OwnerRow {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  role: Role;
  is_active: boolean;
  created_at: Date;
}

function toOwnerAccountView(row: OwnerRow): OwnerAccountView {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone,
    role: 'OWNER',
    is_active: row.is_active,
    created_at: row.created_at.toISOString(),
  };
}

function getPgErrorCode(err: unknown): string | null {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : null;
  }
  return null;
}

export async function listOwnerAccounts(pool: Pool): Promise<OwnerAccountView[]> {
  const res = await pool.query<OwnerRow>(
    `SELECT id, name, email, phone, role, is_active, created_at
     FROM public.users
     WHERE role = 'OWNER'
     ORDER BY created_at DESC`,
  );
  return res.rows.map(toOwnerAccountView);
}

export async function createOwnerAccount(
  pool: Pool,
  input: CreateOwnerInput,
): Promise<OwnerAccountView> {
  const passwordHash = await hashPassword(input.password);

  try {
    const res = await pool.query<OwnerRow>(
      `INSERT INTO public.users (name, email, phone, password_hash, role, is_active)
       VALUES ($1, $2, $3, $4, 'OWNER', TRUE)
       RETURNING id, name, email, phone, role, is_active, created_at`,
      [input.name, input.email, input.phone, passwordHash],
    );
    return toOwnerAccountView(res.rows[0]);
  } catch (err) {
    if (getPgErrorCode(err) === '23505') {
      throw new BookingError(409, 'An account with this email already exists.');
    }
    throw err;
  }
}

export async function setOwnerActiveStatus(
  pool: Pool,
  ownerId: string,
  isActive: boolean,
): Promise<OwnerAccountView> {
  return withTransaction(pool, async (client) => {
    const existingRes = await client.query<OwnerRow>(
      `SELECT id, name, email, phone, role, is_active, created_at
       FROM public.users
       WHERE id = $1
       FOR UPDATE`,
      [ownerId],
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      throw new BookingError(404, 'Owner account not found.');
    }
    if (existing.role !== 'OWNER') {
      throw new BookingError(422, 'Only OWNER accounts can be managed from this endpoint.');
    }

    const updatedRes = await client.query<OwnerRow>(
      `UPDATE public.users
       SET is_active = $2
       WHERE id = $1
       RETURNING id, name, email, phone, role, is_active, created_at`,
      [ownerId, isActive],
    );

    // Disabling revokes all active sessions atomically; re-enabling never restores them.
    if (!isActive) {
      await client.query(
        `UPDATE public.refresh_tokens
         SET revoked_at = now(), revoke_reason = 'DISABLED'
         WHERE user_id = $1 AND revoked_at IS NULL`,
        [ownerId],
      );
    }

    return toOwnerAccountView(updatedRes.rows[0]);
  });
}
