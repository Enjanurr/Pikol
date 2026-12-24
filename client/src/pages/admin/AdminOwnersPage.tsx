import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Alert } from '../../components/Alert';
import { PlusIcon } from '../../components/Icons';
import { Modal } from '../../components/Modal';
import { ActiveBadge } from '../../components/StatusBadge';
import {
  createAdminOwner,
  fetchAdminOwners,
  setAdminOwnerActive,
  type OwnerAccount,
} from '../../lib/admin-api';
import { ApiError } from '../../lib/api-client';
import {
  BTN_DANGER,
  BTN_PRIMARY,
  BTN_SECONDARY,
  CARD_CLASS,
  CONTROL_CLASS,
  LABEL_CLASS,
} from '../../lib/ui';

export function AdminOwnersPage() {
  const [owners, setOwners] = useState<OwnerAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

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
    setModalError(null);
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
      setCreateModalOpen(false);
      setActionNotice(
        `Created owner account for ${created.email} with venue "${created.venue_name}".`,
      );
      await load();
    } catch (err) {
      setModalError(err instanceof ApiError ? err.message : 'Unable to create owner account.');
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
    <section className="space-y-5">
      <div className="flex flex-col gap-3 border-b border-border pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="m-0 text-2xl font-bold text-ink sm:text-3xl">Owner accounts</h1>
          <p className="mt-1.5 text-sm text-ink-muted">
            Create, disable, or re-enable owner accounts. Disabling revokes all active sessions.
          </p>
        </div>

        <button
          type="button"
          className={`${BTN_PRIMARY} w-full sm:w-auto`}
          onClick={() => {
            setModalError(null);
            setCreateModalOpen(true);
          }}
        >
          <PlusIcon />
          <span>Add owner account</span>
        </button>
      </div>

      {error && <Alert variant="error">{error}</Alert>}
      {actionNotice && <Alert variant="success">{actionNotice}</Alert>}
      {actionError && <Alert variant="error">{actionError}</Alert>}

      <div className={`${CARD_CLASS} p-5 sm:p-6`}>
        {loading ? (
          <p className="m-0 py-6 text-center text-sm text-ink-muted" aria-busy="true">
            Loading owner accounts...
          </p>
        ) : owners.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border-strong bg-surface-subtle p-6 text-center">
            <p className="m-0 text-sm text-ink-muted">No owner accounts found yet.</p>
          </div>
        ) : (
          <>
            <div className="space-y-3 md:hidden">
              {owners.map((owner) => (
                <article
                  key={owner.id}
                  className={`space-y-3 rounded-xl border border-border p-4 ${
                    owner.is_active ? 'bg-surface-subtle/40' : 'bg-[#f4f6f5] text-ink-muted'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="font-display text-base font-bold text-ink">{owner.name}</div>
                      <div className="truncate text-xs text-ink-muted">{owner.email}</div>
                    </div>
                    <ActiveBadge
                      active={owner.is_active}
                      activeLabel="Active"
                      inactiveLabel="Disabled"
                    />
                  </div>

                  <div className="space-y-1 text-sm">
                    <div className="font-medium text-ink">{owner.venue_name ?? '—'}</div>
                    {owner.venue_location && (
                      <div className="text-xs text-ink-muted">{owner.venue_location}</div>
                    )}
                    <div className="text-xs text-ink-secondary">
                      Phone: {owner.phone ?? '—'}
                    </div>
                    <div className="text-xs text-ink-muted tabular-nums">
                      Created: {new Date(owner.created_at).toLocaleDateString()}
                    </div>
                  </div>

                  <button
                    type="button"
                    className={`${owner.is_active ? BTN_DANGER : BTN_PRIMARY} w-full`}
                    disabled={busyId === owner.id}
                    onClick={() => void handleToggleActive(owner)}
                  >
                    {busyId === owner.id
                      ? 'Updating...'
                      : owner.is_active
                        ? 'Disable account'
                        : 'Re-enable account'}
                  </button>
                </article>
              ))}
            </div>

            <div className="hidden overflow-x-auto rounded-lg border border-border md:block">
              <table className="w-full min-w-[740px] border-collapse text-sm">
                <thead className="bg-surface-subtle text-left text-xs font-semibold text-ink-secondary">
                  <tr>
                    <th scope="col" className="border-b border-border px-4 py-3">
                      Owner
                    </th>
                    <th scope="col" className="border-b border-border px-4 py-3">
                      Venue
                    </th>
                    <th scope="col" className="border-b border-border px-4 py-3">
                      Phone
                    </th>
                    <th scope="col" className="border-b border-border px-4 py-3">
                      Status
                    </th>
                    <th scope="col" className="border-b border-border px-4 py-3">
                      Created
                    </th>
                    <th scope="col" className="border-b border-border px-4 py-3 text-right">
                      Action
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/80">
                  {owners.map((owner) => (
                    <tr
                      key={owner.id}
                      className={
                        owner.is_active
                          ? 'hover:bg-surface-subtle/50'
                          : 'bg-[#f6f8f7] text-ink-muted'
                      }
                    >
                      <td className="px-4 py-3.5">
                        <div className="font-medium text-ink">{owner.name}</div>
                        <div className="text-xs text-ink-muted">{owner.email}</div>
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="font-medium text-ink">{owner.venue_name ?? '—'}</div>
                        {owner.venue_location && (
                          <div className="text-xs text-ink-muted">{owner.venue_location}</div>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-ink-secondary whitespace-nowrap">
                        {owner.phone ?? '—'}
                      </td>
                      <td className="px-4 py-3.5">
                        <ActiveBadge
                          active={owner.is_active}
                          activeLabel="Active"
                          inactiveLabel="Disabled"
                        />
                      </td>
                      <td className="px-4 py-3.5 text-xs text-ink-muted tabular-nums whitespace-nowrap">
                        {new Date(owner.created_at).toLocaleDateString()}
                      </td>
                      <td className="px-4 py-3.5 text-right">
                        <button
                          type="button"
                          className={owner.is_active ? BTN_DANGER : BTN_PRIMARY}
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
          </>
        )}
      </div>

      <Modal
        open={createModalOpen}
        title="Add owner account"
        subtitle="Creates the owner login, their venue, and default venue settings together."
        size="lg"
        busy={creating}
        onClose={() => setCreateModalOpen(false)}
      >
        <form onSubmit={handleCreate} className="space-y-4">
          {modalError && <Alert variant="error">{modalError}</Alert>}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="owner-name" className={LABEL_CLASS}>
                Owner name
              </label>
              <input
                id="owner-name"
                type="text"
                maxLength={120}
                className={CONTROL_CLASS}
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={creating}
                required
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="owner-email" className={LABEL_CLASS}>
                Email
              </label>
              <input
                id="owner-email"
                type="email"
                maxLength={254}
                className={CONTROL_CLASS}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={creating}
                required
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="owner-password" className={LABEL_CLASS}>
                Temporary password
              </label>
              <input
                id="owner-password"
                type="password"
                minLength={8}
                maxLength={128}
                className={CONTROL_CLASS}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={creating}
                required
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="owner-phone" className={LABEL_CLASS}>
                Phone <span className="font-normal text-ink-muted">(optional)</span>
              </label>
              <input
                id="owner-phone"
                type="text"
                maxLength={30}
                className={CONTROL_CLASS}
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                disabled={creating}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="owner-venue-name" className={LABEL_CLASS}>
                Venue name
              </label>
              <input
                id="owner-venue-name"
                type="text"
                maxLength={120}
                className={CONTROL_CLASS}
                value={venueName}
                onChange={(e) => setVenueName(e.target.value)}
                disabled={creating}
                required
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="owner-venue-location" className={LABEL_CLASS}>
                Venue location <span className="font-normal text-ink-muted">(optional)</span>
              </label>
              <input
                id="owner-venue-location"
                type="text"
                maxLength={200}
                className={CONTROL_CLASS}
                value={venueLocation}
                onChange={(e) => setVenueLocation(e.target.value)}
                disabled={creating}
              />
            </div>

            <div className="flex flex-col gap-1.5 sm:col-span-2">
              <label htmlFor="owner-payment-instructions" className={LABEL_CLASS}>
                Payment instructions <span className="font-normal text-ink-muted">(optional)</span>
              </label>
              <input
                id="owner-payment-instructions"
                type="text"
                maxLength={1000}
                className={CONTROL_CLASS}
                value={paymentInstructions}
                onChange={(e) => setPaymentInstructions(e.target.value)}
                disabled={creating}
                placeholder="e.g. GCash 0917-xxx-xxxx"
              />
            </div>
          </div>

          <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
            <button
              type="button"
              className={BTN_SECONDARY}
              disabled={creating}
              onClick={() => setCreateModalOpen(false)}
            >
              Cancel
            </button>
            <button type="submit" className={BTN_PRIMARY} disabled={creating}>
              {creating ? 'Creating...' : 'Create owner account'}
            </button>
          </div>
        </form>
      </Modal>
    </section>
  );
}
