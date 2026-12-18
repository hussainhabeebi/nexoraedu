/** Administration (SRS §9): users, roles, departments, masters, settings, workflows, templates, logs. */
import { Router, type Request } from 'express';
import { z } from 'zod';
import type { Prisma } from '#prisma';
import { prisma } from '../lib/prisma';
import { ah, badRequest, conflict, forbidden, paging } from '../lib/http';
import { bumpAuthVersion, can, isSuperAdmin, revokeUserSessions, clearAuthCache } from '../lib/auth';
import { audit, securityEvent } from '../lib/audit';
import { PERMISSIONS, isKnownPermission, isPrivilegedRole } from '../lib/permissions';
import { DEFAULT_SETTINGS, getSettings, invalidateSettings } from '../lib/settings';
import { MIN_LENGTH_FLOOR, UNUSABLE_PASSWORD } from '../lib/password';
import { issueActivationLink, issueResetLink } from '../lib/activation';
import { normalizeEmail } from '../lib/util';
import { isValidTimeZone } from '../lib/caldate';
import { config } from '../config';
import { emailProvider, notifyLater, sendEmail } from '../services/notify';
import { APPROVAL_TYPES, assertWorkflowLevels, createApproval, MANDATORY_APPROVAL_TYPES } from '../services/approvals';
import { atomic, type Tx } from '../lib/db';
import { DELETE_SPECS, deleteIfUnused } from '../services/setupDelete';

const r = Router();

// ── Users ──
r.get('/users', can('users:read'), ah(async (req, res) => {
  const { skip, take, page, pageSize } = paging(req.query);
  const q = String(req.query.q || '');
  const role = req.query.role ? String(req.query.role) : undefined;
  const where: any = {
    roles: role ? { some: { role: { key: role } } } : { none: { role: { key: { in: ['student', 'parent'] } } } },
    ...(q && { OR: [{ name: { contains: q } }, { email: { contains: q } }, { username: { contains: q } }] }),
    ...(req.query.active && { isActive: req.query.active === 'true' }),
  };
  const [items, total] = await Promise.all([
    prisma.user.findMany({
      where, skip, take, orderBy: { name: 'asc' },
      select: { id: true, name: true, email: true, username: true, phone: true, isActive: true, designation: true, lastLoginAt: true, department: { select: { id: true, name: true } }, roles: { select: { role: { select: { key: true, name: true } } } }, createdAt: true },
    }),
    prisma.user.count({ where }),
  ]);
  res.json({ items: items.map((u) => ({ ...u, roles: u.roles.map((x) => x.role) })), total, page, pageSize });
}));

const userSchema = z.object({
  name: z.string().min(2),
  email: z.string().email(),
  username: z.string().min(3).regex(/^[a-z0-9._-]+$/i),
  phone: z.string().optional(),
  designation: z.string().optional(),
  departmentId: z.string().nullable().optional(),
  joiningDate: z.coerce.date().optional().nullable(),
  roles: z.array(z.string()).min(1),
  isActive: z.boolean().optional(),
  extraPermissions: z.array(z.string()).optional(),
});

const roleKeysOf = (u: { roles: { role: { key: string } }[] }) => u.roles.map((x) => x.role.key);

/** R2: accounts holding a privileged role (incl. Super Admin) can only be managed by a Super Administrator. */
function assertCanManage(req: Request, targetKeys: string[]) {
  if (targetKeys.some(isPrivilegedRole) && !isSuperAdmin(req.user)) throw forbidden('Only a Super Administrator can manage this account.');
}

/** R3: validate role keys and overrides; only a Super Administrator may touch privileged roles or overrides. */
async function resolveRoles(req: Request, keys: string[]) {
  const roles = await prisma.role.findMany({ where: { key: { in: keys } } });
  const unknown = keys.filter((k) => !roles.some((r) => r.key === k));
  if (unknown.length) throw badRequest(`Unknown role(s): ${unknown.join(', ')}`);
  if (keys.some(isPrivilegedRole) && !isSuperAdmin(req.user)) throw forbidden('Only a Super Administrator can grant administrative, management or finance roles.');
  return roles;
}
function assertOverrides(req: Request, extra?: string[]) {
  if (extra === undefined) return;
  if (!isSuperAdmin(req.user)) throw forbidden('Only a Super Administrator can set permission overrides.');
  const bad = extra.filter((p) => p === '*' || !isKnownPermission(p));
  if (bad.length) throw badRequest(`Invalid permission override(s): ${bad.join(', ')}`);
}

