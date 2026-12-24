import { Link } from 'react-router-dom';
import { PickleLogo } from '../../components/Icons';
import { useAuth } from '../../context/AuthContext';
import { BTN_PRIMARY, BTN_SECONDARY, CARD_CLASS } from '../../lib/ui';

export function HomePage() {
  const { user, loading } = useAuth();

  return (
    <section className={`${CARD_CLASS} mx-auto w-full max-w-md space-y-5 p-6 sm:p-8`}>
      <div className="flex items-center gap-3">
        <PickleLogo className="h-10 w-10 shrink-0" />
        <div>
          <h1 className="m-0 text-2xl font-bold text-ink">Pickle Court</h1>
          <p className="mt-0.5 text-sm text-ink-muted">
            Online pickleball court booking with zero double-bookings.
          </p>
        </div>
      </div>

      {loading ? (
        <p className="m-0 text-sm text-ink-muted">Loading session...</p>
      ) : user ? (
        <div className="space-y-2 rounded-lg border border-border bg-surface-subtle p-4 text-sm">
          <p className="m-0 text-ink">
            Signed in as <strong>{user.name}</strong> ({user.email})
          </p>
          <p className="m-0 text-ink-secondary">
            Role:{' '}
            <span className="inline-flex rounded-full border border-[#b5dec9] bg-brand-soft px-2.5 py-0.5 text-xs font-semibold text-brand">
              {user.role}
            </span>
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-2.5 sm:flex-row">
          <Link className={`${BTN_PRIMARY} flex-1`} to="/login">
            Sign in
          </Link>
          <Link className={`${BTN_SECONDARY} flex-1`} to="/register">
            Create account
          </Link>
        </div>
      )}
    </section>
  );
}
