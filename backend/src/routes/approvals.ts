/** Approvals inbox (SRS §22, APR-10/12). Visibility is scoped: see canView(). */
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { ah, notFound, paging } from '../lib/http';
import { can } from '../lib/auth';
import { APPROVAL_TYPES, actOnApproval, canActOn, canView } from '../services/approvals';

const r = Router();

/**
 * Approval queue prioritising (client document §4: "sort by urgency"). A plain rule, not AI, so it can be checked:
 * how long the request has waited, whether it holds up a student or a teacher's work, and the amount involved.
 */
const BLOCKING: Record<string, string> = {
  ADMISSION: 'A student is waiting to be admitted', INTERNAL_MARKS: "Holds up the batch's internal marks", ATTENDANCE_EDIT: 'Attendance record is waiting for correction',
  CERTIFICATE: 'A student is waiting for a certificate', PAYMENT_CANCELLATION: 'A receipt is on hold', REFUND: 'A refund is waiting', EXAM_REATTEMPT: 'A student is waiting to sit an exam',
};
export function urgency(i: { type: string; createdAt: Date; amount?: unknown; status: string }, now = Date.now()) {
  if (i.status !== 'PENDING') return { level: 'NONE' as const, score: 0, reasons: [] as string[] };
  const hours = (now - i.createdAt.getTime()) / 3600_000;
  const amount = Number(i.amount ?? 0) || 0;
  const reasons: string[] = [];
  let score = hours;
  if (hours >= 24) reasons.push(`Waiting ${Math.floor(hours / 24)} day${hours >= 48 ? 's' : ''}`);
  if (BLOCKING[i.type]) { score += 24; reasons.push(BLOCKING[i.type]); }
  if (amount >= 10_000) { score += 24; reasons.push(`Amount ₹${Math.round(amount).toLocaleString('en-IN')}`); }
  const level = score >= 72 ? 'HIGH' as const : score >= 24 ? 'MEDIUM' as const : 'LOW' as const;
  return { level, score: Math.round(score), reasons };
}

/** The previous request for the same record (e.g. a sheet returned and sent again), with the decision and comment. */
async function previousRequests(items: { id: string; type: string; entityId: string; createdAt: Date }[]) {
  if (!items.length) return new Map<string, any>();
  const earlier = await prisma.approvalRequest.findMany({ where: { entityId: { in: [...new Set(items.map((i) => i.entityId))] } }, orderBy: { createdAt: 'desc' }, include: { actions: { orderBy: { createdAt: 'desc' }, take: 1 } } });
  const out = new Map<string, any>();
  for (const i of items) {
    const p = earlier.find((e) => e.type === i.type && e.entityId === i.entityId && e.id !== i.id && e.createdAt < i.createdAt);
    if (p) out.set(i.id, { id: p.id, status: p.status, decidedAt: p.actions[0]?.createdAt ?? null, comment: p.actions[0]?.comment ?? null });
  }
  return out;
}

const query = z.object({
  box: z.enum(['mine', 'requested', 'all']).default('mine'), // mine = awaiting me, requested = raised by me, all = everything I may see
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'RETURNED']).optional(),
  type: z.string().max(40).optional(),
  sort: z.enum(['urgency', 'newest']).optional(),
});

r.get('/', ah(async (req, res) => {
  const { skip, take, page, pageSize } = paging(req.query);
  const q = query.parse({ box: req.query.box, status: req.query.status, type: req.query.type, sort: req.query.sort });
  const u = req.user!;
  const status = q.status ?? (q.box === 'mine' ? 'PENDING' : undefined);
  const where: any = { ...(status && { status }), ...(q.type && { type: q.type }), ...(q.box === 'requested' && { requestedById: u.id }) };
  const scan = q.box === 'requested' ? { take, skip } : { take: 1000, skip: 0 };
  let items = await prisma.approvalRequest.findMany({ where, orderBy: { createdAt: 'desc' }, ...scan, include: { actions: { orderBy: { createdAt: 'asc' } } } });
  if (q.box === 'mine') items = items.filter((i) => canActOn(u, i));
  if (q.box === 'all') items = items.filter((i) => canView(u, i, i.actions.map((a) => a.userId)));
  const total = q.box === 'requested' ? await prisma.approvalRequest.count({ where }) : items.length;
  // Awaiting me: most urgent first unless the newest are asked for.
  if (q.box !== 'requested' && (q.sort ?? (q.box === 'mine' ? 'urgency' : 'newest')) === 'urgency') items = [...items].sort((a, b) => urgency(b).score - urgency(a).score);
  if (q.box !== 'requested') items = items.slice(skip, skip + take);
  const users = await prisma.user.findMany({ where: { id: { in: [...new Set(items.flatMap((i) => [i.requestedById, ...i.actions.map((a) => a.userId)]))] } }, select: { id: true, name: true } });
  const names = Object.fromEntries(users.map((x) => [x.id, x.name]));
  const prev = await previousRequests(items);
  res.json({
    items: items.map((i) => ({ ...i, typeLabel: APPROVAL_TYPES[i.type] ?? i.type, requestedBy: names[i.requestedById], canAct: canActOn(u, i), urgency: urgency(i), previous: prev.get(i.id) ?? null, actions: i.actions.map((a) => ({ ...a, userName: names[a.userId] })) })),
    total, page, pageSize,
  });
}));

r.get('/:id', ah(async (req, res) => {
  const i = await prisma.approvalRequest.findUnique({ where: { id: req.params.id }, include: { actions: { orderBy: { createdAt: 'asc' } } } });
  // Out-of-scope requests look exactly like missing ones.
  if (!i || !canView(req.user!, i, i.actions.map((a) => a.userId))) throw notFound();
  const users = await prisma.user.findMany({ where: { id: { in: [i.requestedById, ...i.actions.map((a) => a.userId)] } }, select: { id: true, name: true } });
  const names = Object.fromEntries(users.map((u) => [u.id, u.name]));
  const prev = (await previousRequests([i])).get(i.id) ?? null;
  res.json({ ...i, typeLabel: APPROVAL_TYPES[i.type] ?? i.type, requestedBy: names[i.requestedById], canAct: canActOn(req.user!, i), urgency: urgency(i), previous: prev, actions: i.actions.map((a) => ({ ...a, userName: names[a.userId] })) });
}));

r.post('/:id/act', can('approvals:act'), ah(async (req, res) => {
  const { action, comment } = z.object({ action: z.enum(['APPROVE', 'REJECT', 'RETURN']), comment: z.string().max(1000).optional() }).parse(req.body);
  res.json(await actOnApproval(req.params.id, req, action, comment));
}));

export default r;