/** SRS 22.2: privileged grants are applied only after a second Super Administrator approves (APR-03). */
async function requestPrivilegedGrant(tx: Tx, req: Request, userId: string, name: string, add: string[]) {
  return createApproval(tx, { type: 'USER_PRIVILEGE', entityType: 'user', entityId: userId, title: `Grant ${add.join(', ')} to ${name}`, payload: { add }, requestedById: req.user!.id });
}

export type NewUser = z.infer<typeof userSchema>;
/**
 * Creates a staff account the safe way (shared with Recruitment → hire): privileged roles wait for approval, no
 * password is created, and the person gets a single-use activation link. `extra(tx, userId)` runs in the same batch.
 */
export async function createUserAccount(req: Request, d: NewUser, extra?: (tx: Tx, userId: string) => Promise<unknown>) {
  const roles = await resolveRoles(req, d.roles);
  assertOverrides(req, d.extraPermissions);
  const direct = roles.filter((x) => !isPrivilegedRole(x.key));
  const pending = roles.filter((x) => isPrivilegedRole(x.key)).map((x) => x.key);
  if (await prisma.user.findFirst({ where: { OR: [{ username: d.username.toLowerCase() }, { email: normalizeEmail(d.email)! }] }, select: { id: true } })) throw conflict('A user with this username or e-mail already exists.');
  const out = await atomic(async (tx) => {
    const u = await tx.user.create({
      data: {
        name: d.name, email: normalizeEmail(d.email)!, username: d.username.toLowerCase(), phone: d.phone, designation: d.designation,
        departmentId: d.departmentId || null, joiningDate: d.joiningDate || null, extraPermissions: d.extraPermissions ?? [],
        // Decision 8: no password is created or sent; the user sets one through a single-use activation link.
        passwordHash: UNUSABLE_PASSWORD, mustChangePassword: false,
        roles: { create: direct.map((x) => ({ roleId: x.id })) },
      },
    });
    // Separate write: atomic() batches do not support nested creates on User.faculty.
    if (d.roles.includes('faculty')) await tx.facultyProfile.create({ data: { userId: u.id } });
    const approval = pending.length ? await requestPrivilegedGrant(tx, req, u.id, u.name, pending) : null;
    const act = await issueActivationLink(tx, u.id);
    await audit(tx, req, 'CREATE', 'user', u.id, null, { ...d, appliedRoles: direct.map((x) => x.key), pendingRoles: pending, approvalId: approval?.id, activationHours: act.hours });
    if (extra) await extra(tx, u.id);
    return { u, approval, act };
  });
  notifyLater('user.welcome', { userId: out.u.id, name: out.u.name, email: out.u.email, phone: out.u.phone }, { name: out.u.name, username: out.u.username, link: out.act.link, hours: out.act.hours }, { channels: ['EMAIL', 'WHATSAPP'], sensitive: true });
  return { id: out.u.id, activationSent: true, activationHours: out.act.hours, pendingRoles: pending, approval: out.approval };
}
export const newUserSchema = () => userSchema;

r.post('/users', can('users:manage'), ah(async (req, res) => {
  res.status(201).json(await createUserAccount(req, userSchema.parse(req.body)));
}));

