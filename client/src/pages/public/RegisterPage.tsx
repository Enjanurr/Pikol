import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { Alert } from '../../components/Alert';
import { PickleLogo } from '../../components/Icons';
import { useAuth } from '../../context/AuthContext';
import { ApiError, getSafeRedirectPath } from '../../lib/api-client';
import { BTN_PRIMARY, CARD_CLASS, CONTROL_CLASS, LABEL_CLASS } from '../../lib/ui';

export function RegisterPage() {
  const { user, loading, register } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const redirectTo = getSafeRedirectPath(searchParams.get('next'));

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!loading && user) {
    return <Navigate to={redirectTo} replace />;
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);

    if (!name.trim()) {
      setError('Enter your full name to register.');
      return;
    }
    if (!email.trim()) {
      setError('Enter your email address.');
      return;
    }
    if (password.length < 8 || password.length > 128) {
      setError('Use a password between 8 and 128 characters.');
      return;
    }

    setSubmitting(true);
    try {
      await register({
        name: name.trim(),
        email: email.trim(),
        password,
        ...(phone.trim() ? { phone: phone.trim() } : {}),
      });
      navigate(redirectTo, { replace: true });
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Unable to create your account right now. Try again in a moment.');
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
          <h1 className="m-0 text-2xl font-bold text-ink">Create account</h1>
          <p className="mt-0.5 text-sm text-ink-muted">Register as a player to book courts online.</p>
        </div>
      </div>

      {error && (
        <Alert variant="error" className="mb-5">
          {error}
        </Alert>
      )}

      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="register-name" className={LABEL_CLASS}>
            Full name
          </label>
          <input
            id="register-name"
            name="name"
            type="text"
            autoComplete="name"
            className={CONTROL_CLASS}
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={120}
            required
            disabled={submitting}
            placeholder="Alex Santos"
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor="register-email" className={LABEL_CLASS}>
            Email
          </label>
          <input
            id="register-email"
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
          <label htmlFor="register-phone" className={LABEL_CLASS}>
            Phone <span className="font-normal text-ink-muted">(optional)</span>
          </label>
          <input
            id="register-phone"
            name="phone"
            type="tel"
            autoComplete="tel"
            className={CONTROL_CLASS}
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            maxLength={30}
            disabled={submitting}
            placeholder="+63 9XX XXX XXXX"
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor="register-password" className={LABEL_CLASS}>
            Password
          </label>
          <input
            id="register-password"
            name="password"
            type="password"
            autoComplete="new-password"
            className={CONTROL_CLASS}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            minLength={8}
            maxLength={128}
            required
            disabled={submitting}
          />
          <small className="text-xs text-ink-muted">8 to 128 characters.</small>
        </div>

        <button type="submit" className={`${BTN_PRIMARY} w-full`} disabled={submitting}>
          {submitting ? 'Creating account...' : 'Create account'}
        </button>
      </form>

      <p className="mt-6 text-center text-sm text-ink-muted">
        Already have an account?{' '}
        <Link
          className="font-semibold text-brand hover:underline"
          to={`/login${searchParams.get('next') ? `?next=${encodeURIComponent(redirectTo)}` : ''}`}
        >
          Sign in
        </Link>
      </p>
    </section>
  );
}
