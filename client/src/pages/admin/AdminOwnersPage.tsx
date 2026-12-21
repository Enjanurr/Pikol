import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  createAdminOwner,
  fetchAdminOwners,
  setAdminOwnerActive,
  type OwnerAccount,
} from '../../lib/admin-api';
import { ApiError } from '../../lib/api-client';

export function AdminOwnersPage() {
  const [owners, setOwners] = useState<OwnerAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [phone, setPhone] = useState('');
  const [venueName, setVenueName] = useState('');
  const [venueLocation, setVenueLocation] = useState('');
  const [paymentInstructions, setPaymentInstructions] = useState('');
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await fetchAdminOwners();
      setOwners(list);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load owner accounts.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setCreating(true);
    setActionError(null);
    setActionNotice(null);
    try {
      const created = await createAdminOwner({
        name: name.trim(),
        email: email.trim(),
        password,
        phone: phone.trim() || null,
        venue_name: venueName.trim(),
        venue_location: venueLocation.trim(),
        payment_instructions: paymentInstructions.trim() || null,
      });
      setName('');
      setEmail('');
      setPassword('');
      setPhone('');
      setVenueName('');
      setVenueLocation('');
      setPaymentInstructions('');
      setActionNotice(`Created OWNER account for ${created.email} with venue "${created.venue_name}".`);
      await load();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Unable to create owner account.');
    } finally {
      setCreating(false);
    }
  };

  const handleToggleActive = async (owner: OwnerAccount) => {
    setBusyId(owner.id);
    setActionError(null);
    setActionNotice(null);
    const nextActive = !owner.is_active;
    try {
      await setAdminOwnerActive(owner.id, nextActive);
      setActionNotice(
        nextActive
          ? `Re-enabled ${owner.email}. They must sign in again; old sessions remain revoked.`
          : `Disabled ${owner.email} and revoked all active sessions.`,
      );
      await load();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Unable to update owner account.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="page-container">
      <div className="page-header">
        <div>
          <h1>Owner Accounts</h1>
          <p className="subtitle">
            Create, disable, or re-enable OWNER accounts. Disabling revokes all active sessions;
            re-enabling does not restore old sessions.
          </p>
        </div>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}
      {actionNotice && (
        <div className="alert alert-success" role="status">
          {actionNotice}
        </div>
      )}
      {actionError && (
        <div className="alert alert-error" role="alert">
          {actionError}
        </div>
      )}

      <div className="card wide-card section-card">
        <h2>Create Owner Account</h2>
        <form onSubmit={handleCreate} className="inline-grid-form">
          <div className="field">
            <label htmlFor="owner-name">Name</label>
            <input
              id="owner-name"
              type="text"
              maxLength={120}
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={creating}
              required
            />
          </div>
          <div className="field">
            <label htmlFor="owner-email">Email</label>
            <input
              id="owner-email"
              type="email"
              maxLength={254}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={creating}
              required
            />
          </div>
          <div className="field">
            <label htmlFor="owner-password">Temporary password</label>
            <input
              id="owner-password"
              type="password"
              minLength={8}
              maxLength={128}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={creating}
              required
            />
          </div>
          <div className="field">
            <label htmlFor="owner-phone">
              Phone <span className="optional">(optional)</span>
            </label>
            <input
              id="owner-phone"
              type="text"
              maxLength={30}
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              disabled={creating}
            />
          </div>
          <div className="field">
            <label htmlFor="owner-venue-name">Venue name</label>
            <input
              id="owner-venue-name"
              type="text"
              maxLength={120}
              value={venueName}
              onChange={(e) => setVenueName(e.target.value)}
              disabled={creating}
              required
            />
          </div>
          <div className="field">
            <label htmlFor="owner-venue-location">
              Venue location <span className="optional">(optional)</span>
            </label>
            <input
              id="owner-venue-location"
              type="text"
              maxLength={200}
              value={venueLocation}
              onChange={(e) => setVenueLocation(e.target.value)}
              disabled={creating}
            />
          </div>
          <div className="field">
            <label htmlFor="owner-payment-instructions">
              Payment instructions <span className="optional">(optional)</span>
            </label>
            <input
              id="owner-payment-instructions"
              type="text"
              maxLength={1000}
              value={paymentInstructions}
              onChange={(e) => setPaymentInstructions(e.target.value)}
              disabled={creating}
              placeholder="e.g. GCash 0917-xxx-xxxx"
            />
          </div>
          <div className="field field-action">
            <button type="submit" className="btn btn-primary" disabled={creating}>
              {creating ? 'Creating...' : 'Create owner'}
            </button>
          </div>
        </form>
      </div>

      <div className="card wide-card section-card">
        <h2>Existing Owner Accounts</h2>
        {loading ? (
          <p aria-busy="true">Loading owner accounts...</p>
        ) : owners.length === 0 ? (
          <p className="muted">No owner accounts found.</p>
        ) : (
          <div className="grid-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Email</th>
                  <th>Venue</th>
                  <th>Phone</th>
                  <th>Status</th>
                  <th>Created</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {owners.map((owner) => (
                  <tr key={owner.id} className={owner.is_active ? undefined : 'row-inactive'}>
                    <td>{owner.name}</td>
                    <td>{owner.email}</td>
                    <td>
                      <div>{owner.venue_name ?? '—'}</div>
                      {owner.venue_location && (
                        <div className="field-hint">{owner.venue_location}</div>
                      )}
                    </td>
                    <td>{owner.phone ?? '—'}</td>
                    <td>
                      <span
                        className={`badge ${owner.is_active ? 'badge-active' : 'badge-inactive'}`}
                      >
                        {owner.is_active ? 'Active' : 'Disabled'}
                      </span>
                    </td>
                    <td>{new Date(owner.created_at).toLocaleDateString()}</td>
                    <td>
                      <button
                        type="button"
                        className={`btn btn-sm ${owner.is_active ? 'btn-danger' : 'btn-primary'}`}
                        disabled={busyId === owner.id}
                        onClick={() => void handleToggleActive(owner)}
                      >
                        {busyId === owner.id
                          ? 'Updating...'
                          : owner.is_active
                            ? 'Disable'
                            : 'Re-enable'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
