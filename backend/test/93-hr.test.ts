/**
 * HR phase (client document §5, payroll from §6): staff records with document and contract flags, attendance from
 * teacher check-in, leave decided in the approval queue with balance and cover suggestions, and the monthly
 * payroll (HR inputs → Finance salary sheet → Admin approval). Synthetic data only.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, as, makeUser, prisma, sessionFor } from './helpers';
import { DEFAULT_SETTINGS } from '../src/lib/settings';
import { addDays, inputChecks, leaveDays, leaveYear, monthAttendance, payLine, staffFlags, weekday } from '../src/services/hr';

const hr = DEFAULT_SETTINGS.hr;
const istToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const nextWeekday = (from: string) => { let d = from; while ([0, 6].includes(weekday(d))) d = addDays(d, 1); return d; };

describe('HR rules', () => {
  it('leave days skip days off and holidays; a half day is 0.5', () => {
    // 2026-12-19 is a Saturday (working), 2026-12-20 a Sunday.
    expect(leaveDays('2026-12-18', '2026-12-21', false, hr)).toBe(3);
    expect(leaveDays('2026-12-18', '2026-12-21', false, { ...hr, holidays: ['2026-12-21'] })).toBe(2);
    expect(leaveDays('2026-12-18', '2026-12-18', true, hr)).toBe(0.5);
    expect(leaveDays('2026-12-20', '2026-12-20', false, hr)).toBe(0);
  });
  it('leave year follows the start month', () => {
    expect(leaveYear('2026-03-10', 4)).toEqual({ from: '2025-04-01', to: '2026-03-31' });
    expect(leaveYear('2026-12-10', 1)).toEqual({ from: '2026-01-01', to: '2026-12-31' });
  });
  it('salary maths: proration and loss of pay', () => {
    expect(payLine({ monthlySalary: 25000, workingDays: 25, lopDays: 2, allowances: 500, deductions: 0 }, 25)).toEqual({ baseAmount: 25000, lopDeduction: 2000, net: 23500 });
    expect(payLine({ monthlySalary: 25000, workingDays: 10, lopDays: 0, allowances: 0, deductions: 0 }, 25)).toEqual({ baseAmount: 10000, lopDeduction: 0, net: 10000 });
    expect(payLine({ monthlySalary: null, workingDays: 25, lopDays: 0, allowances: 0, deductions: 0 }, 25).net).toBeNull();
  });
  it('input checks: totals must add up and changes need a note', () => {
    const ok = { userId: 'u', name: 'A', workingDays: 25, presentDays: 20, paidLeaveDays: 2, unpaidLeaveDays: 1, absentDays: 2, lopDays: 3, adjustNote: null };
    expect(inputChecks([ok]).errors).toEqual([]);
    expect(inputChecks([{ ...ok, presentDays: 19 }]).errors[0]).toMatch(/do not add up/);
    expect(inputChecks([{ ...ok, lopDays: 1 }]).errors[0]).toMatch(/without a note/);
    expect(inputChecks([{ ...ok, lopDays: 1, adjustNote: 'Absence was approved field work' }]).errors).toEqual([]);
  });
  it('staff flags: missing documents and contract ending', () => {
    const f = staffFlags({ documents: [{ name: 'PAN card', received: false }], contractEnd: '2026-12-30', probationEnd: null, exitDate: null }, '2026-12-18', hr, { salarySet: false });
    expect(f).toEqual(['Missing documents: PAN card', 'Contract ends 30-12-2026', 'No salary set']);
    expect(staffFlags(null, '2026-12-18', hr)).toEqual(['No HR record yet']);
  });
});

describe('HR', () => {
  let hrm: string, admin: string, fin: string, acad: string, t1: any, t2: any, t1s: string;

  beforeAll(async () => {
    [hrm, fin, acad] = await Promise.all([sessionFor('hrmgr'), sessionFor('finmgr'), sessionFor('acadmgr')]);
    admin = await sessionFor('office', { mfaVerified: true });
    t1 = await makeUser(['faculty']);
    t2 = await makeUser(['faculty']);
    for (const t of [t1, t2]) await prisma.facultyProfile.create({ data: { userId: t.id, subjects: [] } });
    await prisma.user.update({ where: { id: t1.id }, data: { joiningDate: new Date('2026-11-01T00:00:00+05:30') } });
    t1s = await sessionFor(t1.username);
  });

  it('staff records: HR creates them, sees flags, every view is audit-logged; staff see only their own', async () => {
    const c = await request(app).post('/api/v1/hr/staff/records').set(as(hrm));
    expect(c.status).toBe(201);
    expect(c.body.created).toBeGreaterThan(0);
    const list = await request(app).get('/api/v1/hr/staff').set(as(hrm));
    expect(list.status).toBe(200);
    const row = list.body.items.find((i: any) => i.id === t1.id);
    expect(row.flags[0]).toMatch(/^Missing documents/);
    expect(row.flags.join()).not.toMatch(/salary/); // HR does not see salary data
    const contractEnd = addDays(istToday(), 10);
    const put = await request(app).put(`/api/v1/hr/staff/${t1.id}`).set(as(hrm)).send({ employeeCode: `EMP-${t1.username}`, employmentType: 'CONTRACT', contractStart: '2026-11-01', contractEnd, designation: 'Trainer' });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const one = await request(app).get(`/api/v1/hr/staff/${t1.id}`).set(as(hrm));
    expect(one.body.flags.join('|')).toMatch(/Contract ends/);
    expect(one.body.designation).toBe('Trainer');
    expect(await prisma.auditLog.count({ where: { action: 'VIEW', entity: 'staff_record', entityId: t1.id } })).toBeGreaterThan(0);
    expect((await request(app).get(`/api/v1/hr/staff/${t2.id}`).set(as(t1s))).status).toBe(403);
    const me = await request(app).get('/api/v1/hr/me').set(as(t1s));
    expect(me.status).toBe(200);
    expect(me.body.record.employeeCode).toBe(`EMP-${t1.username}`);
    expect(me.body.balances.find((b: any) => b.type === 'CASUAL')).toMatchObject({ allowance: 12, used: 0 });
    expect((await request(app).patch('/api/v1/hr/me').set(as(t1s)).send({ emergencyName: 'Synthetic Contact', emergencyPhone: '+919000000999' })).status).toBe(200);
  });

  it('attendance comes from check-ins: late, leave and missed check-in, with flags', async () => {
    const at = (d: string, t: string) => new Date(`${d}T${t}:00+05:30`);
    for (const [d, t] of [['2026-11-02', '09:30'], ['2026-11-03', '09:55'], ['2026-11-04', '10:00'], ['2026-11-05', '10:05']]) {
      await prisma.staffCheckIn.create({ data: { userId: t1.id, date: d, method: 'MANUAL', mode: 'OFFLINE', checkInAt: at(d, t) } });
    }
    await prisma.leaveRequest.create({ data: { userId: t1.id, type: 'CASUAL', fromDate: '2026-11-06', toDate: '2026-11-07', days: 2, reason: 'Synthetic family function', status: 'APPROVED' } });
    const a = (await monthAttendance([t1.id], '2026-11', { today: '2026-12-18' })).get(t1.id)!;
    expect(a.summary).toMatchObject({ workingDays: 25, present: 4, late: 3, paidLeave: 2, absent: 19, upcoming: 0 });
    expect(a.days.find((x) => x.date === '2026-11-03')).toMatchObject({ status: 'LATE', lateMinutes: 25 });
    const r = await request(app).get('/api/v1/hr/attendance?month=2026-11&flagged=true').set(as(hrm));
    const mine = r.body.items.find((i: any) => i.user.id === t1.id);
    expect(mine.flags).toEqual(['Late 3 times this month', 'Missed check-in on 19 working days without leave']);
  });

  it('leave: apply, flags and balance, approval in the queue, cover from free slots, cancel', async () => {
    const day = nextWeekday(addDays(istToday(), 10));
    const batch = await prisma.batch.findFirstOrThrow({ include: { course: { include: { subjects: true } } } });
    const subjectId = batch.course.subjects[0].id;
    await prisma.facultyAllocation.create({ data: { batchId: batch.id, subjectId, facultyId: t2.id } });
    const session = await prisma.timetableSession.create({ data: { batchId: batch.id, subjectId, facultyId: t1.id, startsAt: new Date(`${day}T10:00:00+05:30`), endsAt: new Date(`${day}T11:00:00+05:30`), published: true } });

    const bad = await request(app).post('/api/v1/hr/leave').set(as(t1s)).send({ type: 'CASUAL', fromDate: day, toDate: addDays(day, -1), reason: 'Synthetic' });
    expect(bad.status).toBe(400);
    const l = await request(app).post('/api/v1/hr/leave').set(as(t1s)).send({ type: 'CASUAL', fromDate: day, toDate: day, reason: 'Synthetic personal work' });
    expect(l.status, JSON.stringify(l.body)).toBe(201);
    expect(l.body).toMatchObject({ days: 1, status: 'PENDING' });
    expect(l.body.flags).toContain('1 class during the leave needs cover'.replace('needs', 'need'));
    expect((await request(app).post('/api/v1/hr/leave').set(as(t1s)).send({ type: 'SICK', fromDate: day, toDate: day, reason: 'Synthetic overlap' })).status).toBe(409);
    expect((await prisma.approvalRequest.findUniqueOrThrow({ where: { id: l.body.approvalRequestId } })).type).toBe('LEAVE');

    const view = await request(app).get(`/api/v1/hr/leave/${l.body.id}`).set(as(hrm));
    expect(view.status).toBe(200);
    expect(view.body.cover[0].session.id).toBe(session.id);
    expect(view.body.cover[0].suggestions[0]).toMatchObject({ facultyId: t2.id });
    expect(view.body.cover[0].suggestions[0].reasons).toContain('Teaches this subject');
    const own = await request(app).get(`/api/v1/hr/leave/${l.body.id}`).set(as(t1s));
    expect(own.status).toBe(200);
    expect(own.body.cover).toEqual([]);

    expect((await request(app).post(`/api/v1/hr/leave/${l.body.id}/cover`).set(as(acad)).send({ sessionId: session.id, facultyId: t2.id })).status).toBe(400); // not approved yet
    const ap = await request(app).post(`/api/v1/approvals/${l.body.approvalRequestId}/act`).set(as(admin)).send({ action: 'APPROVE', comment: 'Enjoy' });
    expect(ap.status, JSON.stringify(ap.body)).toBe(200);
    const after = await prisma.leaveRequest.findUniqueOrThrow({ where: { id: l.body.id } });
    expect(after).toMatchObject({ status: 'APPROVED', decisionNote: 'Enjoy' });
    const me = await request(app).get('/api/v1/hr/me').set(as(t1s));
    expect(me.body.balances.find((b: any) => b.type === 'CASUAL').used).toBeGreaterThanOrEqual(1);

    const cov = await request(app).post(`/api/v1/hr/leave/${l.body.id}/cover`).set(as(acad)).send({ sessionId: session.id, facultyId: t2.id });
    expect(cov.status, JSON.stringify(cov.body)).toBe(200);
    expect((await prisma.timetableSession.findUniqueOrThrow({ where: { id: session.id } })).facultyId).toBe(t2.id);
    expect(((await prisma.leaveRequest.findUniqueOrThrow({ where: { id: l.body.id } })).cover as any[])[0]).toMatchObject({ toFacultyId: t2.id });
    // A decided leave keeps its dates (database rule).
    await expect(prisma.leaveRequest.update({ where: { id: l.body.id }, data: { toDate: addDays(day, 3) } })).rejects.toThrow();

    const l2 = await request(app).post('/api/v1/hr/leave').set(as(t1s)).send({ type: 'SICK', fromDate: addDays(day, 3), toDate: addDays(day, 3), reason: 'Synthetic' });
    expect(l2.status, JSON.stringify(l2.body)).toBe(201);
    expect((await request(app).post(`/api/v1/hr/leave/${l2.body.id}/cancel`).set(as(t1s)).send({})).status).toBe(200);
    expect((await prisma.approvalRequest.findUniqueOrThrow({ where: { id: l2.body.approvalRequestId } })).status).toBe('CANCELLED');
    const list = await request(app).get('/api/v1/hr/leave?status=APPROVED').set(as(hrm));
    expect(list.body.items.some((x: any) => x.id === l.body.id)).toBe(true);
  });

  it('payroll: HR inputs with checks → Finance salary sheet → Admin approval, then locked', async () => {
    const prep = await request(app).post('/api/v1/hr/payroll/2026-11/prepare').set(as(hrm));
    expect(prep.status, JSON.stringify(prep.body)).toBe(201);
    let run = await request(app).get('/api/v1/hr/payroll/2026-11').set(as(hrm));
    expect(run.body.workingDays).toBe(25);
    const line = run.body.lines.find((l: any) => l.user.id === t1.id);
    expect(line).toMatchObject({ workingDays: 25, presentDays: 4, paidLeaveDays: 2, absentDays: 19, lopDays: 19, lateCount: 3 });
    expect(line.monthlySalary).toBeUndefined(); // HR does not see salaries
    expect((await request(app).patch(`/api/v1/hr/payroll/2026-11/lines/${line.id}/inputs`).set(as(hrm)).send({ lopDays: 17 })).status).toBe(400);
    expect((await request(app).patch(`/api/v1/hr/payroll/2026-11/lines/${line.id}/inputs`).set(as(hrm)).send({ lopDays: 17, adjustNote: 'Two days were approved field work' })).status).toBe(200);
    expect((await request(app).post('/api/v1/hr/payroll/2026-11/submit').set(as(fin)).send({})).status).toBe(400); // still with HR
    const send = await request(app).post('/api/v1/hr/payroll/2026-11/send').set(as(hrm));
    expect(send.status, JSON.stringify(send.body)).toBe(200);
    expect((await request(app).post('/api/v1/hr/payroll/2026-11/prepare').set(as(hrm))).status).toBe(400);

    run = await request(app).get('/api/v1/hr/payroll/2026-11').set(as(fin));
    expect(run.body.canSeePay).toBe(true);
    const noSalary = await request(app).post('/api/v1/hr/payroll/2026-11/submit').set(as(fin)).send({});
    expect(noSalary.status).toBe(400);
    expect(noSalary.body.error.details.errors.join()).toMatch(/no salary set/);
    for (const l of run.body.lines) {
      const s = await request(app).post(`/api/v1/hr/staff/${l.user.id}/salaries`).set(as(fin)).send({ monthlyAmount: 25000, effectiveFrom: '2026-11', note: 'Synthetic' });
      expect(s.status, JSON.stringify(s.body)).toBe(201);
    }
    expect((await request(app).post('/api/v1/hr/payroll/2026-11/recalculate').set(as(fin))).status).toBe(200);
    expect((await request(app).patch(`/api/v1/hr/payroll/2026-11/lines/${line.id}/pay`).set(as(fin)).send({ allowances: 500, deductions: 0 })).status).toBe(400);
    const pay = await request(app).patch(`/api/v1/hr/payroll/2026-11/lines/${line.id}/pay`).set(as(fin)).send({ allowances: 500, deductions: 0, financeNote: 'Travel allowance' });
    expect(pay.status).toBe(200);
    run = await request(app).get('/api/v1/hr/payroll/2026-11').set(as(fin));
    expect(run.body.lines.find((l: any) => l.id === line.id)).toMatchObject({ monthlySalary: 25000, baseAmount: 25000, lopDeduction: 17000, allowances: 500, net: 8500 });
    expect(await prisma.auditLog.count({ where: { action: 'VIEW', entity: 'payroll_run' } })).toBeGreaterThan(0);

    const sub = await request(app).post('/api/v1/hr/payroll/2026-11/submit').set(as(fin)).send({});
    expect(sub.status, JSON.stringify(sub.body)).toBe(200);
    const apId = (await prisma.payrollRun.findUniqueOrThrow({ where: { month: '2026-11' } })).approvalRequestId!;
    const ret = await request(app).post(`/api/v1/approvals/${apId}/act`).set(as(admin)).send({ action: 'RETURN', comment: 'Check the allowance' });
    expect(ret.status).toBe(200);
    expect(await prisma.payrollRun.findUniqueOrThrow({ where: { month: '2026-11' } })).toMatchObject({ status: 'INPUTS_SENT', returnedNote: 'Check the allowance' });
    expect((await request(app).post('/api/v1/hr/payroll/2026-11/submit').set(as(fin)).send({})).status).toBe(200);
    const apId2 = (await prisma.payrollRun.findUniqueOrThrow({ where: { month: '2026-11' } })).approvalRequestId!;
    expect((await request(app).post(`/api/v1/approvals/${apId2}/act`).set(as(admin)).send({ action: 'APPROVE' })).status).toBe(200);
    expect((await prisma.payrollRun.findUniqueOrThrow({ where: { month: '2026-11' } })).status).toBe('APPROVED');

    // Locked: salary changes for the month, line edits and leave in that month are refused.
    expect((await request(app).post(`/api/v1/hr/staff/${t1.id}/salaries`).set(as(fin)).send({ monthlyAmount: 30000, effectiveFrom: '2026-11' })).status).toBe(400);
    await expect(prisma.payrollLine.update({ where: { id: line.id }, data: { allowances: 900 } })).rejects.toThrow();
    await expect(prisma.staffSalary.deleteMany({ where: { userId: t1.id } })).rejects.toThrow();
    const xl = await request(app).get('/api/v1/hr/payroll/2026-11?format=xlsx').set(as(admin));
    expect(xl.status).toBe(200);
  });

  it('settings: HR sets holidays and allowances; validated', async () => {
    expect((await request(app).put('/api/v1/hr/settings').set(as(hrm)).send({ holidays: ['2026-13-01'] })).status).toBe(422);
    const ok = await request(app).put('/api/v1/hr/settings').set(as(hrm)).send({ holidays: ['2026-12-25'], leaveAllowances: { CASUAL: 10, SICK: 12, EARNED: 15 } });
    expect(ok.status).toBe(200);
    const meta = await request(app).get('/api/v1/hr/meta').set(as(t1s));
    expect(meta.body.settings.holidays).toEqual(['2026-12-25']);
    expect(meta.body.leaveTypes.find((t: any) => t.value === 'CASUAL').allowance).toBe(10);
    await request(app).put('/api/v1/hr/settings').set(as(hrm)).send({ holidays: [], leaveAllowances: { CASUAL: 12, SICK: 12, EARNED: 15 } });
  });
});

describe('HR reports', () => {
  it('staff leave and attendance reports for HR only', async () => {
    const hrm = await sessionFor('hrmgr');
    const r = await request(app).get('/api/v1/dashboard/reports/staff-hr-attendance?from=2026-11-01&to=2026-11-30').set(as(hrm));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const lv = await request(app).get('/api/v1/dashboard/reports/staff-leave?from=2026-11-01&to=2026-11-30').set(as(hrm));
    expect(lv.status).toBe(200);
    expect((await request(app).get('/api/v1/dashboard/reports/staff-leave?from=2026-11-01&to=2026-11-30').set(as(await sessionFor('faculty1')))).status).toBe(403);
  });
});
