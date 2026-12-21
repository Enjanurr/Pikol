export type Role = 'BOOKER' | 'OWNER' | 'ADMIN';

export interface User {
  id: string;
  name: string;
  email: string;
  role: Role;
}

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type AuthBroadcastMessage =
  | { type: 'AUTH_REFRESHED' }
  | { type: 'AUTH_LOGOUT' }
  | { type: 'AUTH_CHANGED' };

const AUTH_CHANNEL_NAME = 'pc-auth';
const REFRESH_LOCK_NAME = 'pc-auth-refresh';

const NO_REFRESH_PATHS = new Set([
  '/api/auth/login',
  '/api/auth/register',
  '/api/auth/refresh',
  '/api/auth/logout',
]);

let inFlightRefresh: Promise<boolean> | null = null;
let authChannel: BroadcastChannel | null = null;

export function getAuthChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  if (!authChannel) {
    authChannel = new BroadcastChannel(AUTH_CHANNEL_NAME);
  }
  return authChannel;
}

export function broadcastAuthEvent(message: AuthBroadcastMessage): void {
  const ch = getAuthChannel();
  if (ch) {
    ch.postMessage(message);
  }
}

export function getSafeRedirectPath(raw: string | null | undefined): string {
  if (!raw) return '/';
  if (!raw.startsWith('/') || raw.startsWith('//')) return '/';
  return raw;
}

async function performRefreshRequest(): Promise<boolean> {
  try {
    const res = await fetch('/api/auth/refresh', {
      method: 'POST',
      credentials: 'include',
    });
    if (res.ok) {
      broadcastAuthEvent({ type: 'AUTH_REFRESHED' });
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export async function refreshSessionSingleFlight(): Promise<boolean> {
  if (inFlightRefresh) {
    return inFlightRefresh;
  }

  const run = async (): Promise<boolean> => {
    if (typeof navigator !== 'undefined' && navigator.locks?.request) {
      return navigator.locks.request(REFRESH_LOCK_NAME, async () => performRefreshRequest());
    }
    return performRefreshRequest();
  };

  inFlightRefresh = run().finally(() => {
    inFlightRefresh = null;
  });

  return inFlightRefresh;
}

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { error?: unknown };
    if (typeof data?.error === 'string' && data.error.trim().length > 0) {
      return data.error;
    }
  } catch {
    // Non-JSON error response.
  }
  return fallback;
}

export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const makeRequest = () =>
    fetch(path, {
      ...init,
      headers,
      credentials: 'include',
    });

  let res = await makeRequest();

  if (res.status === 401 && !NO_REFRESH_PATHS.has(path)) {
    const refreshed = await refreshSessionSingleFlight();
    if (refreshed) {
      res = await makeRequest();
    } else {
      broadcastAuthEvent({ type: 'AUTH_LOGOUT' });
    }
  }

  return res;
}

export async function apiMe(): Promise<User | null> {
  const res = await apiFetch('/api/auth/me', { method: 'GET' });
  if (res.status === 401) {
    return null;
  }
  if (!res.ok) {
    throw new ApiError(res.status, await readErrorMessage(res, 'Failed to load account.'));
  }
  return (await res.json()) as User;
}

export interface RegisterPayload {
  name: string;
  email: string;
  password: string;
  phone?: string;
}

export async function apiRegister(payload: RegisterPayload): Promise<User> {
  const res = await apiFetch('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new ApiError(res.status, await readErrorMessage(res, 'Registration failed.'));
  }
  const data = (await res.json()) as { user: User };
  broadcastAuthEvent({ type: 'AUTH_CHANGED' });
  return data.user;
}

export interface LoginPayload {
  email: string;
  password: string;
}

export async function apiLogin(payload: LoginPayload): Promise<User> {
  const res = await apiFetch('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new ApiError(res.status, await readErrorMessage(res, 'Invalid email or password.'));
  }
  const data = (await res.json()) as { user: User };
  broadcastAuthEvent({ type: 'AUTH_CHANGED' });
  return data.user;
}

export async function apiLogout(): Promise<void> {
  await apiFetch('/api/auth/logout', { method: 'POST' });
  broadcastAuthEvent({ type: 'AUTH_LOGOUT' });
}
