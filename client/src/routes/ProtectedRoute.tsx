import type { ReactNode } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import type { Role } from '../lib/api-client';
import { BTN_SECONDARY, CARD_CLASS } from '../lib/ui';

interface ProtectedRouteProps {
  allowedRoles: readonly Role[];
  children: ReactNode;
}

export function ProtectedRoute({ allowedRoles, children }: ProtectedRouteProps) {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <section className={`${CARD_CLASS} mx-auto max-w-md p-6`} aria-busy="true">
        <div className="flex items-center gap-3">
          <span
            className="h-5 w-5 animate-spin rounded-full border-2 border-brand border-t-transparent"
            aria-hidden="true"
          />
          <p className="m-0 text-sm text-ink-secondary">Checking your session...</p>
        </div>
      </section>
    );
  }

  if (!user) {
    const nextPath = `${location.pathname}${location.search}`;
    return <Navigate to={`/login?next=${encodeURIComponent(nextPath)}`} replace />;
  }

  if (!allowedRoles.includes(user.role)) {
    return (
      <section className={`${CARD_CLASS} mx-auto max-w-lg p-6 sm:p-8`} role="alert">
        <h1 className="m-0 text-2xl font-bold text-ink">Access restricted</h1>
        <p className="mt-2 text-sm leading-relaxed text-ink-muted">
          Your {user.role.toLowerCase()} account does not have permission to open this page. Return
          to court availability or use a link in your menu.
        </p>
        <div className="mt-5">
          <Link className={BTN_SECONDARY} to="/">
            Go to availability
          </Link>
        </div>
      </section>
    );
  }

  return <>{children}</>;
}