r.patch('/users/:id', can('users:manage'), ah(async (req, res) => {
  const d = userSchema.partial().parse(req.body);
  const before = await prisma.user.findUniqueOrThrow({ where: { id: req.params.id }, include: { roles: { include: { role: true } } } });
  const current = roleKeysOf(before);
  assertCanManage(req, current);
  const self = before.id === req.user!.id;
  if (self && (d.roles || d.extraPermissions || d.isActive === false)) throw forbidden('You cannot change your own roles, permissions or active status.');
  assertOverrides(req, d.extraPermissions);

  let applyRoles: { id: string; key: string }[] | null = null;
  let pendingAdd: string[] = [];
  if (d.roles) {
    const desired = await prisma.role.findMany({ where: { key: { in: d.roles } } });
    const unknown = d.roles.filter((k) => !desired.some((r) => r.key === k));
    if (unknown.length) throw badRequest(`Unknown role(s): ${unknown.join(', ')}`);
    const added = desired.filter((x) => !current.includes(x.key));
    const removed = current.filter((k) => !d.roles!.includes(k));
    if ([...added.map((x) => x.key), ...removed].some(isPrivilegedRole) && !isSuperAdmin(req.user)) throw forbidden('Only a Super Administrator can grant or remove administrative, management or finance roles.');
    pendingAdd = added.filter((x) => isPrivilegedRole(x.key)).map((x) => x.key);
    // Removals and non-privileged additions apply now; privileged additions wait for approval.
    applyRoles = desired.filter((x) => !pendingAdd.includes(x.key));
  }
  const identityChanged = (d.email && normalizeEmail(d.email) !== before.email) || (d.username && d.username.toLowerCase() !== before.username);
  const accessChanged = !!applyRoles || d.extraPermissions !== undefined || d.isActive === false || identityChanged;

  const approval = await atomic(async (tx) => {
    await tx.user.update({
      where: { id: before.id },
      data: {
        name: d.name, email: d.email ? normalizeEmail(d.email)! : undefined, username: d.username?.toLowerCase(), phone: d.phone, designation: d.designation,
        departmentId: d.departmentId === undefined ? undefined : d.departmentId, joiningDate: d.joiningDate === undefined ? undefined : d.joiningDate,
        isActive: d.isActive, extraPermissions: d.extraPermissions,
        ...(applyRoles && { roles: { deleteMany: {}, create: applyRoles.map((x) => ({ roleId: x.id })) } }),
        ...(accessChanged && { authVersion: { increment: 1 } }),
      },
    });
    if (d.isActive === false || identityChanged) await revokeUserSessions(tx, before.id, d.isActive === false ? 'DEACTIVATED' : 'IDENTITY_CHANGED');
    if (applyRoles?.some((x) => x.key === 'faculty')) await tx.facultyProfile.upsert({ where: { userId: before.id }, create: { userId: before.id }, update: {} });
    const approval = pendingAdd.length ? await requestPrivilegedGrant(tx, req, before.id, before.name, pendingAdd) : null;
    await audit(tx, req, 'UPDATE', 'user', before.id,
      { name: before.name, email: before.email, username: before.username, isActive: before.isActive, roles: current, extraPermissions: before.extraPermissions },
      { ...d, appliedRoles: applyRoles?.map((x) => x.key), pendingRoles: pendingAdd, approvalId: approval?.id });
    return approval;
  });
  if (identityChanged && d.email) {
    // Tell the OLD address so a hijacked change is noticed.
    notifyLater('security.email_changed', { userId: before.id, name: before.name, email: before.email, phone: before.phone }, { name: before.name, newEmail: normalizeEmail(d.email) }, { channels: ['EMAIL'] });
  }
  res.json({ ok: true, pendingRoles: pendingAdd, approval });
}));

r.post('/users/:id/reset-password', can('users:manage'), ah(async (req, res) => {
  const target = await prisma.user.findUniqueOrThrow({ where: { id: req.params.id }, include: { roles: { include: { role: true } } } });
  if (target.id === req.user!.id) throw badRequest('Use "Change password" for your own account.');
  assertCanManage(req, roleKeysOf(target));
  // Decision 8: never reveal or send a password; the user receives a single-use reset link (24 h for admin-initiated resets).
  const link = await atomic(async (tx) => {
    const l = await issueResetLink(tx, target.id, 24 * 60);
    await revokeUserSessions(tx, target.id, 'ADMIN_RESET');
    await bumpAuthVersion(tx, target.id);
    await audit(tx, req, 'RESET_PASSWORD_LINK', 'user', target.id);
    return l;
  });
  notifyLater('auth.password_reset', { userId: target.id, name: target.name, email: target.email, phone: target.phone }, { name: target.name, link: link.link }, { channels: ['EMAIL', 'WHATSAPP'], sensitive: true });
  res.json({ ok: true, delivery: 'reset-link' });
}));

