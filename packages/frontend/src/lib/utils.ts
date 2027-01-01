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

export function buildMapUrl(location: string, service: MapService): string {
  const q = encodeURIComponent(location);
  switch (service) {
    case 'google': return `https://www.google.com/maps/search/?api=1&query=${q}`;
    case 'apple':  return `https://maps.apple.com/?q=${q}`;
    default:       return `https://www.openstreetmap.org/search?query=${q}`;
  }
}

/**
 * Puts text on the clipboard; false when the browser refuses. The async clipboard
 * exists only in a secure context, and DAVe is often served over plain HTTP on a
 * LAN, so it falls back to copying from a hidden textarea.
 */
export async function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Denied (no user gesture, a permissions policy): try the fallback.
    }
  }
  const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  try {
    // Deprecated, but the only way to copy outside a secure context.
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    area.remove();
    previous?.focus();
  }
}

/** A phone number as a tel:/sms: target: no spaces, and "x123" as an extension. */
export function phoneHref(scheme: 'tel' | 'sms', value: string): string {
  const number = value
    .trim()
    .replace(/\s*(?:x|ext\.?)\s*(\d+)$/i, ';ext=$1')
    .replace(/\s+/g, '');
  return `${scheme}:${scheme === 'sms' ? number.replace(/;ext=\d+$/, '') : number}`;
}
