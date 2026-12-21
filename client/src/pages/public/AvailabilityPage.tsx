import { useCallback, useEffect, useState } from 'react';
import { ApiError } from '../../lib/api-client';
import {
  fetchAvailability,
  type AvailabilityResponse,
  type SlotState,
} from '../../lib/venue-api';

const STATE_LABELS: Record<SlotState, string> = {
  open: 'Open',
  held: 'Held',
  booked: 'Booked',
  blocked: 'Blocked',
};

export function AvailabilityPage() {
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [data, setData] = useState<AvailabilityResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (date?: string) => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetchAvailability(date);
      setData(response);
      if (!date) {
        setSelectedDate(response.date);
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
    void load();
  }, [load]);

  const handleDateChange = (nextDate: string) => {
    setSelectedDate(nextDate);
    if (nextDate) {
      void load(nextDate);
    }
  };

  return (
    <section className="page-container">
      <div className="page-header">
        <div>
          <h1>Court Availability</h1>
          <p className="subtitle">
            {data
              ? `Times shown in venue timezone (${data.timezone}).`
              : 'Live hourly court availability.'}
          </p>
        </div>

        <div className="date-picker-group">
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
            onClick={() => void load(selectedDate || undefined)}
            disabled={loading}
          >
            Refresh
          </button>
        </div>
      </div>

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
                    return (
                      <td key={court.id}>
                        <span className={`slot-pill slot-${state}`}>
                          {STATE_LABELS[state]}
                        </span>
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
