import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Alert } from '../../components/Alert';
import { PlusIcon } from '../../components/Icons';
import { Modal } from '../../components/Modal';
import { ActiveBadge } from '../../components/StatusBadge';
import { useAuth } from '../../context/AuthContext';
import { ApiError } from '../../lib/api-client';
import { formatVenueDateTime } from '../../lib/booking-api';
import {
  BTN_DANGER,
  BTN_PRIMARY,
  BTN_SECONDARY,
  CARD_CLASS,
  CONTROL_CLASS,
  LABEL_CLASS,
} from '../../lib/ui';
import {
  createOwnerCourt,
  fetchManagedVenues,
  fetchOwnerCourts,
  updateOwnerCourt,
  type FutureCourtBooking,
  type ManagedVenue,
  type OwnerCourt,
} from '../../lib/venue-api';

interface CourtFormState {
  name: string;
  type: string;
  hourly_rate: string;
  sort_order: string;
  venue_id: string;
}

const EMPTY_FORM: CourtFormState = {
  name: '',
  type: 'Outdoor',
  hourly_rate: '500',
  sort_order: '0',
  venue_id: '',
};

export function OwnerCourtsPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN';

  const [courts, setCourts] = useState<OwnerCourt[]>([]);
  const [venues, setVenues] = useState<ManagedVenue[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [warningBookings, setWarningBookings] = useState<{
    courtName: string;
    bookings: FutureCourtBooking[];
  } | null>(null);

  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [createForm, setCreateForm] = useState<CourtFormState>(EMPTY_FORM);
  const [creating, setCreating] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const [editingCourt, setEditingCourt] = useState<OwnerCourt | null>(null);
  const [editForm, setEditForm] = useState<CourtFormState>(EMPTY_FORM);

  const [deactivateTarget, setDeactivateTarget] = useState<OwnerCourt | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [list, venueList] = await Promise.all([
        fetchOwnerCourts(),
        isAdmin ? fetchManagedVenues() : Promise.resolve([]),
      ]);
      setCourts(list);
      setVenues(venueList);
      if (isAdmin && venueList.length > 0) {
        setCreateForm((prev) => (prev.venue_id ? prev : { ...prev, venue_id: venueList[0].id }));
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load courts.');
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setModalError(null);
    setError(null);
    setNotice(null);

    const rate = Number(createForm.hourly_rate);
    const sortOrder = Number(createForm.sort_order);
    if (!Number.isInteger(rate) || rate < 0) {
      setModalError('Hourly rate must be a non-negative whole number.');
      return;
    }
    if (!Number.isInteger(sortOrder)) {
      setModalError('Sort order must be a whole number.');
      return;
    }

    setCreating(true);
    try {
      const created = await createOwnerCourt({
        name: createForm.name.trim(),
        type: createForm.type.trim(),
        hourly_rate: rate,
        sort_order: sortOrder,
        ...(isAdmin ? { venue_id: createForm.venue_id } : {}),
      });
      setCreateForm({
        ...EMPTY_FORM,
        sort_order: String(courts.length + 1),
        venue_id: createForm.venue_id,
      });
      setCreateModalOpen(false);
      setNotice(`Added "${created.name}". It is now visible on the availability grid.`);
      await load();
    } catch (err) {
      setModalError(err instanceof ApiError ? err.message : 'Unable to create court.');
    } finally {
      setCreating(false);
    }
  };

  const startEdit = (court: OwnerCourt) => {
    setModalError(null);
    setEditingCourt(court);
    setEditForm({
      name: court.name,
      type: court.type,
      hourly_rate: String(court.hourly_rate),
      sort_order: String(court.sort_order),
      venue_id: court.venue_id,
    });
  };

  const handleSaveEdit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editingCourt) return;
    setModalError(null);
    setError(null);
    setNotice(null);

    const rate = Number(editForm.hourly_rate);
    const sortOrder = Number(editForm.sort_order);
    if (!Number.isInteger(rate) || rate < 0) {
      setModalError('Hourly rate must be a non-negative whole number.');
      return;
    }
    if (!Number.isInteger(sortOrder)) {
      setModalError('Sort order must be a whole number.');
      return;
    }

    setBusyId(editingCourt.id);
    try {
      const { court } = await updateOwnerCourt(editingCourt.id, {
        name: editForm.name.trim(),
        type: editForm.type.trim(),
        hourly_rate: rate,
        sort_order: sortOrder,
      });
      setEditingCourt(null);
      setNotice(`Updated "${court.name}". Existing booking prices remain unchanged.`);
      await load();
    } catch (err) {
      setModalError(err instanceof ApiError ? err.message : 'Unable to update court.');
    } finally {
      setBusyId(null);
    }
  };

  const executeToggleActive = async (court: OwnerCourt) => {
    setError(null);
    setNotice(null);
    setWarningBookings(null);
    setBusyId(court.id);

    try {
      const result = await updateOwnerCourt(court.id, { is_active: !court.is_active });
      if (!result.court.is_active && result.futureBookings.length > 0) {
        setWarningBookings({
          courtName: result.court.name,
          bookings: result.futureBookings,
        });
      }
      setDeactivateTarget(null);
      setNotice(
        result.court.is_active
          ? `Reactivated "${result.court.name}". It is back on the availability grid.`
          : `Deactivated "${result.court.name}". Booking history is preserved.`,
      );
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to update court status.');
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleClick = (court: OwnerCourt) => {
    if (court.is_active && (court.future_bookings_count ?? 0) > 0) {
      setDeactivateTarget(court);
      return;
    }
    void executeToggleActive(court);
  };

  return (
    <section className="space-y-5">
      <div className="flex flex-col gap-3 border-b border-border pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="m-0 text-2xl font-bold text-ink sm:text-3xl">
            {isAdmin ? 'Courts' : 'My courts'}
          </h1>
          <p className="mt-1.5 text-sm text-ink-muted">
            {isAdmin
              ? 'Manage courts across all venues. Courts are deactivated instead of deleted.'
              : 'Add, update, deactivate, or reactivate your courts. History is always preserved.'}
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
          <span>Add court</span>
        </button>
      </div>

      {error && <Alert variant="error">{error}</Alert>}
      {notice && <Alert variant="success">{notice}</Alert>}
      {warningBookings && (
        <Alert variant="warning">
          <strong>
            "{warningBookings.courtName}" was deactivated with {warningBookings.bookings.length}{' '}
            upcoming active booking(s):
          </strong>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {warningBookings.bookings.map((b) => (
              <li key={b.id}>
                {b.kind} ({b.status}): {formatVenueDateTime(b.start_at)} –{' '}
                {formatVenueDateTime(b.end_at)}
              </li>
            ))}
          </ul>
        </Alert>
      )}

      <div className={`${CARD_CLASS} p-5 sm:p-6`}>
        {loading ? (
          <p className="m-0 py-6 text-center text-sm text-ink-muted" aria-busy="true">
            Loading courts...
          </p>
        ) : courts.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border-strong bg-surface-subtle p-6 text-center">
            <p className="m-0 text-sm text-ink-muted">
              {isAdmin ? 'No courts exist yet.' : 'You have not added any courts yet.'}
            </p>
          </div>
        ) : (
          <>
            <div className="space-y-3 md:hidden">
              {courts.map((court) => {
                const isBusy = busyId === court.id;
                return (
                  <article
                    key={court.id}
                    className={`space-y-3 rounded-xl border border-border p-4 ${
                      court.is_active ? 'bg-surface-subtle/40' : 'bg-[#f4f6f5] text-ink-muted'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="font-display text-base font-bold text-ink">
                          {court.name}
                        </div>
                        <div className="text-xs text-ink-muted">{court.type}</div>
                      </div>
                      <ActiveBadge active={court.is_active} />
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-sm">
                      <div>
                        <div className="text-xs text-ink-muted">Hourly rate</div>
                        <div className="font-semibold text-ink tabular-nums">
                          {court.hourly_rate}
                        </div>
                      </div>
                      <div>
                        <div className="text-xs text-ink-muted">Future bookings</div>
                        <div className="font-semibold text-ink tabular-nums">
                          {court.future_bookings_count ?? 0}
                        </div>
                      </div>
                      <div>
                        <div className="text-xs text-ink-muted">Sort order</div>
                        <div className="text-ink-secondary tabular-nums">{court.sort_order}</div>
                      </div>
                      {isAdmin && (
                        <div>
                          <div className="text-xs text-ink-muted">Venue</div>
                          <div className="truncate text-ink-secondary">
                            {court.venue_name ?? '—'}
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        className={BTN_SECONDARY}
                        disabled={isBusy}
                        onClick={() => startEdit(court)}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className={court.is_active ? BTN_DANGER : BTN_PRIMARY}
                        disabled={isBusy}
                        onClick={() => handleToggleClick(court)}
                      >
                        {court.is_active ? 'Deactivate' : 'Reactivate'}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>

            <div className="hidden overflow-x-auto rounded-lg border border-border md:block">
              <table className="w-full min-w-[700px] border-collapse text-sm">
                <thead className="bg-surface-subtle text-left text-xs font-semibold text-ink-secondary">
                  <tr>
                    <th scope="col" className="border-b border-border px-4 py-3">
                      Name
                    </th>
                    <th scope="col" className="border-b border-border px-4 py-3">
                      Type
                    </th>
                    {isAdmin && (
                      <th scope="col" className="border-b border-border px-4 py-3">
                        Venue
                      </th>
                    )}
                    <th scope="col" className="border-b border-border px-4 py-3">
                      Hourly rate
                    </th>
                    <th scope="col" className="border-b border-border px-4 py-3">
                      Sort
                    </th>
                    <th scope="col" className="border-b border-border px-4 py-3">
                      Status
                    </th>
                    <th scope="col" className="border-b border-border px-4 py-3">
                      Future bookings
                    </th>
                    <th scope="col" className="border-b border-border px-4 py-3 text-right">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/80">
                  {courts.map((court) => {
                    const isBusy = busyId === court.id;
                    return (
                      <tr
                        key={court.id}
                        className={
                          court.is_active
                            ? 'hover:bg-surface-subtle/50'
                            : 'bg-[#f6f8f7] text-ink-muted'
                        }
                      >
                        <td className="px-4 py-3.5 font-medium text-ink whitespace-nowrap">
                          {court.name}
                        </td>
                        <td className="px-4 py-3.5 text-ink-secondary">{court.type}</td>
                        {isAdmin && (
                          <td className="px-4 py-3.5">
                            <div className="font-medium text-ink">{court.venue_name ?? '—'}</div>
                            {court.owner_email && (
                              <div className="text-xs text-ink-muted">{court.owner_email}</div>
                            )}
                          </td>
                        )}
                        <td className="px-4 py-3.5 font-semibold text-ink tabular-nums">
                          {court.hourly_rate}
                        </td>
                        <td className="px-4 py-3.5 text-ink-secondary tabular-nums">
                          {court.sort_order}
                        </td>
                        <td className="px-4 py-3.5">
                          <ActiveBadge active={court.is_active} />
                        </td>
                        <td className="px-4 py-3.5 tabular-nums">
                          {court.future_bookings_count ?? 0}
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="flex justify-end gap-2">
                            <button
                              type="button"
                              className={BTN_SECONDARY}
                              disabled={isBusy}
                              onClick={() => startEdit(court)}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              className={court.is_active ? BTN_DANGER : BTN_PRIMARY}
                              disabled={isBusy}
                              onClick={() => handleToggleClick(court)}
                            >
                              {court.is_active ? 'Deactivate' : 'Reactivate'}
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      <Modal
        open={createModalOpen}
        title="Add court"
        subtitle="New courts appear immediately on the public availability grid."
        busy={creating}
        onClose={() => setCreateModalOpen(false)}
      >
        <form onSubmit={handleCreate} className="space-y-4">
          {modalError && <Alert variant="error">{modalError}</Alert>}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="new-court-name" className={LABEL_CLASS}>
                Name
              </label>
              <input
                id="new-court-name"
                type="text"
                className={CONTROL_CLASS}
                value={createForm.name}
                onChange={(e) => setCreateForm((prev) => ({ ...prev, name: e.target.value }))}
                required
                disabled={creating}
                placeholder="Court 4"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="new-court-type" className={LABEL_CLASS}>
                Surface / type
              </label>
              <input
                id="new-court-type"
                type="text"
                className={CONTROL_CLASS}
                value={createForm.type}
                onChange={(e) => setCreateForm((prev) => ({ ...prev, type: e.target.value }))}
                required
                disabled={creating}
                placeholder="Indoor"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="new-court-rate" className={LABEL_CLASS}>
                Hourly rate
              </label>
              <input
                id="new-court-rate"
                type="number"
                min={0}
                step={1}
                className={CONTROL_CLASS}
                value={createForm.hourly_rate}
                onChange={(e) =>
                  setCreateForm((prev) => ({ ...prev, hourly_rate: e.target.value }))
                }
                required
                disabled={creating}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="new-court-order" className={LABEL_CLASS}>
                Sort order
              </label>
              <input
                id="new-court-order"
                type="number"
                step={1}
                className={CONTROL_CLASS}
                value={createForm.sort_order}
                onChange={(e) =>
                  setCreateForm((prev) => ({ ...prev, sort_order: e.target.value }))
                }
                required
                disabled={creating}
              />
            </div>

            {isAdmin && (
              <div className="flex flex-col gap-1.5 sm:col-span-2">
                <label htmlFor="new-court-venue" className={LABEL_CLASS}>
                  Venue
                </label>
                <select
                  id="new-court-venue"
                  className={CONTROL_CLASS}
                  value={createForm.venue_id}
                  onChange={(e) =>
                    setCreateForm((prev) => ({ ...prev, venue_id: e.target.value }))
                  }
                  disabled={creating || venues.length === 0}
                  required
                >
                  {venues.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name} ({v.owner_email})
                    </option>
                  ))}
                </select>
              </div>
            )}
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
              {creating ? 'Adding...' : 'Add court'}
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(editingCourt)}
        title="Edit court"
        subtitle="Existing booking prices stay locked to their original rate."
        busy={Boolean(editingCourt && busyId === editingCourt.id)}
        onClose={() => setEditingCourt(null)}
      >
        <form onSubmit={handleSaveEdit} className="space-y-4">
          {modalError && <Alert variant="error">{modalError}</Alert>}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="edit-court-name" className={LABEL_CLASS}>
                Name
              </label>
              <input
                id="edit-court-name"
                type="text"
                className={CONTROL_CLASS}
                value={editForm.name}
                onChange={(e) => setEditForm((p) => ({ ...p, name: e.target.value }))}
                required
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="edit-court-type" className={LABEL_CLASS}>
                Surface / type
              </label>
              <input
                id="edit-court-type"
                type="text"
                className={CONTROL_CLASS}
                value={editForm.type}
                onChange={(e) => setEditForm((p) => ({ ...p, type: e.target.value }))}
                required
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="edit-court-rate" className={LABEL_CLASS}>
                Hourly rate
              </label>
              <input
                id="edit-court-rate"
                type="number"
                min={0}
                step={1}
                className={CONTROL_CLASS}
                value={editForm.hourly_rate}
                onChange={(e) => setEditForm((p) => ({ ...p, hourly_rate: e.target.value }))}
                required
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="edit-court-order" className={LABEL_CLASS}>
                Sort order
              </label>
              <input
                id="edit-court-order"
                type="number"
                step={1}
                className={CONTROL_CLASS}
                value={editForm.sort_order}
                onChange={(e) => setEditForm((p) => ({ ...p, sort_order: e.target.value }))}
                required
              />
            </div>
          </div>

          <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
            <button
              type="button"
              className={BTN_SECONDARY}
              disabled={Boolean(editingCourt && busyId === editingCourt.id)}
              onClick={() => setEditingCourt(null)}
            >
              Cancel
            </button>
            <button
              type="submit"
              className={BTN_PRIMARY}
              disabled={Boolean(editingCourt && busyId === editingCourt.id)}
            >
              {editingCourt && busyId === editingCourt.id ? 'Saving...' : 'Save changes'}
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(deactivateTarget)}
        title="Deactivate court?"
        busy={Boolean(deactivateTarget && busyId === deactivateTarget.id)}
        onClose={() => setDeactivateTarget(null)}
      >
        {deactivateTarget && (
          <div className="space-y-4">
            <Alert variant="warning">
              <strong>{deactivateTarget.name}</strong> has{' '}
              <strong>{deactivateTarget.future_bookings_count}</strong> upcoming active booking(s).
              Deactivating stops new online bookings while keeping existing booking history intact.
            </Alert>
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                className={BTN_SECONDARY}
                disabled={busyId === deactivateTarget.id}
                onClick={() => setDeactivateTarget(null)}
              >
                Keep active
              </button>
              <button
                type="button"
                className={BTN_DANGER}
                disabled={busyId === deactivateTarget.id}
                onClick={() => void executeToggleActive(deactivateTarget)}
              >
                {busyId === deactivateTarget.id ? 'Deactivating...' : 'Deactivate court'}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </section>
  );
}
