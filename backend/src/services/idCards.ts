/**
 * ID cards for students and staff, generated from the records already in the ERP (no manual design step).
 *  - A card is issued the first time it is generated; later downloads reprint the same card (same number, same QR).
 *  - Reissuing revokes the old card: its QR code then shows "not valid" on the public verification page.
 *  - The QR code holds only a random token; the verification page shows the name, ID and status, nothing else.
 * Card size: CR80 (85.6 × 54 mm). Sheets: A4 with 10 cards (2 × 5) for cutting.
 */
import qrcode from 'qrcode-generator';
import PDFDocument from '../lib/pdf';
import { prisma } from '../lib/prisma';
import { atomic } from '../lib/db';
import { getSettings } from '../lib/settings';
import { getFile } from '../lib/files';
import { nextNumber } from '../lib/sequence';
import { randomToken } from '../lib/util';
import { config } from '../config';

export type CardKind = 'STUDENT' | 'STAFF';
export const CARD_W = 243; // 85.6 mm in points
export const CARD_H = 153; // 54 mm
const MAX_PER_PDF = 300;
export { MAX_PER_PDF };

export interface CardData {
  kind: CardKind;
  cardNumber: string;
  token: string;
  name: string;
  code: string;
  lines: string[];
  validUntil: string | null;
  photo?: Buffer | null;
}

type Actor = { id: string; name: string } | null;

const ymd = (d: Date) => d.toISOString().slice(0, 10);
const addMonths = (d: Date, m: number) => {
  const x = new Date(d);
  x.setUTCMonth(x.getUTCMonth() + m);
  return x;
};
export const verifyUrl = (token: string) => `${config.publicAppUrl.replace(/\/$/, '')}/verify/id/${token}`;

/** The active (not revoked) card of each subject, by subject id. */
export async function activeCards(kind: CardKind, subjectIds: string[]) {
  const out = new Map<string, Awaited<ReturnType<typeof prisma.idCard.findFirst>> & {}>();
  for (let i = 0; i < subjectIds.length; i += 80) {
    const rows = await prisma.idCard.findMany({ where: { kind, subjectId: { in: subjectIds.slice(i, i + 80) }, revokedAt: null }, orderBy: { issuedAt: 'desc' } });
    for (const r of rows) if (!out.has(r.subjectId)) out.set(r.subjectId, r);
  }
  return out;
}

/** Issues a card (or returns the active one). validUntil comes from the batch end / contract end, else 12 months. */
export async function ensureCard(kind: CardKind, subjectId: string, validUntil: string | null, actor: Actor) {
  const existing = await prisma.idCard.findFirst({ where: { kind, subjectId, revokedAt: null }, orderBy: { issuedAt: 'desc' } });
  if (existing) return { card: existing, issued: false };
  const card = await atomic(async (tx) => {
    const cardNumber = await nextNumber('idcard:{year}', kind === 'STUDENT' ? 'IDS-{YYYY}-#####' : 'IDE-{YYYY}-#####', tx);
    return tx.idCard.create({ data: { kind, subjectId, cardNumber, token: randomToken(18), validUntil, issuedById: actor?.id ?? null, issuedByName: actor?.name ?? null } });
  });
  return { card, issued: true };
}

/** The latest passport photo the student uploaded (JPEG or PNG, not rejected), if any. */
async function studentPhoto(studentId: string): Promise<Buffer | null> {
  const doc = await prisma.document.findFirst({ where: { studentId, type: 'photo', status: { not: 'REJECTED' }, mimeType: { in: ['image/jpeg', 'image/png'] } }, orderBy: { createdAt: 'desc' } });
  if (!doc) return null;
  try {
    const obj: any = await getFile(doc.storagePath);
    if (!obj) return null;
    const buf = Buffer.from(await obj.arrayBuffer());
    return buf.length > 0 && buf.length < 8_000_000 ? buf : null;
  } catch {
    return null;
  }
}

export async function photoAvailability(studentIds: string[]) {
  const has = new Set<string>();
  for (let i = 0; i < studentIds.length; i += 80) {
    const rows = await prisma.document.findMany({ where: { studentId: { in: studentIds.slice(i, i + 80) }, type: 'photo', status: { not: 'REJECTED' }, mimeType: { in: ['image/jpeg', 'image/png'] } }, select: { studentId: true } });
    for (const r of rows) if (r.studentId) has.add(r.studentId);
  }
  return has;
}

