import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useAuth } from '../../context/AuthContext';
import { ApiError } from '../../lib/api-client';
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

  const [createForm, setCreateForm] = useState<CourtFormState>(EMPTY_FORM);
  const [creating, setCreating] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<CourtFormState>(EMPTY_FORM);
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
    setError(null);
    setNotice(null);

    const rate = Number(createForm.hourly_rate);
    const sortOrder = Number(createForm.sort_order);
    if (!Number.isInteger(rate) || rate < 0) {
      setError('Hourly rate must be a non-negative whole number.');
      return;
    }
    if (!Number.isInteger(sortOrder)) {
      setError('Sort order must be a whole number.');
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
      setNotice(`Added "${created.name}". It is now visible on the availability grid.`);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to create court.');
    } finally {
      setCreating(false);
    }
  };

  const startEdit = (court: OwnerCourt) => {
    setEditingId(court.id);
    setEditForm({
      name: court.name,
      type: court.type,
      hourly_rate: String(court.hourly_rate),
      sort_order: String(court.sort_order),
      venue_id: court.venue_id,
    });
    setError(null);
  };

  const handleSaveEdit = async (id: string) => {
    setError(null);
    setNotice(null);

    const rate = Number(editForm.hourly_rate);
    const sortOrder = Number(editForm.sort_order);
    if (!Number.isInteger(rate) || rate < 0) {
      setError('Hourly rate must be a non-negative whole number.');
      return;
    }
    if (!Number.isInteger(sortOrder)) {
      setError('Sort order must be a whole number.');
      return;
    }

    setBusyId(id);
    try {
      const { court } = await updateOwnerCourt(id, {
        name: editForm.name.trim(),
        type: editForm.type.trim(),
        hourly_rate: rate,
        sort_order: sortOrder,
      });
      setEditingId(null);
      setNotice(`Updated "${court.name}". Existing booking prices remain unchanged.`);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to update court.');
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleActive = async (court: OwnerCourt) => {
    setError(null);
    setNotice(null);
    setWarningBookings(null);

    const nextActive = !court.is_active;
    if (!nextActive && (court.future_bookings_count ?? 0) > 0) {
      const confirmed = window.confirm(
        `"${court.name}" has ${court.future_bookings_count} upcoming active booking(s). Deactivating stops new bookings and keeps history. Continue?`,
      );
      if (!confirmed) return;
    }

    setBusyId(court.id);
    try {
      const result = await updateOwnerCourt(court.id, { is_active: nextActive });
      if (!result.court.is_active && result.futureBookings.length > 0) {
        setWarningBookings({
          courtName: result.court.name,
          bookings: result.futureBookings,
        });
      }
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

  return (
    <section className="page-container">
      <div className="page-header">
        <div>
          <h1>{isAdmin ? 'Courts Management' : 'My Courts'}</h1>
          <p className="subtitle">
            {isAdmin
              ? 'Manage all courts across all owners. Courts are never deleted.'
              : 'Add, update, deactivate, or reactivate your own courts. Courts are never deleted.'}
          </p>
        </div>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="alert alert-success" role="status">
          {notice}
        </div>
      )}
      {warningBookings && (
        <div className="alert alert-warning" role="alert">
          <strong>
            Warning: "{warningBookings.courtName}" was deactivated with{' '}
            {warningBookings.bookings.length} upcoming active booking(s):
          </strong>
          <ul className="warning-list">
            {warningBookings.bookings.map((b) => (
              <li key={b.id}>
                {b.kind} ({b.status}): {new Date(b.start_at).toLocaleString()} –{' '}
                {new Date(b.end_at).toLocaleString()}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="card wide-card section-card">
        <h2>Add Court</h2>
        <form onSubmit={handleCreate} className="inline-grid-form">
          <div className="field">
            <label htmlFor="new-court-name">Name</label>
            <input
              id="new-court-name"
              type="text"
              value={createForm.name}
              onChange={(e) => setCreateForm((prev) => ({ ...prev, name: e.target.value }))}
              required
              disabled={creating}
              placeholder="Court 4"
            />
          </div>
          <div className="field">
            <label htmlFor="new-court-type">Type</label>
            <input
              id="new-court-type"
              type="text"
              value={createForm.type}
              onChange={(e) => setCreateForm((prev) => ({ ...prev, type: e.target.value }))}
              required
              disabled={creating}
              placeholder="Indoor"
            />
          </div>
          <div className="field">
            <label htmlFor="new-court-rate">Hourly rate</label>
            <input
              id="new-court-rate"
              type="number"
              min={0}
              step={1}
              value={createForm.hourly_rate}
              onChange={(e) => setCreateForm((prev) => ({ ...prev, hourly_rate: e.target.value }))}
              required
              disabled={creating}
            />
          </div>
          <div className="field">
            <label htmlFor="new-court-order">Sort order</label>
            <input
              id="new-court-order"
              type="number"
              step={1}
              value={createForm.sort_order}
              onChange={(e) => setCreateForm((prev) => ({ ...prev, sort_order: e.target.value }))}
              required
              disabled={creating}
            />
          </div>
          {isAdmin && (
            <div className="field">
              <label htmlFor="new-court-venue">Venue</label>
              <select
                id="new-court-venue"
                value={createForm.venue_id}
                onChange={(e) => setCreateForm((prev) => ({ ...prev, venue_id: e.target.value }))}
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
          <div className="field field-action">
            <button type="submit" className="btn btn-primary" disabled={creating}>
              {creating ? 'Adding...' : 'Add court'}
            </button>
          </div>
        </form>
      </div>

      <div className="card wide-card section-card">
        <h2>{isAdmin ? 'All Courts' : 'My Courts'}</h2>
        {loading ? (
          <p aria-busy="true">Loading courts...</p>
        ) : courts.length === 0 ? (
          <p className="muted">
            {isAdmin ? 'No courts exist yet.' : "You haven't added any courts yet."}
          </p>
        ) : (
          <div className="grid-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Type</th>
                  {isAdmin && <th>Owner</th>}
                  <th>Hourly rate</th>
                  <th>Sort</th>
                  <th>Status</th>
                  <th>Future bookings</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {courts.map((court) => {
                  const isEditing = editingId === court.id;
                  const isBusy = busyId === court.id;
                  return (
                    <tr key={court.id} className={!court.is_active ? 'row-inactive' : undefined}>
                      <td>
                        {isEditing ? (
                          <input
                            aria-label="Edit court name"
                            type="text"
                            value={editForm.name}
                            onChange={(e) => setEditForm((p) => ({ ...p, name: e.target.value }))}
                          />
                        ) : (
                          court.name
                        )}
                      </td>
                      <td>
                        {isEditing ? (
                          <input
                            aria-label="Edit court type"
                            type="text"
                            value={editForm.type}
                            onChange={(e) => setEditForm((p) => ({ ...p, type: e.target.value }))}
                          />
                        ) : (
                          court.type
                        )}
                      </td>
                      {isAdmin && (
                        <td>
                          <div>{court.venue_name ?? '—'}</div>
                          {court.owner_email && (
                            <div className="field-hint">{court.owner_email}</div>
                          )}
                        </td>
                      )}
                      <td>
                        {isEditing ? (
                          <input
                            aria-label="Edit hourly rate"
                            type="number"
                            min={0}
                            step={1}
                            value={editForm.hourly_rate}
                            onChange={(e) =>
                              setEditForm((p) => ({ ...p, hourly_rate: e.target.value }))
                            }
                          />
                        ) : (
                          court.hourly_rate
                        )}
                      </td>
                      <td>
                        {isEditing ? (
                          <input
                            aria-label="Edit sort order"
                            type="number"
                            step={1}
                            value={editForm.sort_order}
                            onChange={(e) =>
                              setEditForm((p) => ({ ...p, sort_order: e.target.value }))
                            }
                          />
                        ) : (
                          court.sort_order
                        )}
                      </td>
                      <td>
                        <span className={`badge ${court.is_active ? 'badge-active' : 'badge-inactive'}`}>
                          {court.is_active ? 'Active' : 'Inactive'}
                        </span>
                      </td>
                      <td>{court.future_bookings_count ?? 0}</td>
                      <td>
                        <div className="row-actions">
                          {isEditing ? (
                            <>
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                disabled={isBusy}
                                onClick={() => void handleSaveEdit(court.id)}
                              >
                                Save
                              </button>
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                disabled={isBusy}
                                onClick={() => setEditingId(null)}
                              >
                                Cancel
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                disabled={isBusy}
                                onClick={() => startEdit(court)}
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                className={`btn btn-sm ${court.is_active ? 'btn-danger' : 'btn-primary'}`}
                                disabled={isBusy}
                                onClick={() => void handleToggleActive(court)}
                              >
                                {court.is_active ? 'Deactivate' : 'Reactivate'}
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
