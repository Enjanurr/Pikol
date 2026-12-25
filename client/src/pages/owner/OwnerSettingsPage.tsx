import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Alert } from '../../components/Alert';
import { useAuth } from '../../context/AuthContext';
import { ApiError } from '../../lib/api-client';
import { formatHour12 } from '../../lib/booking-api';
import { BTN_PRIMARY, CARD_CLASS, CONTROL_CLASS, LABEL_CLASS } from '../../lib/ui';
import {
  fetchManagedVenues,
  fetchOwnerSettings,
  updateOwnerSettings,
  type ManagedVenue,
  type VenueSettings,
} from '../../lib/venue-api';

const WHOLE_HOURS = Array.from({ length: 24 }, (_, h) => h);

function hourToApiValue(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`;
}

function toHourInput(timeStr: string): string {
  return timeStr.slice(0, 5);
}

export function OwnerSettingsPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN';
  const [venues, setVenues] = useState<ManagedVenue[]>([]);
  const [selectedVenueId, setSelectedVenueId] = useState<string>('');
  const [settings, setSettings] = useState<VenueSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(
    async (venueIdOverride?: string) => {
      setLoading(true);
      setError(null);
      try {
        let targetVenueId = venueIdOverride;
        if (isAdmin && !targetVenueId) {
          const list = await fetchManagedVenues();
          setVenues(list);
          targetVenueId = list[0]?.id;
          if (targetVenueId) {
            setSelectedVenueId(targetVenueId);
          }
        }
        const data = await fetchOwnerSettings(targetVenueId || undefined);
        setSettings(data);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Unable to load venue settings.');
      } finally {
        setLoading(false);
      }
    },
    [isAdmin],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const handleVenueChange = (nextVenueId: string) => {
    setSelectedVenueId(nextVenueId);
    setNotice(null);
    void load(nextVenueId);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!settings) return;
    if (isAdmin && !selectedVenueId) {
      setError('Select a venue before saving settings.');
      return;
    }
    setError(null);
    setNotice(null);
    setSaving(true);

    try {
      const updated = await updateOwnerSettings({
        ...(isAdmin ? { venue_id: selectedVenueId } : {}),
        timezone: settings.timezone.trim(),
        open_time: toHourInput(settings.open_time),
        close_time: toHourInput(settings.close_time),
        currency: settings.currency.trim(),
        booking_window_days: Number(settings.booking_window_days),
        lead_cutoff_min: Number(settings.lead_cutoff_min),
        cancel_cutoff_hours: Number(settings.cancel_cutoff_hours),
        hold_minutes: Number(settings.hold_minutes),
        review_window_hours: Number(settings.review_window_hours),
        no_show_grace_min: Number(settings.no_show_grace_min),
        max_hours_per_booking: Number(settings.max_hours_per_booking),
        max_pending_per_user: Number(settings.max_pending_per_user),
        proof_required: settings.proof_required,
      });
      setSettings(updated);
      setNotice('Venue settings saved. Existing bookings are unaffected.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to save venue settings.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="space-y-5">
      <div className="border-b border-border pb-5">
        <h1 className="m-0 text-2xl font-bold text-ink sm:text-3xl">Venue settings</h1>
        <p className="mt-1.5 text-sm text-ink-muted">
          Configure operating hours, booking rules, and timezone. Changes never alter existing
          bookings.
        </p>
      </div>

      {isAdmin && venues.length > 0 && (
        <div className={`${CARD_CLASS} p-5`}>
          <div className="flex max-w-md flex-col gap-1.5">
            <label htmlFor="s-venue" className={LABEL_CLASS}>
              Venue
            </label>
            <select
              id="s-venue"
              className={CONTROL_CLASS}
              value={selectedVenueId}
              onChange={(e) => handleVenueChange(e.target.value)}
              disabled={saving}
            >
              {venues.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name} ({v.owner_email}){v.owner_is_active ? '' : ' — Disabled'}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      {error && <Alert variant="error">{error}</Alert>}
      {notice && <Alert variant="success">{notice}</Alert>}

      {loading ? (
        <div className={`${CARD_CLASS} p-8 text-center`} aria-busy="true">
          <p className="m-0 text-sm text-ink-muted">Loading venue settings...</p>
        </div>
      ) : settings ? (
        <form onSubmit={handleSubmit} className={`${CARD_CLASS} space-y-6 p-5 sm:p-7`}>
          <div className="space-y-4">
            <div>
              <h2 className="m-0 text-base font-semibold text-ink">Schedule and locale</h2>
              <p className="mt-0.5 text-xs text-ink-muted">
                All hours are evaluated on whole hours in this timezone.
              </p>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <label htmlFor="s-timezone" className={LABEL_CLASS}>
                  Timezone (IANA whole-hour offset)
                </label>
                <input
                  id="s-timezone"
                  type="text"
                  className={CONTROL_CLASS}
                  value={settings.timezone}
                  onChange={(e) => setSettings({ ...settings, timezone: e.target.value })}
                  disabled={saving}
                  required
                />
                <small className="text-xs text-ink-muted">
                  Example: Asia/Manila, UTC, America/New_York.
                </small>
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor="s-currency" className={LABEL_CLASS}>
                  Currency
                </label>
                <input
                  id="s-currency"
                  type="text"
                  maxLength={10}
                  className={CONTROL_CLASS}
                  value={settings.currency}
                  onChange={(e) => setSettings({ ...settings, currency: e.target.value })}
                  disabled={saving}
                  required
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor="s-open-time" className={LABEL_CLASS}>
                  Open time (whole hour)
                </label>
                <select
                  id="s-open-time"
                  className={CONTROL_CLASS}
                  value={toHourInput(settings.open_time)}
                  onChange={(e) => setSettings({ ...settings, open_time: e.target.value })}
                  disabled={saving}
                  required
                >
                  {WHOLE_HOURS.map((h) => (
                    <option key={h} value={hourToApiValue(h)}>
                      {formatHour12(h)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor="s-close-time" className={LABEL_CLASS}>
                  Close time (whole hour)
                </label>
                <select
                  id="s-close-time"
                  className={CONTROL_CLASS}
                  value={toHourInput(settings.close_time)}
                  onChange={(e) => setSettings({ ...settings, close_time: e.target.value })}
                  disabled={saving}
                  required
                >
                  {WHOLE_HOURS.map((h) => (
                    <option key={h} value={hourToApiValue(h)}>
                      {formatHour12(h)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          <div className="space-y-4 border-t border-border pt-6">
            <div>
              <h2 className="m-0 text-base font-semibold text-ink">
                Booking and cancellation rules
              </h2>
              <p className="mt-0.5 text-xs text-ink-muted">
                Controls how far ahead players can book and when they can cancel online.
              </p>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <label htmlFor="s-window" className={LABEL_CLASS}>
                  Booking window (days)
                </label>
                <input
                  id="s-window"
                  type="number"
                  min={1}
                  className={CONTROL_CLASS}
                  value={settings.booking_window_days}
                  onChange={(e) =>
                    setSettings({ ...settings, booking_window_days: Number(e.target.value) })
                  }
                  disabled={saving}
                  required
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor="s-lead-cutoff" className={LABEL_CLASS}>
                  Last-minute cutoff (min)
                </label>
                <input
                  id="s-lead-cutoff"
                  type="number"
                  min={0}
                  className={CONTROL_CLASS}
                  value={settings.lead_cutoff_min}
                  onChange={(e) =>
                    setSettings({ ...settings, lead_cutoff_min: Number(e.target.value) })
                  }
                  disabled={saving}
                  required
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor="s-cancel-cutoff" className={LABEL_CLASS}>
                  Free cancel cutoff (hours)
                </label>
                <input
                  id="s-cancel-cutoff"
                  type="number"
                  min={0}
                  className={CONTROL_CLASS}
                  value={settings.cancel_cutoff_hours}
                  onChange={(e) =>
                    setSettings({ ...settings, cancel_cutoff_hours: Number(e.target.value) })
                  }
                  disabled={saving}
                  required
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor="s-max-hours" className={LABEL_CLASS}>
                  Max hours per booking
                </label>
                <input
                  id="s-max-hours"
                  type="number"
                  min={1}
                  className={CONTROL_CLASS}
                  value={settings.max_hours_per_booking}
                  onChange={(e) =>
                    setSettings({ ...settings, max_hours_per_booking: Number(e.target.value) })
                  }
                  disabled={saving}
                  required
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor="s-max-pending" className={LABEL_CLASS}>
                  Max active pending holds per player
                </label>
                <input
                  id="s-max-pending"
                  type="number"
                  min={1}
                  className={CONTROL_CLASS}
                  value={settings.max_pending_per_user}
                  onChange={(e) =>
                    setSettings({ ...settings, max_pending_per_user: Number(e.target.value) })
                  }
                  disabled={saving}
                  required
                />
              </div>
            </div>
          </div>

          <div className="space-y-4 border-t border-border pt-6">
            <div>
              <h2 className="m-0 text-base font-semibold text-ink">Payment and attendance</h2>
              <p className="mt-0.5 text-xs text-ink-muted">
                Timers are enforced in the database even if the server restarts.
              </p>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <label htmlFor="s-hold" className={LABEL_CLASS}>
                  Payment hold (min)
                </label>
                <input
                  id="s-hold"
                  type="number"
                  min={1}
                  className={CONTROL_CLASS}
                  value={settings.hold_minutes}
                  onChange={(e) =>
                    setSettings({ ...settings, hold_minutes: Number(e.target.value) })
                  }
                  disabled={saving}
                  required
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor="s-review" className={LABEL_CLASS}>
                  Payment review window (hours)
                </label>
                <input
                  id="s-review"
                  type="number"
                  min={1}
                  className={CONTROL_CLASS}
                  value={settings.review_window_hours}
                  onChange={(e) =>
                    setSettings({ ...settings, review_window_hours: Number(e.target.value) })
                  }
                  disabled={saving}
                  required
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor="s-no-show" className={LABEL_CLASS}>
                  No-show grace (min)
                </label>
                <input
                  id="s-no-show"
                  type="number"
                  min={0}
                  className={CONTROL_CLASS}
                  value={settings.no_show_grace_min}
                  onChange={(e) =>
                    setSettings({ ...settings, no_show_grace_min: Number(e.target.value) })
                  }
                  disabled={saving}
                  required
                />
              </div>
            </div>

            <label className="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-lg border border-border bg-surface-subtle px-4 py-2.5 text-sm font-medium text-ink">
              <input
                type="checkbox"
                className="h-4 w-4 accent-brand"
                checked={settings.proof_required}
                onChange={(e) => setSettings({ ...settings, proof_required: e.target.checked })}
                disabled={saving}
              />
              <span>Require payment proof upload for online bookings</span>
            </label>
          </div>

          <div className="border-t border-border pt-5">
            <button type="submit" className={`${BTN_PRIMARY} w-full sm:w-auto`} disabled={saving}>
              {saving ? 'Saving...' : 'Save settings'}
            </button>
          </div>
        </form>
      ) : null}
    </section>
  );
}