/** Issues (where needed) and loads the card data for students. */
export async function studentCards(studentIds: string[], actor: Actor): Promise<{ cards: CardData[]; issued: number }> {
  const students = await prisma.student.findMany({ where: { id: { in: studentIds } }, include: { course: { select: { name: true } }, batch: { select: { code: true, endDate: true } } }, orderBy: { fullName: 'asc' } });
  const cards: CardData[] = [];
  let issued = 0;
  for (const s of students) {
    const until = s.batch?.endDate ? ymd(s.batch.endDate) : ymd(addMonths(new Date(), 12));
    const r = await ensureCard('STUDENT', s.id, until, actor);
    if (r.issued) issued++;
    cards.push({
      kind: 'STUDENT', cardNumber: r.card.cardNumber, token: r.card.token, name: s.fullName, code: s.studentCode,
      lines: [s.course.name, s.batch ? `Batch ${s.batch.code}` : ''].filter(Boolean), validUntil: r.card.validUntil, photo: await studentPhoto(s.id),
    });
  }
  return { cards, issued };
}

/** Issues (where needed) and loads the card data for staff members (users with a staff record). */
export async function staffCards(userIds: string[], actor: Actor): Promise<{ cards: CardData[]; issued: number }> {
  const users = await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, username: true, designation: true, department: { select: { name: true } }, staffRecord: { select: { employeeCode: true, contractEnd: true } } }, orderBy: { name: 'asc' } });
  const cards: CardData[] = [];
  let issued = 0;
  for (const u of users) {
    const until = u.staffRecord?.contractEnd || ymd(addMonths(new Date(), 12));
    const r = await ensureCard('STAFF', u.id, until, actor);
    if (r.issued) issued++;
    cards.push({
      kind: 'STAFF', cardNumber: r.card.cardNumber, token: r.card.token, name: u.name, code: u.staffRecord?.employeeCode || u.username,
      lines: [u.designation ?? '', u.department?.name ?? ''].filter(Boolean), validUntil: r.card.validUntil,
    });
  }
  return { cards, issued };
}

function drawQr(doc: PDFKit.PDFDocument, text: string, x: number, y: number, size: number) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const cell = size / n;
  doc.save().fillColor('#000');
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) doc.rect(x + c * cell, y + r * cell, cell + 0.05, cell + 0.05);
  doc.fill().restore();
}

const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('');

function drawCard(doc: PDFKit.PDFDocument, c: CardData, x: number, y: number, academy: { name: string; phone: string }) {
  const brand = c.kind === 'STUDENT' ? '#4338ca' : '#0f766e';
  doc.save();
  doc.roundedRect(x, y, CARD_W, CARD_H, 8).lineWidth(0.6).strokeColor('#cbd5e1').stroke();
  doc.save().roundedRect(x, y, CARD_W, CARD_H, 8).clip();
  doc.rect(x, y, CARD_W, 30).fill(brand);
  doc.restore();
  doc.fillColor('#fff').font('Helvetica-Bold').fontSize(10).text(academy.name, x + 10, y + 7, { width: 150, lineBreak: false, ellipsis: true });
  doc.font('Helvetica').fontSize(6).text(c.kind === 'STUDENT' ? 'STUDENT ID CARD' : 'STAFF ID CARD', x + 10, y + 19, { width: 150, lineBreak: false });
  doc.fontSize(6).text(c.cardNumber, x + CARD_W - 90, y + 19, { width: 80, align: 'right', lineBreak: false });
  // Photo (or initials)
  const px = x + 10, py = y + 38, pw = 52, ph = 64;
  if (c.photo) {
    try {
      doc.save().rect(px, py, pw, ph).clip();
      doc.image(c.photo, px, py, { cover: [pw, ph], align: 'center', valign: 'center' });
      doc.restore();
    } catch {
      c.photo = null;
    }
  }
  if (!c.photo) {
    doc.rect(px, py, pw, ph).fill('#e2e8f0');
    doc.fillColor('#64748b').font('Helvetica-Bold').fontSize(16).text(initials(c.name), px, py + ph / 2 - 8, { width: pw, align: 'center', lineBreak: false });
  }
  doc.rect(px, py, pw, ph).lineWidth(0.5).strokeColor('#94a3b8').stroke();
  // Details
  const tx = x + 70, tw = 108;
  doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(9).text(c.name, tx, y + 38, { width: tw, height: 22, ellipsis: true });
  let ty = doc.y + 1;
  doc.fillColor(brand).font('Helvetica-Bold').fontSize(7.5).text(c.code, tx, ty, { width: tw, lineBreak: false });
  ty += 11;
  doc.fillColor('#334155').font('Helvetica').fontSize(6.5);
  for (const l of c.lines.slice(0, 2)) {
    doc.text(l, tx, ty, { width: tw, height: 16, ellipsis: true });
    ty = Math.min(doc.y, ty + 16) + 1;
  }
  if (c.validUntil) {
    const [yy, mm, dd] = c.validUntil.split('-');
    doc.fillColor('#475569').fontSize(6).text(`Valid until ${dd}-${mm}-${yy}`, tx, Math.max(ty + 2, y + 96), { width: tw, lineBreak: false });
  }
  // QR
  const qs = 52;
  drawQr(doc, verifyUrl(c.token), x + CARD_W - qs - 8, y + 38, qs);
  doc.fillColor('#64748b').fontSize(5).text('Scan to verify', x + CARD_W - qs - 8, y + 38 + qs + 2, { width: qs, align: 'center', lineBreak: false });
  // Footer
  doc.moveTo(x + 8, y + CARD_H - 20).lineTo(x + CARD_W - 8, y + CARD_H - 20).lineWidth(0.4).strokeColor('#e2e8f0').stroke();
  doc.fillColor('#64748b').fontSize(5.5).text(`If found, please return to ${academy.name} · ${academy.phone}`, x + 8, y + CARD_H - 15, { width: CARD_W - 16, align: 'center', lineBreak: false, ellipsis: true });
  doc.restore();
}

