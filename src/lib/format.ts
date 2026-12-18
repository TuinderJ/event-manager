import type { Timestamp } from 'spacetimedb';
import type { MenuCategory, PublicEvent, RsvpStatus } from '../module_bindings/types';

export type StatusTag = RsvpStatus['tag'];
export type CategoryTag = MenuCategory['tag'];

export const STATUS: Record<StatusTag, { label: string; pill: string; cls: string }> = {
  Going: { label: 'Going', pill: 'Going', cls: 'going' },
  Maybe: { label: 'Maybe', pill: 'Maybe', cls: 'maybe' },
  Invited: { label: 'Invited', pill: 'Invited', cls: 'invited' },
  Declined: { label: 'Not going', pill: 'Declined', cls: 'declined' },
};

export const CATEGORIES: { tag: CategoryTag; label: string; emoji: string; cls: string }[] = [
  { tag: 'Meal', label: 'Meals', emoji: '🍔', cls: 'meal' },
  { tag: 'Sides', label: 'Sides', emoji: '🍟', cls: 'sides' },
  { tag: 'Drinks', label: 'Drinks', emoji: '🥤', cls: 'drinks' },
  { tag: 'Desserts', label: 'Desserts', emoji: '🥧', cls: 'desserts' },
];
export const categoryMeta = (tag: CategoryTag) => CATEGORIES.find(c => c.tag === tag)!;

// ─── Phone numbers (US only) ────────────────────────────────────────────────

/** Returns +1XXXXXXXXXX, or null if not a valid US number. Mirrors the backend. */
export function normalizePhone(raw: string): string | null {
  let d = raw.replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('1')) d = d.slice(1);
  if (d.length !== 10 || d[0] < '2' || d[3] < '2') return null;
  return `+1${d}`;
}

/** Formats digits as the user types: (555) 234-5678. */
export function formatPhoneInput(raw: string): string {
  let d = raw.replace(/\D/g, '');
  if (d.length > 10 && d.startsWith('1')) d = d.slice(1);
  d = d.slice(0, 10);
  if (d.length <= 3) return d.length ? `(${d}` : '';
  if (d.length <= 6) return `(${d.slice(0, 3)}) ${d.slice(3)}`;
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
}

export function formatPhone(e164: string): string {
  return formatPhoneInput(e164.replace(/^\+1/, ''));
}

// ─── Dates ──────────────────────────────────────────────────────────────────

const DAY_MS = 24 * 60 * 60 * 1000;

function safeZone(tz: string): string | undefined {
  if (!tz) return undefined;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return undefined;
  }
}

export function formatWhen(start: Timestamp, end: Timestamp | undefined, tz: string): string {
  const timeZone = safeZone(tz);
  const s = start.toDate();
  const day = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: s.getFullYear() === new Date().getFullYear() ? undefined : 'numeric', timeZone });
  const time = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone });
  const timeTz = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone, timeZoneName: 'short' });
  if (!end) return `${day.format(s)} · ${timeTz.format(s)}`;
  const e = end.toDate();
  if (day.format(s) === day.format(e)) return `${day.format(s)} · ${time.format(s)} – ${timeTz.format(e)}`;
  return `${day.format(s)} ${time.format(s)} – ${day.format(e)} ${timeTz.format(e)}`;
}

export function formatShortDate(start: Timestamp, tz: string): string {
  return new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: safeZone(tz) }).format(start.toDate());
}

/** Read-only one week after the start time (same rule as the backend). */
export function isArchived(start: Timestamp): boolean {
  return Date.now() >= start.toDate().getTime() + 7 * DAY_MS;
}

/** Past = ended (or, with no end time, 12 hours after it started). */
export function isPast(start: Timestamp, end: Timestamp | undefined): boolean {
  const endMs = end ? end.toDate().getTime() : start.toDate().getTime() + DAY_MS / 2;
  return Date.now() > endMs;
}

/** Date → value for <input type="datetime-local"> in the browser's time zone. */
export function toLocalInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone ?? '';

// ─── Calendar, maps, sharing ────────────────────────────────────────────────

/** "Hi Ann! You're invited to … RSVP and see the menu here: <link>" */
export function inviteMessage(guestName: string, ev: PublicEvent): string {
  const first = guestName.trim().split(/\s+/)[0] || guestName;
  return `Hi ${first}! You're invited to ${ev.title} on ${eventWhen(ev)}. RSVP and see what's on the menu here: ${inviteUrl(ev.code)}`;
}

const eventWhen = (ev: PublicEvent) =>
  new Intl.DateTimeFormat('en-US', {
    weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: safeZone(ev.timeZone), timeZoneName: 'short',
  }).format(ev.startsAt.toDate());

/** sms: link that opens the texting app with the number and message filled in. */
export function smsUrl(phone: string, body: string): string {
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  return `sms:${phone}${ios ? '&' : '?'}body=${encodeURIComponent(body)}`;
}

export const inviteUrl = (code: string) => `${window.location.origin}/event/${code}`;

/** Opening this signs the co-host in and brings them back to the event. */
export const cohostInviteUrl = (code: string) => `${inviteUrl(code)}?cohost`;

export function cohostInviteMessage(hostName: string, ev: PublicEvent): string {
  return `Hi! ${hostName} added you as a co-host for ${ev.title} on ${eventWhen(ev)}. Log in here to help manage the guest list and menu: ${cohostInviteUrl(ev.code)}`;
}

/** mailto: link with the subject and message filled in. */
export const mailtoUrl = (email: string, subject: string, body: string) =>
  `mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;

export function mapsUrl(location: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(location)}`;
}

function icsDate(d: Date): string {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

function icsText(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/[,;]/g, m => `\\${m}`);
}

export function downloadIcs(ev: PublicEvent) {
  const start = ev.startsAt.toDate();
  const end = ev.endsAt ? ev.endsAt.toDate() : new Date(start.getTime() + 2 * 60 * 60 * 1000);
  const url = inviteUrl(ev.code);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Events//EN',
    'BEGIN:VEVENT',
    `UID:${ev.code}@${window.location.host}`,
    `DTSTAMP:${icsDate(new Date())}`,
    `DTSTART:${icsDate(start)}`,
    `DTEND:${icsDate(end)}`,
    `SUMMARY:${icsText(ev.title)}`,
    ev.location && `LOCATION:${icsText(ev.location)}`,
    `DESCRIPTION:${icsText([ev.description, url].filter(Boolean).join('\n\n'))}`,
    `URL:${url}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].filter(Boolean);
  const blob = new Blob([lines.join('\r\n')], { type: 'text/calendar' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${ev.title.replace(/[^\w\- ]+/g, '').trim() || 'event'}.ics`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** The server refused because an account owns this number: the user must log in. */
export const isAccountRequired = (e: unknown) => /belongs to an account/.test(errMsg(e));

export function errMsg(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return m.replace(/^(Error:\s*)+/, '') || 'Something went wrong';
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
