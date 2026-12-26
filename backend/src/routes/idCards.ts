/**
 * ID cards (mounted /id-cards). Student cards: students:manage. Staff cards: hr:manage.
 *   GET  /id-cards/students            students with photo / card status (filters: courseId, batchId, status, q, issued)
 *   GET  /id-cards/students/cards.pdf  print cards (ids=… or batchId/courseId, notIssued=1, layout=sheet|single)
 *   GET  /id-cards/staff               staff with card status
 *   GET  /id-cards/staff/cards.pdf     print staff cards
 *   POST /id-cards/:id/reissue         revoke a card and issue a new one (lost card, changed details)
 * Cards are issued automatically the first time they are printed. Every print and reissue is audit-logged.
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import type { Prisma } from '#prisma';
import { prisma } from '../lib/prisma';
import { ah, badRequest, forbidden, notFound, paging } from '../lib/http';
import { can, userCan } from '../lib/auth';
import { audit } from '../lib/audit';
import { atomic } from '../lib/db';
import { activeCards, cardsPdf, ensureCard, MAX_PER_PDF, photoAvailability, staffCards, studentCards } from '../services/idCards';

const r = Router();
const STUDENT_STATUSES = ['ADMITTED', 'ACTIVE', 'ON_HOLD'] as const;
const actor = (req: Request) => ({ id: req.user!.id, name: req.user!.name });
const idList = (v: unknown) => String(v ?? '').split(',').map((x) => x.trim()).filter(Boolean);
const layoutOf = (v: unknown) => (v === 'single' ? 'single' : 'sheet') as 'single' | 'sheet';

function studentWhere(q: Request['query']): Prisma.StudentWhereInput {
  const status = q.status ? String(q.status) : '';
  return {
    status: status ? (status as any) : { in: [...STUDENT_STATUSES] },
    ...(q.courseId && { courseId: String(q.courseId) }),
    ...(q.batchId && { batchId: String(q.batchId) }),
    ...(q.q && { OR: [{ fullName: { contains: String(q.q) } }, { studentCode: { contains: String(q.q) } }] }),
  };
}

async function filterIssued<T extends { id: string }>(kind: 'STUDENT' | 'STAFF', rows: T[], issued: unknown) {
  const cards = await activeCards(kind, rows.map((x) => x.id));
  const keep = issued === 'yes' ? rows.filter((x) => cards.has(x.id)) : issued === 'no' ? rows.filter((x) => !cards.has(x.id)) : rows;
  return { rows: keep, cards };
}

// ── Students ──
r.get('/students', can('students:manage'), ah(async (req, res) => {
  const { skip, take, page, pageSize } = paging(req.query);
  const all = await prisma.student.findMany({ where: studentWhere(req.query), select: { id: true, fullName: true, studentCode: true, status: true, course: { select: { name: true } }, batch: { select: { code: true } } }, orderBy: { fullName: 'asc' }, take: 5000 });
  const { rows, cards } = await filterIssued('STUDENT', all, req.query.issued);
  const pageRows = rows.slice(skip, skip + take);
  const photos = await photoAvailability(pageRows.map((x) => x.id));
  const issuedCount = all.filter((x) => cards.has(x.id)).length;
  res.json({
    items: pageRows.map((x) => {
      const c = cards.get(x.id);
      return { ...x, hasPhoto: photos.has(x.id), card: c ? { id: c.id, cardNumber: c.cardNumber, issuedAt: c.issuedAt, validUntil: c.validUntil } : null };
    }),
    total: rows.length, page, pageSize, summary: { students: all.length, issued: issuedCount, notIssued: all.length - issuedCount },
  });
}));

r.get('/students/cards.pdf', can('students:manage'), ah(async (req, res) => {
  let ids = idList(req.query.ids);
  if (!ids.length) {
    if (!req.query.batchId && !req.query.courseId && !req.query.q) throw badRequest('Choose students, a batch or a course first.');
    const all = await prisma.student.findMany({ where: studentWhere(req.query), select: { id: true }, take: 5000 });
    ids = (await filterIssued('STUDENT', all, req.query.notIssued === '1' ? 'no' : undefined)).rows.map((x) => x.id);
  }
  if (!ids.length) throw badRequest('No students match.');
  if (ids.length > MAX_PER_PDF) throw badRequest(`At most ${MAX_PER_PDF} cards at a time. Narrow the filter (for example by batch).`);
  const { cards, issued } = await studentCards(ids, actor(req));
  if (!cards.length) throw notFound('Student not found');
  await audit(prisma, req, 'GENERATE', 'id_card', null, null, { kind: 'STUDENT', cards: cards.length, newlyIssued: issued });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="student-id-cards.pdf"`);
  await cardsPdf(cards, layoutOf(req.query.layout), res);
}));

// ── Staff ──
async function staffUsers(q: Request['query']) {
  return prisma.user.findMany({
    where: {
      isActive: true,
      roles: { some: { role: { key: { notIn: ['student', 'parent'] } } } },
      ...(q.departmentId && { departmentId: String(q.departmentId) }),
      ...(q.q && { OR: [{ name: { contains: String(q.q) } }, { username: { contains: String(q.q) } }] }),
    },
    select: { id: true, name: true, username: true, designation: true, department: { select: { name: true } }, staffRecord: { select: { employeeCode: true } } },
    orderBy: { name: 'asc' },
    take: 2000,
  });
}

r.get('/staff', can('hr:manage'), ah(async (req, res) => {
  const { skip, take, page, pageSize } = paging(req.query);
  const all = await staffUsers(req.query);
  const { rows, cards } = await filterIssued('STAFF', all, req.query.issued);
  const issuedCount = all.filter((x) => cards.has(x.id)).length;
  res.json({
    items: rows.slice(skip, skip + take).map((x) => {
      const c = cards.get(x.id);
      return { ...x, card: c ? { id: c.id, cardNumber: c.cardNumber, issuedAt: c.issuedAt, validUntil: c.validUntil } : null };
    }),
    total: rows.length, page, pageSize, summary: { staff: all.length, issued: issuedCount, notIssued: all.length - issuedCount },
  });
}));

r.get('/staff/cards.pdf', can('hr:manage'), ah(async (req, res) => {
  let ids = idList(req.query.ids);
  if (!ids.length) ids = (await filterIssued('STAFF', await staffUsers(req.query), req.query.notIssued === '1' ? 'no' : undefined)).rows.map((x) => x.id);
  if (!ids.length) throw badRequest('No staff members match.');
  if (ids.length > MAX_PER_PDF) throw badRequest(`At most ${MAX_PER_PDF} cards at a time.`);
  const { cards, issued } = await staffCards(ids, actor(req));
  if (!cards.length) throw notFound('Staff member not found');
  await audit(prisma, req, 'GENERATE', 'id_card', null, null, { kind: 'STAFF', cards: cards.length, newlyIssued: issued });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="staff-id-cards.pdf"`);
  await cardsPdf(cards, layoutOf(req.query.layout), res);
}));

// ── Reissue ──
r.post('/:id/reissue', can('students:manage', 'hr:manage'), ah(async (req, res) => {
  const { reason } = z.object({ reason: z.string().trim().min(3).max(300) }).parse(req.body);
  const card = await prisma.idCard.findUnique({ where: { id: req.params.id } });
  if (!card) throw notFound('Card not found');
  if (!userCan(req, card.kind === 'STUDENT' ? 'students:manage' : 'hr:manage')) throw forbidden();
  if (card.revokedAt) throw badRequest('This card was already replaced.');
  await atomic(async (tx) => {
    await tx.idCard.update({ where: { id: card.id }, data: { revokedAt: new Date(), revokedReason: reason } });
    await audit(tx, req, 'REVOKE', 'id_card', card.id, null, { cardNumber: card.cardNumber, reason });
  });
  const { card: fresh } = await ensureCard(card.kind as 'STUDENT' | 'STAFF', card.subjectId, card.validUntil, actor(req));
  await audit(prisma, req, 'ISSUE', 'id_card', fresh.id, null, { cardNumber: fresh.cardNumber, replaces: card.cardNumber });
  res.json({ id: fresh.id, cardNumber: fresh.cardNumber, replaces: card.cardNumber });
}));

export default r;