/** Re-send the activation link for an account that has never been activated (old links stop working). */
r.post('/users/:id/resend-activation', can('users:manage'), ah(async (req, res) => {
  const target = await prisma.user.findUniqueOrThrow({ where: { id: req.params.id }, include: { roles: { include: { role: true } } } });
  assertCanManage(req, roleKeysOf(target));
  if (target.passwordHash.startsWith('$2')) throw badRequest('This account is already activated. Use "Reset password" instead.');
  if (!target.isActive) throw badRequest('This account is deactivated.');
  const act = await atomic(async (tx) => {
    const a = await issueActivationLink(tx, target.id);
    await audit(tx, req, 'RESEND_ACTIVATION', 'user', target.id, null, { hours: a.hours });
    return a;
  });
  notifyLater('user.welcome', { userId: target.id, name: target.name, email: target.email, phone: target.phone }, { name: target.name, username: target.username, link: act.link, hours: act.hours }, { channels: ['EMAIL', 'WHATSAPP'], sensitive: true });
  res.json({ ok: true, activationHours: act.hours });
}));

/** SEC-06: a Super Administrator can reset another user's MFA (lost device). Never their own. */
r.post('/users/:id/mfa/reset', can('users:manage'), ah(async (req, res) => {
  if (!isSuperAdmin(req.user)) throw forbidden('Only a Super Administrator can reset two-factor authentication.');
  if (req.params.id === req.user!.id) throw badRequest('You cannot reset your own two-factor authentication.');
  const target = await prisma.user.findUniqueOrThrow({ where: { id: req.params.id } });
  await atomic(async (tx) => {
    await tx.mfaFactor.deleteMany({ where: { userId: target.id } });
    await tx.mfaRecoveryCode.deleteMany({ where: { userId: target.id } });
    await revokeUserSessions(tx, target.id, 'MFA_RESET');
    await bumpAuthVersion(tx, target.id);
    await securityEvent(tx, req, { event: 'MFA_RESET', userId: target.id, success: true });
    await audit(tx, req, 'MFA_RESET', 'user', target.id);
  });
  res.json({ ok: true });
}));

// FR-USR-03 bulk import (JSON rows parsed client-side from CSV). Privileged roles cannot be bulk-imported.
r.post('/users/import', can('users:manage'), ah(async (req, res) => {
  const rows = z.array(userSchema.omit({ extraPermissions: true })).max(500).parse(req.body.rows);
  const out: { row: number; ok: boolean; error?: string }[] = [];
  for (const [i, d] of rows.entries()) {
    try {
      const priv = d.roles.filter(isPrivilegedRole);
      if (priv.length) throw new Error(`Privileged roles cannot be bulk-imported (${priv.join(', ')})`);
      const roles = await prisma.role.findMany({ where: { key: { in: d.roles } } });
      if (roles.length !== d.roles.length) throw new Error('Unknown role');
      const created = await atomic(async (tx) => {
        const u = await tx.user.create({ data: { name: d.name, email: normalizeEmail(d.email)!, username: d.username.toLowerCase(), phone: d.phone, designation: d.designation, passwordHash: UNUSABLE_PASSWORD, mustChangePassword: false, roles: { create: roles.map((x) => ({ roleId: x.id })) } } });
        const act = await issueActivationLink(tx, u.id);
        await audit(tx, req, 'CREATE', 'user', u.id, null, { ...d, via: 'import' });
        return { u, act };
      });
      notifyLater('user.welcome', { userId: created.u.id, name: created.u.name, email: created.u.email, phone: created.u.phone }, { name: created.u.name, username: created.u.username, link: created.act.link, hours: created.act.hours }, { channels: ['EMAIL', 'WHATSAPP'], sensitive: true });
      out.push({ row: i + 1, ok: true });
    } catch (e: any) {
      out.push({ row: i + 1, ok: false, error: e.code === 'P2002' ? 'Email or username already exists' : e.message });
    }
  }
  await audit(prisma, req, 'IMPORT', 'user', null, null, { count: rows.length, created: out.filter((o) => o.ok).length });
  res.json({ results: out });
}));

