const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;

export interface VenueLocalParts {
  date: string;
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function getFormatter(timeZone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
}

export function getVenueLocalParts(instant: Date, timeZone: string): VenueLocalParts {
  const parts = getFormatter(timeZone).formatToParts(instant);
  const map: Record<string, number> = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      map[part.type] = Number(part.value);
    }
  }
  const year = map.year;
  const month = map.month;
  const day = map.day;
  const hour = map.hour === 24 ? 0 : map.hour;
  const minute = map.minute;
  const second = map.second;
  const date = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return { date, year, month, day, hour, minute, second };
}

export function getTimezoneOffsetMinutes(timeZone: string, instant: Date): number {
  const local = getVenueLocalParts(instant, timeZone);
  const asUtcMs = Date.UTC(
    local.year,
    local.month - 1,
    local.day,
    local.hour,
    local.minute,
    local.second,
  );
  const instantSecMs = Math.floor(instant.getTime() / 1000) * 1000;
  return Math.round((asUtcMs - instantSecMs) / 60_000);
}

export function isValidWholeHourTimezone(timeZone: string): boolean {
  if (!timeZone || typeof timeZone !== 'string') return false;
  const trimmed = timeZone.trim();
  if (trimmed.length === 0) return false;
  try {
    // Reject invalid IANA timezone names.
    getFormatter(trimmed);
  } catch {
    return false;
  }

  // Verify whole-hour UTC offset in both winter and summer (handles DST zones).
  const jan = new Date(Date.UTC(2026, 0, 1, 0, 0, 0));
  const jul = new Date(Date.UTC(2026, 6, 1, 0, 0, 0));
  return (
    getTimezoneOffsetMinutes(trimmed, jan) % 60 === 0 &&
    getTimezoneOffsetMinutes(trimmed, jul) % 60 === 0
  );
}

export function isWholeHourInstant(instant: Date): boolean {
  return (
    Number.isFinite(instant.getTime()) &&
    instant.getUTCMinutes() === 0 &&
    instant.getUTCSeconds() === 0 &&
    instant.getUTCMilliseconds() === 0
  );
}

export function parseDateString(dateStr: string): { year: number; month: number; day: number } | null {
  const match = DATE_RE.exec(dateStr.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

export function addDaysToDateString(dateStr: string, days: number): string {
  const parsed = parseDateString(dateStr);
  if (!parsed) {
    throw new Error(`Invalid date string "${dateStr}". Expected YYYY-MM-DD.`);
  }
  const dt = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day + days));
  return `${String(dt.getUTCFullYear()).padStart(4, '0')}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

export function parseTimeToHour(timeStr: string): number {
  const match = TIME_RE.exec(timeStr.trim());
  if (!match) {
    throw new Error(`Invalid time string "${timeStr}". Expected HH:00 or HH:00:00.`);
  }
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = Number(match[3] ?? '0');
  if (minute !== 0 || second !== 0 || hour < 0 || hour > 23) {
    throw new Error(`Time "${timeStr}" must be a whole hour between 00:00 and 23:00.`);
  }
  return hour;
}

export function venueDateHourToUtc(dateStr: string, hour: number, timeZone: string): Date {
  const parsed = parseDateString(dateStr);
  if (!parsed) {
    throw new Error(`Invalid date string "${dateStr}". Expected YYYY-MM-DD.`);
  }
  if (!Number.isInteger(hour) || hour < 0 || hour > 24) {
    throw new Error(`Hour must be an integer between 0 and 24, got ${hour}.`);
  }
  if (!isValidWholeHourTimezone(timeZone)) {
    throw new Error(`Timezone "${timeZone}" must be a valid whole-hour UTC offset IANA timezone.`);
  }

  const guessUtcMs = Date.UTC(parsed.year, parsed.month - 1, parsed.day, hour, 0, 0);
  const firstOffsetMin = getTimezoneOffsetMinutes(timeZone, new Date(guessUtcMs));
  const adjustedMs = guessUtcMs - firstOffsetMin * 60_000;
  const secondOffsetMin = getTimezoneOffsetMinutes(timeZone, new Date(adjustedMs));
  return new Date(guessUtcMs - secondOffsetMin * 60_000);
}
