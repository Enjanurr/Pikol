import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Alert } from '../../components/Alert';
import { CheckIcon, RefreshIcon } from '../../components/Icons';
import { Modal } from '../../components/Modal';
import { useAuth } from '../../context/AuthContext';
import { ApiError } from '../../lib/api-client';
import { formatHour12, mergeSlotIndices, subscribeAvailabilityChanges } from '../../lib/booking-api';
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
  const [pendingSwitch, setPendingSwitch] = useState<{
    courtId: string;
    courtName: string;
    slotIdx: number;
  } | null>(null);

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
          const serverNowMs = response.server_now ? Date.parse(response.server_now) : null;
          setSelection((prev) => {
            if (!prev) return prev;
            const court = response.courts.find((c) => c.id === prev.courtId);
            const stillOpen =
              Boolean(court) &&
              prev.slotIndices.every((idx) => {
                const slot = response.slots[idx];
                const isPast = serverNowMs !== null && slot ? Date.parse(slot.startAt) <= serverNowMs : false;
                return !isPast && court!.slots[idx]?.state === 'open';
              });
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

  const serverNowMs = data?.server_now ? Date.parse(data.server_now) : null;

  const isSlotPast = (startAt: string): boolean =>
    serverNowMs !== null && Date.parse(startAt) <= serverNowMs;

  const handleSlotClick = (court: AvailabilityCourt, slotIdx: number) => {
    if (!data || isStaff) return;
    const slot = data.slots[slotIdx];
    const cell = court.slots[slotIdx];
    if (!slot || !cell || cell.state !== 'open' || isSlotPast(slot.startAt)) return;
    setSelectionError(null);

    if (!selection || selection.slotIndices.length === 0) {
      setSelection({ courtId: court.id, slotIndices: [slotIdx] });
      return;
    }

    if (selection.courtId !== court.id) {
      setPendingSwitch({ courtId: court.id, courtName: court.name, slotIdx });
      return;
    }

    if (selection.slotIndices.includes(slotIdx)) {
      const next = selection.slotIndices.filter((idx) => idx !== slotIdx);
      setSelection(next.length > 0 ? { courtId: court.id, slotIndices: next } : null);
      return;
    }

    setSelection({
      courtId: court.id,
      slotIndices: [...selection.slotIndices, slotIdx].sort((a, b) => a - b),
    });
  };

  const handleConfirmCourtSwitch = () => {
    if (!pendingSwitch) return;
    setSelectionError(null);
    setSelection({ courtId: pendingSwitch.courtId, slotIndices: [pendingSwitch.slotIdx] });
    setPendingSwitch(null);
  };

  const selectedCourt =
    data && selection ? data.courts.find((c) => c.id === selection.courtId) ?? null : null;
  const mergedRanges =
    data && selection ? mergeSlotIndices(selection.slotIndices, data.slots) : [];
  const totalSelectedHours = mergedRanges.reduce((sum, r) => sum + r.hours, 0);
  const exceedsMaxHours = Boolean(data && totalSelectedHours > data.max_hours_per_booking);
  const formattedRangesLabel = mergedRanges.map((r) => r.label).join(', ');

  const handleContinue = () => {
    if (!data || !selectedCourt || mergedRanges.length === 0 || exceedsMaxHours) return;
    const params = new URLSearchParams({
      venueId: data.venue.id,
      courtId: selectedCourt.id,
      date: data.date,
      blocks: mergedRanges.map((r) => `${r.startAt}~${r.endAt}`).join(','),
    });
    if (mergedRanges.length === 1) {
      params.set('startAt', mergedRanges[0].startAt);
      params.set('endAt', mergedRanges[0].endAt);
    }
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
              ? `Showing hours for ${data.venue.name} in ${data.timezone}. Pick open hours on one court. They don't have to be back to back.`
              : "Pick open hours on one court. They don't have to be back to back."}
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
                    className="sticky left-0 z-10 w-[96px] whitespace-nowrap border-b border-r border-border bg-surface-subtle px-3 py-3.5 text-left text-xs font-semibold text-ink-secondary"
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
                      className="sticky left-0 z-10 whitespace-nowrap border-r border-border bg-white px-3 py-2 text-left text-sm font-semibold text-ink tabular-nums"
                    >
                      {formatHour12(slot.hour)}
                    </th>
                    {data.courts.map((court) => {
                      const cell = court.slots[slotIdx];
                      const state = cell?.state ?? 'open';
                      const past = isSlotPast(slot.startAt);
                      const isSelected =
                        selection?.courtId === court.id &&
                        selection.slotIndices.includes(slotIdx);

                      if (state === 'open' && !past && !isStaff) {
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

                      if (state === 'open' && past) {
                        return (
                          <td key={court.id} className="px-2 py-2 text-center">
                            <span className="inline-flex min-h-[44px] w-full min-w-[96px] items-center justify-center rounded-lg border border-border bg-surface-subtle px-3 text-xs font-semibold text-ink-muted">
                              Past
                            </span>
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

      {selectedCourt && mergedRanges.length > 0 && data && (
        <div
          role="region"
          aria-label="Selected time slots"
          className="sticky bottom-3 z-20 space-y-2.5 rounded-xl border-2 border-brand bg-white p-4 shadow-[0_8px_24px_rgba(11,61,43,0.16)]"
        >
          {exceedsMaxHours && (
            <Alert variant="warning">
              You selected {totalSelectedHours} hours, which exceeds the limit of{' '}
              {data.max_hours_per_booking} total hours per booking. Remove{' '}
              {totalSelectedHours - data.max_hours_per_booking}{' '}
              {totalSelectedHours - data.max_hours_per_booking === 1 ? 'hour' : 'hours'} to
              continue.
            </Alert>
          )}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:flex sm:flex-wrap sm:items-baseline">
              <div>
                <div className="font-display text-base font-bold text-ink">{selectedCourt.name}</div>
                <div className="text-xs text-ink-muted">
                  {data.date} ({data.timezone})
                </div>
              </div>
              <div>
                <div className="font-semibold text-ink tabular-nums">{formattedRangesLabel}</div>
                <div className="text-xs text-ink-muted">
                  {totalSelectedHours} {totalSelectedHours === 1 ? 'hour' : 'hours'}
                  {mergedRanges.length > 1 ? ` · ${mergedRanges.length} blocks` : ''}
                </div>
              </div>
              <div className="pt-1 sm:pt-0">
                <span className="text-xs text-ink-muted">Estimated total </span>
                <strong className="text-base font-bold text-brand tabular-nums">
                  {data.currency} {selectedCourt.hourlyRate * totalSelectedHours}
                </strong>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 sm:flex sm:shrink-0">
              <button type="button" className={BTN_SECONDARY} onClick={() => setSelection(null)}>
                Clear
              </button>
              <button
                type="button"
                className={BTN_PRIMARY}
                disabled={exceedsMaxHours}
                onClick={handleContinue}
              >
                {user ? 'Continue to confirm' : 'Sign in to book'}
              </button>
            </div>
          </div>
        </div>
      )}

      <Modal
        open={Boolean(pendingSwitch)}
        title="Switch court?"
        subtitle="Each booking covers open hours on one court."
        onClose={() => setPendingSwitch(null)}
      >
        {pendingSwitch && selectedCourt && (
          <div className="space-y-4">
            <p className="m-0 text-sm text-ink-secondary">
              You already selected hours on <strong>{selectedCourt.name}</strong>. Clear your
              current selection and switch to <strong>{pendingSwitch.courtName}</strong>?
            </p>
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                className={BTN_SECONDARY}
                onClick={() => setPendingSwitch(null)}
              >
                Keep current selection
              </button>
              <button type="button" className={BTN_PRIMARY} onClick={handleConfirmCourtSwitch}>
                Switch court
              </button>
            </div>
          </div>
        )}
      </Modal>
    </section>
  );
}
