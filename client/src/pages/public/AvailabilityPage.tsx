import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { ApiError } from '../../lib/api-client';
import {
  fetchAvailability,
  fetchPublicVenues,
  type AvailabilityCourt,
  type AvailabilityResponse,
  type PublicVenue,
  type SlotState,
} from '../../lib/venue-api';

const STATE_LABELS: Record<SlotState, string> = {
  open: 'Open',
  held: 'Held',
  booked: 'Booked',
  blocked: 'Blocked',
};

interface SelectedRange {
  courtId: string;
  slotIndices: number[];
}

export function AvailabilityPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const isStaff = user?.role === 'OWNER' || user?.role === 'ADMIN';

  const [venues, setVenues] = useState<PublicVenue[]>([]);
  const [selectedVenueId, setSelectedVenueId] = useState<string>('');
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [data, setData] = useState<AvailabilityResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const [selection, setSelection] = useState<SelectedRange | null>(null);

  const load = useCallback(async (date?: string, venueId?: string) => {
    setLoading(true);
    setError(null);
    setSelectionError(null);
    setSelection(null);
    try {
      const response = await fetchAvailability(date, venueId || undefined);
      setData(response);
      if (!date) {
        setSelectedDate(response.date);
      }
      if (!venueId && response.venue?.id) {
        setSelectedVenueId(response.venue.id);
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Unable to load court availability right now.');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchPublicVenues()
      .then((list) => {
        setVenues(list);
        const firstId = list[0]?.id ?? '';
        setSelectedVenueId(firstId);
        return load(undefined, firstId || undefined);
      })
      .catch(() => load());
  }, [load]);

  const handleVenueChange = (nextVenueId: string) => {
    setSelectedVenueId(nextVenueId);
    setSelectedDate('');
    void load(undefined, nextVenueId);
  };

  const handleDateChange = (nextDate: string) => {
    setSelectedDate(nextDate);
    if (nextDate) {
      void load(nextDate, selectedVenueId || undefined);
    }
  };

  const handleSlotClick = (court: AvailabilityCourt, slotIdx: number) => {
    if (!data || isStaff) return;
    const cell = court.slots[slotIdx];
    if (!cell || cell.state !== 'open') return;
    setSelectionError(null);

    if (!selection || selection.courtId !== court.id) {
      setSelection({ courtId: court.id, slotIndices: [slotIdx] });
      return;
    }

    const sorted = [...selection.slotIndices].sort((a, b) => a - b);
    const min = sorted[0];
    const max = sorted[sorted.length - 1];

    if (selection.slotIndices.includes(slotIdx)) {
      if (slotIdx === min || slotIdx === max) {
        const next = sorted.filter((idx) => idx !== slotIdx);
        setSelection(next.length > 0 ? { courtId: court.id, slotIndices: next } : null);
      } else {
        setSelection({ courtId: court.id, slotIndices: [slotIdx] });
      }
      return;
    }

    if (slotIdx === min - 1 || slotIdx === max + 1) {
      if (sorted.length >= data.max_hours_per_booking) {
        setSelectionError(
          `You can book at most ${data.max_hours_per_booking} consecutive hours at once.`,
        );
        return;
      }
      setSelection({
        courtId: court.id,
        slotIndices: [...sorted, slotIdx].sort((a, b) => a - b),
      });
      return;
    }

    setSelection({ courtId: court.id, slotIndices: [slotIdx] });
  };

  const selectedCourt =
    data && selection ? data.courts.find((c) => c.id === selection.courtId) ?? null : null;
  const selectedSlots =
    data && selection
      ? [...selection.slotIndices].sort((a, b) => a - b).map((idx) => data.slots[idx])
      : [];

  const handleContinue = () => {
    if (!data || !selectedCourt || selectedSlots.length === 0) return;
    const first = selectedSlots[0];
    const last = selectedSlots[selectedSlots.length - 1];
    const params = new URLSearchParams({
      venueId: data.venue.id,
      courtId: selectedCourt.id,
      date: data.date,
      startAt: first.startAt,
      endAt: last.endAt,
    });
    const bookPath = `/book?${params.toString()}`;
    if (!user) {
      navigate(`/login?next=${encodeURIComponent(bookPath)}`);
      return;
    }
    navigate(bookPath);
  };

  return (
    <section className="page-container">
      <div className="page-header">
        <div>
          <h1>Court Availability</h1>
          <p className="subtitle">
            {data
              ? `Times shown in venue timezone (${data.timezone}). Select consecutive open slots on one court to book.`
              : 'Live hourly court availability.'}
          </p>
        </div>

        <div className="date-picker-group">
          {venues.length > 1 && (
            <>
              <label htmlFor="availability-venue">Venue</label>
              <select
                id="availability-venue"
                value={selectedVenueId}
                onChange={(e) => handleVenueChange(e.target.value)}
              >
                {venues.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                    {v.location ? ` (${v.location})` : ''}
                  </option>
                ))}
              </select>
            </>
          )}
          <label htmlFor="availability-date">Date</label>
          <input
            id="availability-date"
            type="date"
            value={selectedDate}
            min={data?.min_date}
            max={data?.max_date}
            onChange={(e) => handleDateChange(e.target.value)}
          />
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void load(selectedDate || undefined, selectedVenueId || undefined)}
            disabled={loading}
          >
            Refresh
          </button>
        </div>
      </div>

      {isStaff && (
        <div className="alert alert-info">
          Signed in as <strong>{user.role}</strong>. Online bookings are for BOOKER accounts only.
        </div>
      )}

      <div className="legend" aria-label="Slot status legend">
        {(['open', 'held', 'booked', 'blocked'] as const).map((state) => (
          <span key={state} className={`legend-item slot-pill slot-${state}`}>
            {STATE_LABELS[state]}
          </span>
        ))}
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}
      {selectionError && (
        <div className="alert alert-warning" role="alert">
          {selectionError}
        </div>
      )}

      {selectedCourt && selectedSlots.length > 0 && data && (
        <div className="selection-bar" role="region" aria-label="Selected time slots">
          <div>
            <strong>{selectedCourt.name}</strong> · {data.date} · {selectedSlots[0].label}–
            {String(selectedSlots[selectedSlots.length - 1].hour + 1).padStart(2, '0')}:00 (
            {selectedSlots.length} hr{selectedSlots.length > 1 ? 's' : ''}) · Est.{' '}
            <strong>
              {data.currency} {selectedCourt.hourlyRate * selectedSlots.length}
            </strong>
          </div>
          <div className="row-actions">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setSelection(null)}
            >
              Clear
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={handleContinue}>
              {user ? 'Continue to confirm' : 'Sign in to book'}
            </button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="card wide-card status-box" aria-busy="true">
          <p>Loading court availability...</p>
        </div>
      ) : data && data.courts.length === 0 ? (
        <div className="card wide-card status-box">
          <p>No active courts are currently available for booking.</p>
        </div>
      ) : data && data.slots.length === 0 ? (
        <div className="card wide-card status-box">
          <p>No operating hours configured for this date.</p>
        </div>
      ) : data ? (
        <div className="grid-scroll">
          <table className="availability-table">
            <thead>
              <tr>
                <th className="sticky-col">Time</th>
                {data.courts.map((court) => (
                  <th key={court.id}>
                    <div className="court-col-name">{court.name}</div>
                    <div className="court-col-meta">
                      {court.type} · {data.currency} {court.hourlyRate}/hr
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.slots.map((slot, slotIdx) => (
                <tr key={slot.startAt}>
                  <th scope="row" className="sticky-col time-cell">
                    {slot.label}
                  </th>
                  {data.courts.map((court) => {
                    const cell = court.slots[slotIdx];
                    const state = cell?.state ?? 'open';
                    const isSelected =
                      selection?.courtId === court.id &&
                      selection.slotIndices.includes(slotIdx);

                    if (state === 'open' && !isStaff) {
                      return (
                        <td key={court.id}>
                          <button
                            type="button"
                            className={`slot-pill slot-button ${isSelected ? 'slot-selected' : 'slot-open'}`}
                            aria-pressed={isSelected}
                            onClick={() => handleSlotClick(court, slotIdx)}
                          >
                            {isSelected ? 'Selected' : STATE_LABELS[state]}
                          </button>
                        </td>
                      );
                    }

                    return (
                      <td key={court.id}>
                        <span className={`slot-pill slot-${state}`}>{STATE_LABELS[state]}</span>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}