/** Single cards (one card per page, card-sized) or A4 sheets of 10. */
export async function cardsPdf(cards: CardData[], layout: 'sheet' | 'single', out: NodeJS.WritableStream) {
  const s = await getSettings();
  const academy = { name: s.academy.name, phone: s.academy.phone };
  const doc = new PDFDocument(layout === 'single' ? { size: [CARD_W, CARD_H], margin: 0, autoFirstPage: false } : { size: 'A4', margin: 0, autoFirstPage: false });
  doc.pipe(out);
  if (layout === 'single') {
    for (const c of cards) {
      doc.addPage();
      drawCard(doc, c, 0, 0, academy);
    }
  } else {
    const gapX = 18, gapY = 10;
    const x0 = (595.28 - (2 * CARD_W + gapX)) / 2, y0 = (841.89 - (5 * CARD_H + 4 * gapY)) / 2;
    cards.forEach((c, i) => {
      const k = i % 10;
      if (k === 0) doc.addPage();
      drawCard(doc, c, x0 + (k % 2) * (CARD_W + gapX), y0 + Math.floor(k / 2) * (CARD_H + gapY), academy);
    });
    if (!cards.length) doc.addPage();
  }
  doc.end();
}

/** Public verification: minimal details, and whether the card is valid today. */
export async function verifyCard(token: string) {
  const card = await prisma.idCard.findUnique({ where: { token } });
  if (!card) return { valid: false as const, reason: 'NOT_FOUND' };
  const today = ymd(new Date());
  let name = '', code = '', role = '', active = false;
  if (card.kind === 'STUDENT') {
    const s = await prisma.student.findUnique({ where: { id: card.subjectId }, select: { fullName: true, studentCode: true, status: true, course: { select: { name: true } } } });
    if (s) ({ name, code, role } = { name: s.fullName, code: s.studentCode, role: `Student · ${s.course.name}` }), (active = ['ADMITTED', 'ACTIVE', 'ON_HOLD'].includes(s.status));
  } else {
    const u = await prisma.user.findUnique({ where: { id: card.subjectId }, select: { name: true, username: true, isActive: true, designation: true, staffRecord: { select: { employeeCode: true, exitDate: true } } } });
    if (u) ({ name, code, role } = { name: u.name, code: u.staffRecord?.employeeCode || u.username, role: `Staff${u.designation ? ` · ${u.designation}` : ''}` }), (active = u.isActive && !(u.staffRecord?.exitDate && u.staffRecord.exitDate <= today));
  }
  const reason = card.revokedAt ? 'REPLACED_OR_REVOKED' : !active ? 'NOT_ACTIVE' : card.validUntil && card.validUntil < today ? 'EXPIRED' : null;
  return { valid: !reason, reason, cardNumber: card.cardNumber, kind: card.kind, name, code, role, validUntil: card.validUntil };
}