// ── Roles & permissions (Super Admin only for changes) ──
r.get('/roles', can('users:read'), ah(async (_req, res) => {
  const roles = await prisma.role.findMany({ orderBy: { name: 'asc' }, include: { _count: { select: { users: true } } } });
  res.json({ items: roles, permissions: PERMISSIONS });
}));
// SEC-03: new roles start with no access; only catalogue permissions; '*' is reserved for super_admin.
function assertPermissionList(perms: string[]) {
  const bad = perms.filter((p) => p === '*' || !isKnownPermission(p));
  if (bad.length) throw badRequest(`Invalid permission(s): ${bad.join(', ')}`);
}
r.post('/roles', can('roles:manage'), ah(async (req, res) => {
  if (!isSuperAdmin(req.user)) throw forbidden('Only a Super Administrator can change roles.');
  const d = z.object({ key: z.string().regex(/^[a-z_]+$/), name: z.string(), description: z.string().optional(), permissions: z.array(z.string()).default([]) }).parse(req.body);
  if (isPrivilegedRole(d.key)) throw badRequest('This role key is reserved.');
  assertPermissionList(d.permissions);
  const role = await atomic(async (tx) => {
    const role = await tx.role.create({ data: d });
    await audit(tx, req, 'CREATE', 'role', role.id, null, d);
    return role;
  });
  res.status(201).json(role);
}));
r.patch('/roles/:id', can('roles:manage'), ah(async (req, res) => {
  if (!isSuperAdmin(req.user)) throw forbidden('Only a Super Administrator can change roles.');
  const d = z.object({ name: z.string().optional(), description: z.string().optional(), permissions: z.array(z.string()).optional() }).parse(req.body);
  const before = await prisma.role.findUniqueOrThrow({ where: { id: req.params.id } });
  if (before.key === 'super_admin') throw badRequest('The Super Administrator role cannot be modified.');
  if (d.permissions) assertPermissionList(d.permissions);
  const role = await atomic(async (tx) => {
    const role = await tx.role.update({ where: { id: req.params.id }, data: d });
    // Permission changes take effect on the holders' next request.
    if (d.permissions) await tx.user.updateMany({ where: { roles: { some: { roleId: role.id } } }, data: { authVersion: { increment: 1 } } });
    await audit(tx, req, 'UPDATE', 'role', role.id, before, d);
    return role;
  });
  res.json(role);
}));
r.delete('/roles/:id', can('roles:manage'), ah(async (req, res) => {
  if (!isSuperAdmin(req.user)) throw forbidden('Only a Super Administrator can change roles.');
  const role = await prisma.role.findUniqueOrThrow({ where: { id: req.params.id }, include: { _count: { select: { users: true } } } });
  if (role.isSystem) throw badRequest('System roles cannot be deleted.');
  if (role._count.users > 0) throw conflict('This role is assigned to users and cannot be deleted.'); // ADM-02
  await atomic(async (tx) => {
    await tx.role.delete({ where: { id: role.id } });
    await audit(tx, req, 'DELETE', 'role', role.id, role);
  });
  res.json({ ok: true });
}));

// ── Departments & branches ──
r.get('/departments', can('users:read', 'masters:manage'), ah(async (_req, res) => {
  res.json({ items: await prisma.department.findMany({ orderBy: { name: 'asc' }, include: { _count: { select: { users: true } } } }) });
}));
r.post('/departments', can('masters:manage'), ah(async (req, res) => {
  const d = z.object({ name: z.string().min(2), headId: z.string().optional().nullable() }).parse(req.body);
  const dep = await atomic(async (tx) => {
    const dep = await tx.department.create({ data: d });
    await audit(tx, req, 'CREATE', 'department', dep.id, null, d);
    return dep;
  });
  res.status(201).json(dep);
}));
r.patch('/departments/:id', can('masters:manage'), ah(async (req, res) => {
  const d = z.object({ name: z.string().optional(), headId: z.string().nullable().optional(), isActive: z.boolean().optional() }).parse(req.body);
  const dep = await atomic(async (tx) => {
    const before = await tx.department.findUniqueOrThrow({ where: { id: req.params.id } });
    const dep = await tx.department.update({ where: { id: req.params.id }, data: d });
    await audit(tx, req, 'UPDATE', 'department', dep.id, before, d);
    return dep;
  });
  res.json(dep);
}));

