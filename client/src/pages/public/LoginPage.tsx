import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { Alert } from '../../components/Alert';
import { PickleLogo } from '../../components/Icons';
import { useAuth } from '../../context/AuthContext';
import { ApiError, getSafeRedirectPath } from '../../lib/api-client';
import { BTN_PRIMARY, CARD_CLASS, CONTROL_CLASS, LABEL_CLASS } from '../../lib/ui';

export function LoginPage() {
  const { user, loading, login } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const redirectTo = getSafeRedirectPath(searchParams.get('next'));

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!loading && user) {
    return <Navigate to={redirectTo} replace />;
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);

    if (!email.trim() || !password) {
      setError('Enter your email and password to sign in.');
      return;
    }

    setSubmitting(true);
    try {
      await login({ email: email.trim(), password });
      navigate(redirectTo, { replace: true });
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Unable to sign in right now. Try again in a moment.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className={`${CARD_CLASS} mx-auto w-full max-w-md p-6 sm:p-8`}>
      <div className="mb-6 flex items-center gap-3">
        <PickleLogo className="h-10 w-10 shrink-0" />
        <div>
          <h1 className="m-0 text-2xl font-bold text-ink">Sign in</h1>
          <p className="mt-0.5 text-sm text-ink-muted">Access your Pickle Court account.</p>
        </div>
      </div>

      {error && (
        <Alert variant="error" className="mb-5">
          {error}
        </Alert>
      )}

      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="login-email" className={LABEL_CLASS}>
            Email
          </label>
          <input
            id="login-email"
            name="email"
            type="email"
            autoComplete="email"
            className={CONTROL_CLASS}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            disabled={submitting}
            placeholder="you@example.com"
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor="login-password" className={LABEL_CLASS}>
            Password
          </label>
          <input
            id="login-password"
            name="password"
            type="password"
            autoComplete="current-password"
            className={CONTROL_CLASS}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            disabled={submitting}
          />
        </div>

        <button type="submit" className={`${BTN_PRIMARY} w-full`} disabled={submitting}>
          {submitting ? 'Signing in...' : 'Sign in'}
        </button>
      </form>

      <p className="mt-6 text-center text-sm text-ink-muted">
        New to Pickle Court?{' '}
        <Link
          className="font-semibold text-brand hover:underline"
          to={`/register${searchParams.get('next') ? `?next=${encodeURIComponent(redirectTo)}` : ''}`}
        >
          Create an account
        </Link>
      </p>
    </section>
  );
}
