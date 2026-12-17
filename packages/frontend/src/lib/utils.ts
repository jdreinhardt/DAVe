import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import type { MapService } from '../contexts/Settings';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// Public source repo. The AGPL §13 source offer to network users links here,
// from both the login page and the sidebar (OIDC users never see the login
// page) — keep it present and current if the repo ever moves.
export const SOURCE_REPO_URL = 'https://github.com/jdreinhardt/DAVe';

/**
 * Lighten a hex color by mixing it toward white by `amount` (0–1).
 * Used to tint the calendar tasks layer a slightly lighter shade than its
 * source calendar so tasks are discernible from that calendar's events.
 * Returns the input unchanged if it isn't a parseable #RGB / #RRGGBB color.
 */
export function lightenHex(color: string, amount = 0.35): string {
  let hex = color.trim().replace(/^#/, '');
  if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('');
  if (hex.length !== 6 || /[^0-9a-fA-F]/.test(hex)) return color;
  const mix = (c: number) => Math.round(c + (255 - c) * amount);
  const toHex = (c: number) => mix(c).toString(16).padStart(2, '0');
  return `#${toHex(parseInt(hex.slice(0, 2), 16))}${toHex(parseInt(hex.slice(2, 4), 16))}${toHex(parseInt(hex.slice(4, 6), 16))}`;
}

/**
 * Darken a hex color by mixing it toward black by `amount` (0–1). Used to tint
 * the calendar journals layer a shade darker than its source calendar (the
 * mirror of lightenHex, which tints the tasks layer lighter).
 */
export function darkenHex(color: string, amount = 0.25): string {
  let hex = color.trim().replace(/^#/, '');
  if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('');
  if (hex.length !== 6 || /[^0-9a-fA-F]/.test(hex)) return color;
  const mix = (c: number) => Math.round(c * (1 - amount));
  const toHex = (c: number) => mix(c).toString(16).padStart(2, '0');
  return `#${toHex(parseInt(hex.slice(0, 2), 16))}${toHex(parseInt(hex.slice(2, 4), 16))}${toHex(parseInt(hex.slice(4, 6), 16))}`;
}

/**
 * Build a local-midnight Date, or null if the parts aren't a real calendar date.
 * The Date constructor silently rolls over out-of-range parts (month 13 → January
 * of the next year), so compare the result back against the inputs.
 */
function makeLocalDate(year: number, month: number, day: number): Date | null {
  const d = new Date(year, month - 1, day);
  if (Number.isNaN(d.getTime())) return null;
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) return null;
  return d;
}

/**
 * Parse a *floating* calendar date — one carrying no timezone, such as a vCard
 * BDAY/ANNIVERSARY or a date-only VJOURNAL DTSTART — into a Date at local midnight.
 *
 * `new Date('1985-04-15')` is specified to parse the date-only ISO form as UTC
 * midnight, so formatting it for display shows the *previous* day everywhere west
 * of UTC. A birthday has no timezone attached, so it must never make a round trip
 * through UTC; building it from its parts pins it to local midnight instead.
 *
 * Accepts `YYYY-MM-DD`, the vCard no-year forms `--MMDD` (4.0) and `--MM-DD`, and
 * defers to the native parser for values carrying a time component (those have a
 * real offset, so UTC interpretation is correct). `hasYear` is false for the
 * no-year forms, letting callers omit the year from the formatted output.
 * Returns null when the value isn't a date at all.
 */
export function parseFloatingDate(value: string): { date: Date; hasYear: boolean } | null {
  const v = value.trim();

  // No-year birthday. The placeholder year only has to render month/day, but it
  // must be a leap year so that --0229 stays valid.
  const noYear = v.match(/^--(\d{2})-?(\d{2})$/);
  if (noYear) {
    const date = makeLocalDate(2000, Number(noYear[1]), Number(noYear[2]));
    return date ? { date, hasYear: false } : null;
  }

  const dateOnly = v.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnly) {
    const date = makeLocalDate(Number(dateOnly[1]), Number(dateOnly[2]), Number(dateOnly[3]));
    return date ? { date, hasYear: true } : null;
  }

  const date = new Date(v);
  return Number.isNaN(date.getTime()) ? null : { date, hasYear: true };
}

export function buildMapUrl(location: string, service: MapService): string {
  const q = encodeURIComponent(location);
  switch (service) {
    case 'google': return `https://www.google.com/maps/search/?api=1&query=${q}`;
    case 'apple':  return `https://maps.apple.com/?q=${q}`;
    default:       return `https://www.openstreetmap.org/search?query=${q}`;
  }
}
