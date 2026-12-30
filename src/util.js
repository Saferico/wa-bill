// Small helpers: money, numbers, dates. Money is carried as integer
// micro-dollars so that rate x count never drifts through float rounding.

export function toMicros(rate) {
  return Math.round(Number(rate) * 1_000_000);
}

export function formatMoney(micros, currency = 'USD') {
  const symbol = currency === 'USD' ? '$' : `${currency} `;
  const sign = micros < 0 ? '-' : '';
  const cents = Math.round(Math.abs(micros) / 10_000);
  const whole = Math.floor(cents / 100);
  const rest = String(cents % 100).padStart(2, '0');
  return `${sign}${symbol}${group(whole)}.${rest}`;
}

// For unit costs where cents are too coarse: $0.0383 rather than $0.04.
export function formatMoneyPrecise(micros, decimals = 4, currency = 'USD') {
  const symbol = currency === 'USD' ? '$' : `${currency} `;
  const value = Math.abs(micros) / 1_000_000;
  return `${micros < 0 ? '-' : ''}${symbol}${value.toFixed(decimals)}`;
}

export function formatRate(micros) {
  return (micros / 1_000_000).toFixed(6);
}

export function group(n) {
  return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function percent(part, whole) {
  if (!whole) return '0.0%';
  return `${((part / whole) * 100).toFixed(1)}%`;
}

export function pad(value, width, align = 'left') {
  const s = String(value);
  if (s.length >= width) return s;
  const fill = ' '.repeat(width - s.length);
  return align === 'right' ? fill + s : s + fill;
}

// Accepts epoch seconds, epoch milliseconds, ISO strings and "YYYY-MM-DD HH:mm:ss".
export function parseTimestamp(value) {
  if (value == null || value === '') return null;
  if (value instanceof Date) return value;
  if (typeof value === 'number' || /^\d+$/.test(String(value).trim())) {
    const n = Number(value);
    if (!Number.isFinite(n)) return null;
    return new Date(n < 1e11 ? n * 1000 : n);
  }
  let s = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return new Date(`${s}T00:00:00Z`);
  s = s.replace(' ', 'T');
  if (!/(Z|[+-]\d{2}:?\d{2})$/.test(s)) s = `${s}Z`;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

// Formatting a date is expensive next to the rest of the loop, and a month of
// webhooks calls this once per message: keep one formatter per timezone.
const MONTH_FORMATTERS = new Map();
function monthFormatter(timeZone) {
  let formatter = MONTH_FORMATTERS.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit' });
    MONTH_FORMATTERS.set(timeZone, formatter);
  }
  return formatter;
}

export function monthKey(date, timeZone = 'UTC') {
  const parts = monthFormatter(timeZone).formatToParts(date);
  const y = parts.find((p) => p.type === 'year').value;
  const m = parts.find((p) => p.type === 'month').value;
  return `${y}-${m}`;
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];

// "2026-10" -> "October 2026"
export function monthLabel(key) {
  const [year, month] = String(key).split('-');
  const index = Number(month) - 1;
  return MONTH_NAMES[index] ? `${MONTH_NAMES[index]} ${year}` : String(key);
}

export function isoDate(date) {
  return date ? new Date(date).toISOString().slice(0, 10) : null;
}

export function normalizePhone(value) {
  if (value == null) return null;
  let digits = String(value).replace(/[^\d]/g, '');
  if (!digits) return null;
  if (digits.startsWith('00')) digits = digits.slice(2);
  return digits;
}

export function prettyPhone(digits) {
  return digits ? `+${digits}` : '(unknown)';
}
