import type { ReactNode } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import type { Role } from '../lib/api-client';

interface ProtectedRouteProps {
  allowedRoles: readonly Role[];
  children: ReactNode;
}

export function ProtectedRoute({ allowedRoles, children }: ProtectedRouteProps) {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <section className="card status-card" aria-busy="true">
        <p>Checking your session...</p>
      </section>
    );
  }

  if (!user) {
    const nextPath = `${location.pathname}${location.search}`;
    return <Navigate to={`/login?next=${encodeURIComponent(nextPath)}`} replace />;
  }

  if (!allowedRoles.includes(user.role)) {
    return (
      <section className="card status-card" role="alert">
        <h1>Not authorized</h1>
        <p>Your account ({user.role}) does not have permission to view this page.</p>
        <Link className="btn btn-secondary" to="/">
          Back to home
        </Link>
      </section>
    );
  }

  return <>{children}</>;
}
