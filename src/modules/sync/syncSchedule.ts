import { hhmmToMinutes, istTimeFromInstant } from '../../utils/istTime.js';

/**
 * Time windows for the automatic machine update (IST). Inside a window the system fetches every `everyMinutes`;
 * outside every window it does nothing. Both ends are included, and a window may cross midnight (19:00 -> 09:00).
 */
export interface SyncWindow {
  from: string; // "HH:mm"
  to: string;   // "HH:mm"
  everyMinutes: number;
}

// The opening schedule lives with the other policy defaults (DEFAULT_SYNC_WINDOWS in policy.service.ts).

/** If the last update is older than this, one update runs even outside the windows (the server was off or asleep). */
export const CATCH_UP_AFTER_MS = 9 * 60 * 60_000;

const minuteOfDay = (instant: Date): number => hhmmToMinutes(istTimeFromInstant(instant)) ?? 0;

export function inWindow(minute: number, w: SyncWindow): boolean {
  const f = hhmmToMinutes(w.from);
  const t = hhmmToMinutes(w.to);
  if (f === null || t === null) return false;
  return f <= t ? minute >= f && minute <= t : minute >= f || minute <= t;
}

const wholeMinutes = (ms: number): number => Math.floor(ms / 60_000);

/** Is an update due at this minute? `last` is the start of the previous update (null = never). */
export function isDue(now: Date, last: Date | null, windows: SyncWindow[]): boolean {
  if (!last) return true;
  const elapsed = wholeMinutes(now.getTime()) - wholeMinutes(last.getTime());
  if (elapsed < 0) return false;
  if (now.getTime() - last.getTime() > CATCH_UP_AFTER_MS) return true;
  const m = minuteOfDay(now);
  const every = windows.filter((w) => inWindow(m, w)).map((w) => Math.max(1, w.everyMinutes));
  if (!every.length) return false;
  return elapsed >= Math.min(...every);
}

/** The next minute an update would start, assuming nothing runs before then. null when no window exists. */
export function nextDue(now: Date, last: Date | null, windows: SyncWindow[]): Date | null {
  if (!windows.length) return null;
  const start = wholeMinutes(now.getTime());
  for (let i = 1; i <= 36 * 60; i++) {
    const t = new Date((start + i) * 60_000);
    if (isDue(t, last, windows)) return t;
  }
  return null;
}

const label = (hhmm: string): string => {
  const mins = hhmmToMinutes(hhmm) ?? 0;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`;
};

const everyLabel = (n: number): string => (n % 60 === 0 ? (n === 60 ? 'every hour' : `every ${n / 60} hours`) : `every ${n} minutes`);

/** Plain-words description, one line per window. */
export function describeWindows(windows: SyncWindow[]): string[] {
  return windows.map((w) => `${label(w.from)} to ${label(w.to)}: ${everyLabel(w.everyMinutes)}`);
}
