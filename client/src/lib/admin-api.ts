import { ApiError, apiFetch } from './api-client';

export interface OwnerAccount {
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

async function readError(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { error?: unknown };
    if (typeof data?.error === 'string' && data.error.trim().length > 0) {
      return data.error;
    }
  } catch {
    // Non-JSON response
  }
  return fallback;
}

export async function fetchAdminOwners(): Promise<OwnerAccount[]> {
  const res = await apiFetch('/api/admin/owners', { method: 'GET' });
  if (!res.ok) {
    throw new ApiError(res.status, await readError(res, 'Failed to load owner accounts.'));
  }
  const data = (await res.json()) as { owners: OwnerAccount[] };
  return data.owners;
}

export async function createAdminOwner(payload: {
  name: string;
  email: string;
  password: string;
  phone?: string | null;
  venue_name: string;
  venue_location?: string;
  payment_instructions?: string | null;
}): Promise<OwnerAccount> {
  const res = await apiFetch('/api/admin/owners', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new ApiError(res.status, await readError(res, 'Failed to create owner account.'));
  }
  const data = (await res.json()) as { owner: OwnerAccount };
  return data.owner;
}

export async function setAdminOwnerActive(
  ownerId: string,
  isActive: boolean,
): Promise<OwnerAccount> {
  const res = await apiFetch(`/api/admin/owners/${encodeURIComponent(ownerId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ is_active: isActive }),
  });
  if (!res.ok) {
    throw new ApiError(res.status, await readError(res, 'Failed to update owner account.'));
  }
  const data = (await res.json()) as { owner: OwnerAccount };
  return data.owner;
}