// ── Master data (ADM-07) ──
export const MASTER_TYPES = ['lead_source', 'lost_reason', 'qualification', 'document_type', 'payment_mode', 'city', 'discount_reason'] as const;
r.get('/masters', ah(async (req, res) => {
  const type = req.query.type ? String(req.query.type) : undefined;
  res.json({ types: MASTER_TYPES, items: await prisma.masterItem.findMany({ where: { type, ...(req.query.all ? {} : { isActive: true }) }, orderBy: [{ type: 'asc' }, { sortOrder: 'asc' }, { label: 'asc' }] }) });
}));
r.post('/masters', can('masters:manage'), ah(async (req, res) => {
  const d = z.object({ type: z.enum(MASTER_TYPES), code: z.string().regex(/^[a-z0-9_]+$/), label: z.string(), sortOrder: z.number().int().optional() }).parse(req.body);
  const m = await atomic(async (tx) => {
    const m = await tx.masterItem.create({ data: d });
    await audit(tx, req, 'CREATE', 'master', m.id, null, d);
    return m;
  });
  res.status(201).json(m);
}));
r.patch('/masters/:id', can('masters:manage'), ah(async (req, res) => {
  const d = z.object({ label: z.string().optional(), isActive: z.boolean().optional(), sortOrder: z.number().int().optional() }).parse(req.body);
  const m = await atomic(async (tx) => {
    const before = await tx.masterItem.findUniqueOrThrow({ where: { id: req.params.id } });
    const m = await tx.masterItem.update({ where: { id: req.params.id }, data: d });
    await audit(tx, req, 'UPDATE', 'master', m.id, before, d);
    return m;
  });
  res.json(m);
}));

// ── System settings (ADM-09) ──
// Email: which provider is configured (never the key), and a test send to an address of the admin's choice.
r.get('/email', can('settings:manage'), ah(async (_req, res) => {
  res.json({ provider: emailProvider(), from: config.smtp.from });
}));
r.post('/email/test', can('settings:manage'), ah(async (req, res) => {
  const { to } = z.object({ to: z.string().email() }).parse(req.body);
  if (!emailProvider()) throw badRequest('Email is not configured: add the RESEND_API_KEY secret to this Worker in Cloudflare.');
  try {
    const r = await sendEmail(to, 'Nexora test email', 'This is a test email from the Nexora Academy portal. Email sending is working.');
    await audit(prisma, req, 'EMAIL_TEST', 'integration', 'email', null, { to, ok: true });
    res.json({ ok: true, id: r.id });
  } catch (e: any) {
    await audit(prisma, req, 'EMAIL_TEST', 'integration', 'email', null, { to, ok: false, error: String(e?.message ?? e).slice(0, 200) });
    res.json({ ok: false, error: String(e?.message ?? e).slice(0, 300) });
  }
}));

