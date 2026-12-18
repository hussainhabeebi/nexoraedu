/**
 * Faculty module 2 AI feature: "Flag unusual check-in times or locations for Admin review" (client document §2).
 * Plain rules on the check-in data; a flag is a question for Admin, who records OK or follow-up (nothing automatic).
 *   OUTSIDE_HOURS   checked in before the earliest or after the latest expected time
 *   UNUSUAL_TIME    far from this person's own usual check-in time (median of their recent check-ins)
 *   FAR_FROM_POINT  the device location (only when Settings asks for it) is outside the check-in point's radius
 *   MANUAL_REPEAT   manual check-ins at offline classes (no QR) several times in 14 days
 */
import { toCalendarDate, isoDate } from '../lib/caldate';

export type CheckInFlag = { code: 'OUTSIDE_HOURS' | 'UNUSUAL_TIME' | 'FAR_FROM_POINT' | 'MANUAL_REPEAT'; message: string };
export type CheckinSettings = { captureLocation: boolean; earliestTime: string; latestTime: string; unusualMinutes: number; defaultRadiusM: number; manualRepeatCount: number };
type Point = { id: string; name: string; latitude: number | null; longitude: number | null; radiusM: number | null; isActive: boolean };
type Row = { id: string; userId: string; date: string; method: string; mode: string; pointId: string | null; checkInAt: Date; latitude: number | null; longitude: number | null; accuracyM: number | null };

export function minutesOfDay(at: Date, tz: string) {
  const [h, m] = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(at).split(':').map(Number);
  return (h % 24) * 60 + m;
}
const hm = (s: string) => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
const clock = (min: number) => { const h = Math.floor(min / 60), m = min % 60, ap = h >= 12 ? 'PM' : 'AM'; return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${ap}`; };

/** Distance in metres between two points on the earth. */
export function distanceM(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
const far = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`);

function median(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
}

/** Flags for one check-in, given the same person's earlier check-ins (newest first) and the points. */
export function flagsFor(c: Row, earlier: Row[], points: Point[], s: CheckinSettings, tz: string): CheckInFlag[] {
  const out: CheckInFlag[] = [];
  const min = minutesOfDay(c.checkInAt, tz);
  if (min < hm(s.earliestTime) || min > hm(s.latestTime)) out.push({ code: 'OUTSIDE_HOURS', message: `Checked in at ${clock(min)}, outside ${clock(hm(s.earliestTime))}–${clock(hm(s.latestTime))}` });
  const recent = earlier.slice(0, 20).map((e) => minutesOfDay(e.checkInAt, tz));
  if (recent.length >= 5) {
    const usual = Math.round(median(recent));
    if (Math.abs(min - usual) > s.unusualMinutes) out.push({ code: 'UNUSUAL_TIME', message: `Checked in at ${clock(min)}; usually around ${clock(usual)}` });
  }
  if (c.latitude != null && c.longitude != null) {
    const here = { lat: c.latitude, lng: c.longitude };
    const located = points.filter((p) => p.latitude != null && p.longitude != null);
    const point = c.pointId ? located.find((p) => p.id === c.pointId) : null;
    if (point) {
      const dist = distanceM(here, { lat: point.latitude!, lng: point.longitude! });
      const radius = (point.radiusM ?? s.defaultRadiusM) + Math.min(c.accuracyM ?? 0, 500);
      if (dist > radius) out.push({ code: 'FAR_FROM_POINT', message: `QR scanned ${far(dist)} from ${point.name}` });
    } else if (!c.pointId && c.mode === 'OFFLINE' && located.some((p) => p.isActive)) {
      const nearest = located.filter((p) => p.isActive).map((p) => ({ p, dist: distanceM(here, { lat: p.latitude!, lng: p.longitude! }) })).sort((a, b) => a.dist - b.dist)[0];
      const radius = (nearest.p.radiusM ?? s.defaultRadiusM) + Math.min(c.accuracyM ?? 0, 500);
      if (nearest.dist > radius) out.push({ code: 'FAR_FROM_POINT', message: `Manual check-in for an offline class ${far(nearest.dist)} from the nearest point (${nearest.p.name})` });
    }
  }
  if (c.method === 'MANUAL' && c.mode === 'OFFLINE') {
    const since = isoDate(toCalendarDate(new Date(c.checkInAt.getTime() - 13 * 864e5), tz));
    const count = 1 + earlier.filter((e) => e.date >= since && e.method === 'MANUAL' && e.mode === 'OFFLINE').length;
    if (count >= s.manualRepeatCount) out.push({ code: 'MANUAL_REPEAT', message: `Manual check-in at an offline class ${count} times in 14 days (no QR)` });
  }
  return out;
}
