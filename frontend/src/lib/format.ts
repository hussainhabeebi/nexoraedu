import { format, formatDistanceToNowStrict } from 'date-fns';

export const inr = (n: number | string | null | undefined, opts: { decimals?: boolean } = {}) =>
  n == null ? '—' : new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: opts.decimals === false ? 0 : 2, minimumFractionDigits: opts.decimals === false ? 0 : 0 }).format(Number(n));
export const num = (n: number | null | undefined) => (n == null ? '—' : new Intl.NumberFormat('en-IN').format(n));
export const d = (v?: string | Date | null) => (v ? format(new Date(v), 'dd-MM-yyyy') : '—');
export const dt = (v?: string | Date | null) => (v ? format(new Date(v), 'dd-MM-yyyy, h:mm a') : '—');
export const t = (v?: string | Date | null) => (v ? format(new Date(v), 'h:mm a') : '—');
export const ago = (v?: string | Date | null) => (v ? formatDistanceToNowStrict(new Date(v), { addSuffix: true }) : '—');
export const label = (s?: string | null) => (s ? s.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase()) : '—');
export const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('');
export const toLocalInput = (v: Date) => new Date(v.getTime() - v.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
/** Report cells: ISO dates (YYYY-MM-DD…) shown as DD-MM-YYYY, numbers in Indian grouping, the rest as text. */
export const cell = (v: unknown) => {
  if (v == null) return '';
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}(T|$)/.test(v)) return `${v.slice(8, 10)}-${v.slice(5, 7)}-${v.slice(0, 4)}`;
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
};