r.get('/settings', can('settings:manage', 'masters:manage'), ah(async (_req, res) => res.json(await getSettings())));
r.put('/settings/:key', can('settings:manage'), ah(async (req, res) => {
  const key = req.params.key as keyof typeof DEFAULT_SETTINGS;
  if (!(key in DEFAULT_SETTINGS)) throw badRequest('Unknown settings group.');
  if (key === 'chatbot') throw badRequest('Use Settings → WhatsApp AI Chatbot to change the chatbot.');
  const before = (await getSettings())[key];
  const value: any = { ...before, ...z.record(z.string(), z.any()).parse(req.body) };
  if (key === 'academy' && value.timeZone !== undefined && !isValidTimeZone(String(value.timeZone))) throw badRequest('Unknown time zone. Use an IANA name such as Asia/Kolkata.');
  // Changing the zone affects NEW fee plans only; existing plans keep their stored due dates and recorded zone.
  if (key === 'academics') {
    // Turning on AI that reads student data is recorded as the outcome of the data-privacy review (client document §8).
    value.aiStudentDataEnabled = value.aiStudentDataEnabled === true;
    if (value.aiStudentDataEnabled !== !!(before as any).aiStudentDataEnabled && !req.user!.roles.includes('super_admin')) throw forbidden('Only a Super Administrator can change AI use of student data.');
  }
  if (key === 'crm') {
    value.aiLeadDataEnabled = value.aiLeadDataEnabled === true;
    if (value.aiLeadDataEnabled !== !!(before as any).aiLeadDataEnabled && !req.user!.roles.includes('super_admin')) throw forbidden('Only a Super Administrator can change AI use of lead data.');
  }
  if (key === 'finance') {
    const fin = z.object({
      dueDayOfMonth: z.number().int().min(1).max(28).nullable(),
      reminderDaysBefore: z.array(z.number().int().min(1).max(27)).max(5),
      overdueEveryDays: z.number().int().min(1).max(60),
      overdueMaxDays: z.number().int().min(1).max(365),
      remindGuardians: z.boolean(),
      reminderChannels: z.array(z.enum(['IN_APP', 'WHATSAPP', 'EMAIL', 'SMS'])).min(1),
      reminderMaxAttempts: z.number().int().min(1).max(5),
    }).partial().parse(value);
    // A new due day applies to NEW fee plans only; existing installments keep their stored due dates.
    Object.assign(value, fin);
  }
  if (key === 'assistant') Object.assign(value, z.object({ enabled: z.boolean(), hourlyLimitPerUser: z.number().int().min(1).max(200), dailyLimit: z.number().int().min(10).max(20000) }).parse(value));
  if (key === 'insights') Object.assign(value, z.object({
    atRiskAttendance: z.number().min(1).max(100), atRiskAttendanceDrop: z.number().min(1).max(100), atRiskOverdueDays: z.number().int().min(1).max(365),
    atRiskMarksPct: z.number().min(1).max(100), atRiskMinSignals: z.number().int().min(1).max(5),
  }).parse(value));
  if (key === 'checkin') Object.assign(value, z.object({
    captureLocation: z.boolean(), earliestTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM'), latestTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM'),
    unusualMinutes: z.number().int().min(15).max(600), defaultRadiusM: z.number().int().min(50).max(20000), manualRepeatCount: z.number().int().min(2).max(14),
  }).parse(value));
  if (key === 'recruitment') {
    Object.assign(value, z.object({ careersPageEnabled: z.boolean(), aiCvScreeningEnabled: z.boolean() }).parse(value));
    if (value.aiCvScreeningEnabled !== !!(before as any).aiCvScreeningEnabled && !req.user!.roles.includes('super_admin')) throw forbidden('Only a Super Administrator can change AI screening of CVs.');
  }
  if (key === 'hr') Object.assign(value, (await import('./hr')).hrSettingsSchema.parse(value));
  if (key === 'security') {
    // Security floors from the SRS cannot be weakened from the UI (SEC-01, SEC-04, SEC-05).
    const sec = z.object({ sessionTimeoutMin: z.number().int().min(0).max(240).refine((n) => n === 0 || n >= 5, 'Use 0 (never) or 5–240 minutes'), passwordMinLength: z.number().int().min(MIN_LENGTH_FLOOR).max(64), maxFailedLogins: z.number().int().min(3).max(10), lockMinutes: z.number().int().min(5).max(1440), activationHours: z.number().int().min(1).max(168), mfaRequired: z.boolean().default(false) }).parse(value);
    // Turning the sign-in authenticator code on or off is a Super Administrator decision (audit-logged below).
    if (sec.mfaRequired !== (before as any).mfaRequired && !req.user!.roles.includes('super_admin')) throw forbidden('Only a Super Administrator can change the authenticator-code requirement.');
    Object.assign(value, sec);
  }
  await atomic(async (tx) => {
    await tx.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
    await audit(tx, req, 'UPDATE', 'setting', key, before, value);
  });
  invalidateSettings();
  if (key === 'security') clearAuthCache();
  res.json(value);
}));

// ── Approval workflows (ADM-10; Super Admin only) ──
r.get('/workflows', can('settings:manage', 'approvals:act'), ah(async (_req, res) => {
  res.json({ items: await prisma.approvalWorkflow.findMany({ orderBy: { type: 'asc' } }), types: APPROVAL_TYPES });
}));
r.put('/workflows/:type', can('settings:manage'), ah(async (req, res) => {
  if (!req.user!.roles.includes('super_admin')) throw badRequest('Only a Super Administrator can change approval workflows.');
  const d = z.object({ name: z.string().optional(), isActive: z.boolean().optional(), levels: z.array(z.object({ level: z.number().int().min(1), role: z.string(), minAmount: z.number().optional() })).min(1, 'A workflow needs at least one approval level.') }).parse(req.body);
  if (!(req.params.type in APPROVAL_TYPES)) throw badRequest('Unknown approval type.');
  // R4: approvals fail closed; mandatory workflows cannot be switched off.
  if (d.isActive === false && (MANDATORY_APPROVAL_TYPES as readonly string[]).includes(req.params.type)) throw badRequest('This approval workflow is mandatory and cannot be deactivated.');
  await assertWorkflowLevels(prisma, d.levels);
  const before = await prisma.approvalWorkflow.findUnique({ where: { type: req.params.type } });
  const wf = await atomic(async (tx) => {
    const wf = await tx.approvalWorkflow.upsert({
      where: { type: req.params.type },
      create: { type: req.params.type, name: d.name ?? APPROVAL_TYPES[req.params.type] ?? req.params.type, levels: d.levels, isActive: d.isActive ?? true },
      update: { levels: d.levels, isActive: d.isActive, name: d.name },
    });
    await audit(tx, req, 'UPDATE', 'approval_workflow', wf.id, before, d);
    return wf;
  });
  res.json(wf);
}));

