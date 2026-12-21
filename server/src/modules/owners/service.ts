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
  venue_id: string | null;
  venue_name: string | null;
  venue_location: string | null;
  created_at: string;
}

export interface CreatedOwnerVenueView {
  id: string;
  owner_id: string;
  name: string;
  location: string;
  payment_instructions: string | null;
  created_at: string;
  updated_at: string;
}

interface OwnerRow {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  role: Role;
  is_active: boolean;
  venue_id: string | null;
  venue_name: string | null;
  venue_location: string | null;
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
    venue_id: row.venue_id,
    venue_name: row.venue_name,
    venue_location: row.venue_location,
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
    `SELECT
       u.id,
       u.name,
       u.email,
       u.phone,
       u.role,
       u.is_active,
       v.id AS venue_id,
       v.name AS venue_name,
       v.location AS venue_location,
       u.created_at
     FROM public.users u
     LEFT JOIN public.venues v ON v.owner_id = u.id
     WHERE u.role = 'OWNER'
     ORDER BY u.created_at DESC`,
  );
  return res.rows.map(toOwnerAccountView);
}

export async function createOwnerAccount(
  pool: Pool,
  input: CreateOwnerInput,
): Promise<{ owner: OwnerAccountView; venue: CreatedOwnerVenueView }> {
  const passwordHash = await hashPassword(input.password);

  try {
    return await withTransaction(pool, async (client) => {
      const userRes = await client.query<{
        id: string;
        name: string;
        email: string;
        phone: string | null;
        role: Role;
        is_active: boolean;
        created_at: Date;
      }>(
        `INSERT INTO public.users (name, email, phone, password_hash, role, is_active)
         VALUES ($1, $2, $3, $4, 'OWNER', TRUE)
         RETURNING id, name, email, phone, role, is_active, created_at`,
        [input.name, input.email, input.phone, passwordHash],
      );
      const userRow = userRes.rows[0];

      const venueRes = await client.query<{
        id: string;
        owner_id: string;
        name: string;
        location: string;
        payment_instructions: string | null;
        created_at: Date;
        updated_at: Date;
      }>(
        `INSERT INTO public.venues (owner_id, name, location, payment_instructions)
         VALUES ($1, $2, $3, $4)
         RETURNING id, owner_id, name, location, payment_instructions, created_at, updated_at`,
        [userRow.id, input.venue_name, input.venue_location, input.payment_instructions],
      );
      const venueRow = venueRes.rows[0];

      await client.query(
        `INSERT INTO public.venue_settings (venue_id) VALUES ($1)`,
        [venueRow.id],
      );

      return {
        owner: toOwnerAccountView({
          ...userRow,
          venue_id: venueRow.id,
          venue_name: venueRow.name,
          venue_location: venueRow.location,
        }),
        venue: {
          ...venueRow,
          created_at: venueRow.created_at.toISOString(),
          updated_at: venueRow.updated_at.toISOString(),
        },
      };
    });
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
    const existingRes = await client.query<{
      id: string;
      role: Role;
    }>(
      `SELECT id, role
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

    await client.query(
      `UPDATE public.users
       SET is_active = $2
       WHERE id = $1`,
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

    const updatedRes = await client.query<OwnerRow>(
      `SELECT
         u.id,
         u.name,
         u.email,
         u.phone,
         u.role,
         u.is_active,
         v.id AS venue_id,
         v.name AS venue_name,
         v.location AS venue_location,
         u.created_at
       FROM public.users u
       LEFT JOIN public.venues v ON v.owner_id = u.id
       WHERE u.id = $1`,
      [ownerId],
    );

    return toOwnerAccountView(updatedRes.rows[0]);
  });
}
