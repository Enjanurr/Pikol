import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useAuth } from '../../context/AuthContext';
import { ApiError } from '../../lib/api-client';
import {
  fetchManagedVenues,
  fetchOwnerSettings,
  updateOwnerSettings,
  type ManagedVenue,
  type VenueSettings,
} from '../../lib/venue-api';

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

  const load = useCallback(async (venueIdOverride?: string) => {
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
  }, [isAdmin]);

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
    <section className="page-container">
      <div className="page-header">
        <div>
          <h1>Venue Settings</h1>
          <p className="subtitle">
            Configure operating hours, booking rules, and timezone. Changes do not alter existing bookings.
          </p>
        </div>
      </div>

      {isAdmin && venues.length > 0 && (
        <div className="card wide-card section-card">
          <div className="field">
            <label htmlFor="s-venue">Venue</label>
            <select
              id="s-venue"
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

      {loading ? (
        <div className="card wide-card status-box" aria-busy="true">
          <p>Loading venue settings...</p>
        </div>
      ) : settings ? (
        <form onSubmit={handleSubmit} className="card wide-card settings-form">
          <div className="settings-grid">
            <div className="field">
              <label htmlFor="s-timezone">Timezone (IANA whole-hour offset)</label>
              <input
                id="s-timezone"
                type="text"
                value={settings.timezone}
                onChange={(e) => setSettings({ ...settings, timezone: e.target.value })}
                disabled={saving}
                required
              />
              <small className="field-hint">Example: Asia/Manila, UTC, America/New_York.</small>
            </div>

            <div className="field">
              <label htmlFor="s-currency">Currency</label>
              <input
                id="s-currency"
                type="text"
                maxLength={10}
                value={settings.currency}
                onChange={(e) => setSettings({ ...settings, currency: e.target.value })}
                disabled={saving}
                required
              />
            </div>

            <div className="field">
              <label htmlFor="s-open-time">Open time (whole hour)</label>
              <input
                id="s-open-time"
                type="text"
                value={toHourInput(settings.open_time)}
                onChange={(e) => setSettings({ ...settings, open_time: e.target.value })}
                disabled={saving}
                placeholder="06:00"
                required
              />
            </div>

            <div className="field">
              <label htmlFor="s-close-time">Close time (whole hour)</label>
              <input
                id="s-close-time"
                type="text"
                value={toHourInput(settings.close_time)}
                onChange={(e) => setSettings({ ...settings, close_time: e.target.value })}
                disabled={saving}
                placeholder="22:00"
                required
              />
            </div>

            <div className="field">
              <label htmlFor="s-window">Booking window (days)</label>
              <input
                id="s-window"
                type="number"
                min={1}
                value={settings.booking_window_days}
                onChange={(e) =>
                  setSettings({ ...settings, booking_window_days: Number(e.target.value) })
                }
                disabled={saving}
                required
              />
            </div>

            <div className="field">
              <label htmlFor="s-lead-cutoff">Last-minute cutoff (min)</label>
              <input
                id="s-lead-cutoff"
                type="number"
                min={0}
                value={settings.lead_cutoff_min}
                onChange={(e) =>
                  setSettings({ ...settings, lead_cutoff_min: Number(e.target.value) })
                }
                disabled={saving}
                required
              />
            </div>

            <div className="field">
              <label htmlFor="s-cancel-cutoff">Free cancel cutoff (hours)</label>
              <input
                id="s-cancel-cutoff"
                type="number"
                min={0}
                value={settings.cancel_cutoff_hours}
                onChange={(e) =>
                  setSettings({ ...settings, cancel_cutoff_hours: Number(e.target.value) })
                }
                disabled={saving}
                required
              />
            </div>

            <div className="field">
              <label htmlFor="s-hold">Payment hold (min)</label>
              <input
                id="s-hold"
                type="number"
                min={1}
                value={settings.hold_minutes}
                onChange={(e) => setSettings({ ...settings, hold_minutes: Number(e.target.value) })}
                disabled={saving}
                required
              />
            </div>

            <div className="field">
              <label htmlFor="s-review">Payment review window (hours)</label>
              <input
                id="s-review"
                type="number"
                min={1}
                value={settings.review_window_hours}
                onChange={(e) =>
                  setSettings({ ...settings, review_window_hours: Number(e.target.value) })
                }
                disabled={saving}
                required
              />
            </div>

            <div className="field">
              <label htmlFor="s-no-show">No-show grace (min)</label>
              <input
                id="s-no-show"
                type="number"
                min={0}
                value={settings.no_show_grace_min}
                onChange={(e) =>
                  setSettings({ ...settings, no_show_grace_min: Number(e.target.value) })
                }
                disabled={saving}
                required
              />
            </div>

            <div className="field">
              <label htmlFor="s-max-hours">Max hours per booking</label>
              <input
                id="s-max-hours"
                type="number"
                min={1}
                value={settings.max_hours_per_booking}
                onChange={(e) =>
                  setSettings({ ...settings, max_hours_per_booking: Number(e.target.value) })
                }
                disabled={saving}
                required
              />
            </div>

            <div className="field">
              <label htmlFor="s-max-pending">Max active pending holds per booker</label>
              <input
                id="s-max-pending"
                type="number"
                min={1}
                value={settings.max_pending_per_user}
                onChange={(e) =>
                  setSettings({ ...settings, max_pending_per_user: Number(e.target.value) })
                }
                disabled={saving}
                required
              />
            </div>
          </div>

          <label className="checkbox-field">
            <input
              type="checkbox"
              checked={settings.proof_required}
              onChange={(e) => setSettings({ ...settings, proof_required: e.target.checked })}
              disabled={saving}
            />
            <span>Require payment proof upload for online bookings</span>
          </label>

          <div className="actions-row">
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Saving...' : 'Save settings'}
            </button>
          </div>
        </form>
      ) : null}
    </section>
  );
}
