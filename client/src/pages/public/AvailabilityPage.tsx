import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Alert } from '../../components/Alert';
import { CheckIcon, RefreshIcon } from '../../components/Icons';
import { useAuth } from '../../context/AuthContext';
import { ApiError } from '../../lib/api-client';
import { subscribeAvailabilityChanges } from '../../lib/booking-api';
import {
  BTN_PRIMARY,
  BTN_SECONDARY,
  CARD_CLASS,
  CONTROL_CLASS,
  LABEL_CLASS,
  SLOT_STATE_LABELS,
  SLOT_STATE_STYLES,
} from '../../lib/ui';
import {
  fetchAvailability,
  fetchPublicVenues,
  type AvailabilityCourt,
  type AvailabilityResponse,
  type PublicVenue,
} from '../../lib/venue-api';

interface SelectedRange {
  courtId: string;
  slotIndices: number[];
}

export function AvailabilityPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const isStaff = user?.role === 'OWNER' || user?.role === 'ADMIN';

  const initialUrlVenueId = searchParams.get('venueId') ?? '';
  const initialUrlDate = searchParams.get('date') ?? '';

  const [venues, setVenues] = useState<PublicVenue[]>([]);
  const [selectedVenueId, setSelectedVenueId] = useState<string>(initialUrlVenueId);
  const [selectedDate, setSelectedDate] = useState<string>(initialUrlDate);
  const [data, setData] = useState<AvailabilityResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const [selection, setSelection] = useState<SelectedRange | null>(null);

  const requestSeqRef = useRef(0);
  const selectedVenueIdRef = useRef(selectedVenueId);
  const selectedDateRef = useRef(selectedDate);
  const initializedRef = useRef(false);

  useEffect(() => {
    selectedVenueIdRef.current = selectedVenueId;
  }, [selectedVenueId]);

  useEffect(() => {
    selectedDateRef.current = selectedDate;
  }, [selectedDate]);

  const load = useCallback(
    async (
      date?: string,
      venueId?: string,
      options?: { silent?: boolean; fallbackOnDateError?: boolean },
    ) => {
      const seq = requestSeqRef.current + 1;
      requestSeqRef.current = seq;
      const silent = options?.silent ?? false;

      if (!silent) {
        setLoading(true);
        setError(null);
        setSelectionError(null);
        setSelection(null);
      }

      try {
        let response: AvailabilityResponse;
        try {
          response = await fetchAvailability(date, venueId || undefined);
        } catch (err) {
          if (
            options?.fallbackOnDateError &&
            date &&
            err instanceof ApiError &&
            err.status === 422
          ) {
            response = await fetchAvailability(undefined, venueId || undefined);
          } else {
            throw err;
          }
        }

        if (seq !== requestSeqRef.current) return;

        setData(response);
        setSelectedDate(response.date);
        setSelectedVenueId(response.venue.id);
        setSearchParams(
          { venueId: response.venue.id, date: response.date },
          { replace: true },
        );

        if (silent) {
          setSelection((prev) => {
            if (!prev) return prev;
            const court = response.courts.find((c) => c.id === prev.courtId);
            const stillOpen =
              Boolean(court) &&
              prev.slotIndices.every((idx) => court!.slots[idx]?.state === 'open');
            if (!stillOpen) {
              setSelectionError(
                'One of your selected slots is no longer open. Pick another open time.',
              );
              return null;
            }
            return prev;
          });
        }
      } catch (err) {
        if (seq !== requestSeqRef.current) return;
        if (!silent) {
          if (err instanceof ApiError) {
            setError(err.message);
          } else {
            setError('Unable to load court availability. Refresh to try again.');
          }
        }
      } finally {
        if (!silent && seq === requestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [setSearchParams],
  );

  useEffect(() => {
    if (initializedRef.current) return;
    initializedRef.current = true;
    const requestedVenueId = selectedVenueIdRef.current;
    const requestedDate = selectedDateRef.current;

    void fetchPublicVenues()
      .then((list) => {
        setVenues(list);
        const matchingUrlVenue = requestedVenueId
          ? list.find((v) => v.id === requestedVenueId)
          : undefined;
        const firstId = matchingUrlVenue?.id ?? list[0]?.id ?? '';
        setSelectedVenueId(firstId);
        return load(requestedDate || undefined, firstId || undefined, {
          fallbackOnDateError: true,
        });
      })
      .catch(() =>
        load(requestedDate || undefined, requestedVenueId || undefined, {
          fallbackOnDateError: true,
        }),
      );
  }, [load]);

  useEffect(() => {
    const refreshSilently = () => {
      if (!initializedRef.current) return;
      void load(
        selectedDateRef.current || undefined,
        selectedVenueIdRef.current || undefined,
        { silent: true, fallbackOnDateError: true },
      );
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refreshSilently();
      }
    };

    window.addEventListener('focus', refreshSilently);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    const unsubscribe = subscribeAvailabilityChanges(refreshSilently);
    const pollTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        refreshSilently();
      }
    }, 30_000);

    return () => {
      window.removeEventListener('focus', refreshSilently);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      unsubscribe();
      window.clearInterval(pollTimer);
    };
  }, [load]);

  const handleVenueChange = (nextVenueId: string) => {
    setSelectedVenueId(nextVenueId);
    void load(selectedDate || undefined, nextVenueId, { fallbackOnDateError: true });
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
          `You can reserve up to ${data.max_hours_per_booking} consecutive hours in one booking.`,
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
    <section className="space-y-5">
      <div className="flex flex-col gap-4 border-b border-border pb-5 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0">
          <h1 className="m-0 text-2xl font-bold text-ink sm:text-3xl">Court availability</h1>
          <p className="mt-1.5 max-w-2xl text-sm text-ink-muted sm:text-[15px]">
            {data
              ? `Showing hours for ${data.venue.name} in ${data.timezone}. Pick consecutive open hours on one court.`
              : 'Pick consecutive open hours on a court to hold your slot.'}
          </p>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[auto_auto_auto] sm:items-end">
          {venues.length > 1 && (
            <div className="flex flex-col gap-1.5 sm:min-w-[200px]">
              <label htmlFor="availability-venue" className={LABEL_CLASS}>
                Venue
              </label>
              <select
                id="availability-venue"
                className={CONTROL_CLASS}
                value={selectedVenueId}
                onChange={(e) => handleVenueChange(e.target.value)}
              >
                {venues.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                    {v.location ? ` — ${v.location}` : ''}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="flex flex-col gap-1.5 sm:min-w-[165px]">
            <label htmlFor="availability-date" className={LABEL_CLASS}>
              Date
            </label>
            <input
              id="availability-date"
              type="date"
              className={CONTROL_CLASS}
              value={selectedDate}
              min={data?.min_date}
              max={data?.max_date}
              onChange={(e) => handleDateChange(e.target.value)}
            />
          </div>

          <button
            type="button"
            className={BTN_SECONDARY}
            onClick={() => void load(selectedDate || undefined, selectedVenueId || undefined)}
            disabled={loading}
          >
            <RefreshIcon />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {isStaff && (
        <Alert variant="info">
          Signed in as <strong>{user.role.toLowerCase()}</strong>. Online reservations are limited to
          player accounts. Use Bookings to record walk-ins or maintenance blocks.
        </Alert>
      )}

      <div className="flex flex-wrap items-center gap-2" aria-label="Slot status legend">
        {(['open', 'held', 'booked', 'blocked'] as const).map((state) => (
          <span
            key={state}
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold ${SLOT_STATE_STYLES[state]}`}
          >
            {SLOT_STATE_LABELS[state]}
          </span>
        ))}
      </div>

      {error && <Alert variant="error">{error}</Alert>}
      {selectionError && <Alert variant="warning">{selectionError}</Alert>}

      {loading ? (
        <div className={`${CARD_CLASS} p-8 text-center`} aria-busy="true">
          <p className="m-0 text-sm text-ink-muted">Loading live court availability...</p>
        </div>
      ) : data && data.courts.length === 0 ? (
        <div className={`${CARD_CLASS} p-8 text-center`}>
          <p className="m-0 text-base font-semibold text-ink">No active courts right now</p>
          <p className="mt-1.5 text-sm text-ink-muted">
            Check back later or choose a different venue above.
          </p>
        </div>
      ) : data && data.slots.length === 0 ? (
        <div className={`${CARD_CLASS} p-8 text-center`}>
          <p className="m-0 text-base font-semibold text-ink">No hours scheduled for this date</p>
          <p className="mt-1.5 text-sm text-ink-muted">
            Select another date to view available court slots.
          </p>
        </div>
      ) : data ? (
        <div className={`${CARD_CLASS} overflow-hidden`}>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px] border-collapse">
              <thead>
                <tr className="bg-surface-subtle">
                  <th
                    scope="col"
                    className="sticky left-0 z-10 w-[84px] border-b border-r border-border bg-surface-subtle px-3 py-3.5 text-left text-xs font-semibold text-ink-secondary"
                  >
                    Time
                  </th>
                  {data.courts.map((court) => (
                    <th
                      key={court.id}
                      scope="col"
                      className="min-w-[128px] border-b border-border px-3 py-3.5 text-center align-bottom"
                    >
                      <div className="font-display text-sm font-bold text-ink">{court.name}</div>
                      <div className="mt-1 flex flex-col items-center gap-0.5 text-xs font-normal text-ink-muted">
                        <span>{court.type}</span>
                        <span className="font-medium text-ink-secondary tabular-nums">
                          {data.currency} {court.hourlyRate}/hr
                        </span>
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-border/80">
                {data.slots.map((slot, slotIdx) => (
                  <tr key={slot.startAt} className="hover:bg-surface-subtle/50">
                    <th
                      scope="row"
                      className="sticky left-0 z-10 border-r border-border bg-white px-3 py-2 text-left text-sm font-semibold text-ink tabular-nums"
                    >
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
                          <td key={court.id} className="px-2 py-2 text-center">
                            <button
                              type="button"
                              aria-pressed={isSelected}
                              onClick={() => handleSlotClick(court, slotIdx)}
                              className={`inline-flex min-h-[44px] w-full min-w-[96px] items-center justify-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition-colors cursor-pointer ${
                                isSelected
                                  ? 'border-brand bg-brand text-white shadow-sm'
                                  : 'border-[#c2e4d3] bg-brand-soft text-brand hover:border-brand hover:bg-[#d3efe1]'
                              }`}
                            >
                              {isSelected && <CheckIcon className="h-3.5 w-3.5 shrink-0" />}
                              <span>{isSelected ? 'Selected' : SLOT_STATE_LABELS[state]}</span>
                            </button>
                          </td>
                        );
                      }

                      return (
                        <td key={court.id} className="px-2 py-2 text-center">
                          <span
                            className={`inline-flex min-h-[44px] w-full min-w-[96px] items-center justify-center rounded-lg border px-3 text-xs font-semibold ${SLOT_STATE_STYLES[state]}`}
                          >
                            {SLOT_STATE_LABELS[state]}
                          </span>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {selectedCourt && selectedSlots.length > 0 && data && (
        <div
          role="region"
          aria-label="Selected time slots"
          className="sticky bottom-3 z-20 rounded-xl border-2 border-brand bg-white p-4 shadow-[0_8px_24px_rgba(11,61,43,0.16)]"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:flex sm:flex-wrap sm:items-baseline">
              <div>
                <div className="font-display text-base font-bold text-ink">{selectedCourt.name}</div>
                <div className="text-xs text-ink-muted">{data.date}</div>
              </div>
              <div>
                <div className="font-semibold text-ink tabular-nums">
                  {selectedSlots[0].label}–
                  {String(selectedSlots[selectedSlots.length - 1].hour + 1).padStart(2, '0')}:00
                </div>
                <div className="text-xs text-ink-muted">
                  {selectedSlots.length} {selectedSlots.length === 1 ? 'hour' : 'hours'}
                </div>
              </div>
              <div className="col-span-2 pt-1 sm:col-span-1 sm:pt-0">
                <span className="text-xs text-ink-muted">Estimated total </span>
                <strong className="text-base font-bold text-brand tabular-nums">
                  {data.currency} {selectedCourt.hourlyRate * selectedSlots.length}
                </strong>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 sm:flex sm:shrink-0">
              <button type="button" className={BTN_SECONDARY} onClick={() => setSelection(null)}>
                Clear
              </button>
              <button type="button" className={BTN_PRIMARY} onClick={handleContinue}>
                {user ? 'Continue to confirm' : 'Sign in to book'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
