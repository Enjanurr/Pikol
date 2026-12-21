import { Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';

export function HomePage() {
  const { user, loading } = useAuth();

  return (
    <section className="card hero-card">
      <h1>Pickle Court</h1>
      <p className="subtitle">Online pickleball court booking with zero double-bookings.</p>

      {loading ? (
        <p className="muted">Loading session...</p>
      ) : user ? (
        <div className="account-summary">
          <p>
            Signed in as <strong>{user.name}</strong> ({user.email})
          </p>
          <p>
            Role: <span className="badge">{user.role}</span>
          </p>
        </div>
      ) : (
        <div className="actions-row">
          <Link className="btn btn-primary" to="/login">
            Sign in
          </Link>
          <Link className="btn btn-secondary" to="/register">
            Create account
          </Link>
        </div>
      )}
    </section>
  );
}