// ── Notification templates (ADM-11, NTF-04 versioned) ──
r.get('/templates', can('notifications:manage', 'settings:manage'), ah(async (_req, res) => {
  res.json({ items: await prisma.notificationTemplate.findMany({ orderBy: { key: 'asc' } }) });
}));
r.patch('/templates/:id', can('notifications:manage'), ah(async (req, res) => {
  const d = z.object({ name: z.string().optional(), subject: z.string().nullable().optional(), body: z.string().optional(), waTemplateName: z.string().nullable().optional(), waLanguage: z.string().optional(), channels: z.array(z.enum(['IN_APP', 'EMAIL', 'WHATSAPP', 'SMS'])).optional(), isActive: z.boolean().optional() }).parse(req.body);
  const before = await prisma.notificationTemplate.findUniqueOrThrow({ where: { id: req.params.id } });
  const t = await atomic(async (tx) => {
    const t = await tx.notificationTemplate.update({ where: { id: req.params.id }, data: { ...d, version: { increment: 1 } } });
    await audit(tx, req, 'UPDATE', 'notification_template', t.id, before, d);
    return t;
  });
  res.json(t);
}));

// ── Logs ──
r.get('/audit-logs', can('audit:read'), ah(async (req, res) => {
  const { skip, take, page, pageSize } = paging(req.query);
  const where: any = {
    ...(req.query.entity && { entity: String(req.query.entity) }),
    ...(req.query.entityId && { entityId: String(req.query.entityId) }),
    ...(req.query.userId && { userId: String(req.query.userId) }),
    ...(req.query.action && { action: String(req.query.action) }),
  };
  const [items, total] = await Promise.all([prisma.auditLog.findMany({ where, skip, take, orderBy: { createdAt: 'desc' } }), prisma.auditLog.count({ where })]);
  await audit(prisma, req, 'VIEW', 'audit_logs', null, null, { filters: where, page }); // LOG-07
  const users = await prisma.user.findMany({ where: { id: { in: items.map((i) => i.userId!).filter(Boolean) } }, select: { id: true, name: true } });
  const names = Object.fromEntries(users.map((u) => [u.id, u.name]));
  res.json({ items: items.map((i) => ({ ...i, userName: i.userId ? names[i.userId] : 'System' })), total, page, pageSize });
}));
r.get('/login-logs', can('audit:read'), ah(async (req, res) => {
  const { skip, take, page, pageSize } = paging(req.query);
  const [items, total] = await Promise.all([prisma.loginLog.findMany({ skip, take, orderBy: { createdAt: 'desc' } }), prisma.loginLog.count()]);
  await audit(prisma, req, 'VIEW', 'login_logs', null, null, { page });
  res.json({ items, total, page, pageSize });
}));
r.get('/notification-logs', can('notifications:manage', 'audit:read'), ah(async (req, res) => {
  const { skip, take, page, pageSize } = paging(req.query);
  const where: any = { ...(req.query.channel && { channel: String(req.query.channel) }), ...(req.query.status && { status: String(req.query.status) }) };
  const [items, total] = await Promise.all([prisma.notificationLog.findMany({ where, skip, take, orderBy: { createdAt: 'desc' } }), prisma.notificationLog.count({ where })]);
  await audit(prisma, req, 'VIEW', 'notification_logs', null, null, { filters: where, page });
  res.json({ items, total, page, pageSize });
}));
r.get('/integration-logs', can('settings:manage', 'audit:read'), ah(async (req, res) => {
  const { skip, take, page, pageSize } = paging(req.query);
  const [items, total] = await Promise.all([prisma.integrationLog.findMany({ skip, take, orderBy: { createdAt: 'desc' } }), prisma.integrationLog.count()]);
  await audit(prisma, req, 'VIEW', 'integration_logs', null, null, { page });
  res.json({ items, total, page, pageSize });
}));


// Departments: deleted only while no user belongs to them (services/setupDelete.ts).
r.delete('/departments/:id', can('masters:manage'), ah(async (req, res) => res.json(await deleteIfUnused(DELETE_SPECS.department, req.params.id, req))));

export default r;
