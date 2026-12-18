/** Wire approval types to the domain actions they unlock (SRS §22). */
import { registerApprovalHandler } from './approvals';
import { admitApplication } from './admissions';
import { transferEnrollment } from './enrollments';
import { applyDiscount, cancelPayment } from './finance';
import { applyFeeAdjustment, rejectFeeAdjustment } from './feeAdjustments';
import { getSettings } from '../lib/settings';
import { notifyLater, notifyUser } from './notify';
import { background } from '../lib/background';
import { computeResult } from './exams';
import { badRequest } from '../lib/http';

export function registerHandlers() {
  // SRS 22.2: privileged roles are added only after a second Super Administrator approves.
  registerApprovalHandler('USER_PRIVILEGE', {
    onApprove: async (tx, r, actor) => {
      const u = await tx.user.findUniqueOrThrow({ where: { id: r.entityId }, include: { roles: { include: { role: true } } } });
      if (!u.isActive) throw badRequest('The user has been deactivated since the request was made.');
      const add: string[] = r.payload?.add ?? [];
      const roles = await tx.role.findMany({ where: { key: { in: add } } });
      for (const role of roles) {
        if (!u.roles.some((x) => x.roleId === role.id)) await tx.userRole.create({ data: { userId: u.id, roleId: role.id } });
      }
      // New permissions on the next request; MFA becomes mandatory (sessions without MFA are limited to enrolment).
      await tx.user.update({ where: { id: u.id }, data: { authVersion: { increment: 1 } } });
      await tx.auditLog.create({ data: { userId: actor, action: 'GRANT_PRIVILEGED_ROLES', entity: 'user', entityId: u.id, oldValues: { roles: u.roles.map((x) => x.role.key) }, newValues: { added: roles.map((x) => x.key), approvalId: r.id } } });
    },
  });

  registerApprovalHandler('ADMISSION', {
    onApprove: async (tx, r, actor) => {
      await admitApplication(tx, r.entityId, { ...(r.payload ?? {}), approvalRequestId: r.id }, actor);
    },
    onReject: async (tx, r) => {
      await tx.application.update({ where: { id: r.entityId }, data: { status: 'UNDER_REVIEW' } });
    },
  });

  registerApprovalHandler('DISCOUNT', {
    onApprove: (tx, r, actor) => applyDiscount(tx, r.entityId, actor),
    onReject: async (tx, r) => {
      await tx.discount.update({ where: { id: r.entityId }, data: { status: 'REJECTED' } });
    },
  });

  registerApprovalHandler('REFUND', {
    onApprove: async (tx, r) => {
      await tx.refund.update({ where: { id: r.entityId }, data: { status: 'APPROVED' } });
    },
    onReject: async (tx, r) => {
      await tx.refund.update({ where: { id: r.entityId }, data: { status: 'REJECTED' } });
    },
  });

  registerApprovalHandler('PAYMENT_CANCELLATION', {
    onApprove: (tx, r, actor) => cancelPayment(tx, r.entityId, actor),
    onReject: async (tx, r) => {
      await tx.payment.update({ where: { id: r.entityId }, data: { status: 'POSTED' } });
    },
  });

  // SRS 22.6: waivers and custom installment plans, applied only after approval (re-validated at that moment).
  registerApprovalHandler('FEE_ADJUSTMENT', {
    onApprove: (tx, r, actor) => applyFeeAdjustment(tx, r.entityId, actor),
    onReject: (tx, r) => rejectFeeAdjustment(tx, r.entityId),
  });

  registerApprovalHandler('BATCH_TRANSFER', {
    onApprove: async (tx, r, actor) => {
      const st = await tx.student.findUniqueOrThrow({ where: { id: r.entityId }, include: { batch: true } });
      const to = await tx.batch.findUniqueOrThrow({ where: { id: r.payload.toBatchId }, include: { course: true } });
      // STU-10: the previous enrollment is closed as TRANSFERRED and kept; a new one is opened (capacity re-checked).
      const out = await transferEnrollment(tx, { studentId: st.id, toBatchId: to.id, reason: r.payload.reason, approvalRequestId: r.id, actorId: actor });
      const note = out.courseChanged ? ` Course changed to ${to.course.name}: no fee plan is created automatically — Finance must set one up.` : '';
      await tx.studentHistory.create({ data: { studentId: st.id, type: 'BATCH', message: `${out.closed ? 'Transferred' : 'Batch allotted'} ${st.batch?.code ?? '—'} → ${to.code}. Reason: ${r.payload.reason}.${note}`, userId: actor } });
    },
  });

  registerApprovalHandler('RESULT_CORRECTION', {
    onApprove: async (tx, r, actor) => {
      const res = await tx.result.findUniqueOrThrow({ where: { id: r.entityId }, include: { exam: true } });
      const s = await getSettings();
      const c = computeResult(r.payload.newMarks, res.exam.totalMarks, res.exam.passMarks, s.exams.gradeScale);
      await tx.result.update({ where: { id: res.id }, data: { marks: r.payload.newMarks, ...c, remarks: `Corrected: ${r.payload.reason}` } });
      await tx.studentHistory.create({
        data: { studentId: res.studentId, type: 'RESULT', message: `Result corrected for ${res.exam.title}: ${res.marks} → ${r.payload.newMarks}`, data: { old: res.marks, new: r.payload.newMarks }, userId: actor },
      });
      const st = await tx.student.findUniqueOrThrow({ where: { id: res.studentId } });
      notifyLater('result.corrected', { userId: st.userId, name: st.fullName, phone: st.phone, email: st.email }, { name: st.fullName, exam: res.exam.title, marks: r.payload.newMarks });
    },
  });

  registerApprovalHandler('CERTIFICATE', {
    onApprove: async (tx, r) => {
      const c = await tx.certificate.update({ where: { id: r.entityId }, data: { status: 'ISSUED', issuedAt: new Date() }, include: { student: true } });
      await tx.studentHistory.create({ data: { studentId: c.studentId, type: 'CERTIFICATE', message: `Certificate ${c.number} issued` } });
      notifyLater('certificate.issued', { userId: c.student.userId, name: c.student.fullName, phone: c.student.phone, email: c.student.email }, { name: c.student.fullName, number: c.number, code: c.verificationCode });
    },
    onReject: async (tx, r) => {
      await tx.certificate.update({ where: { id: r.entityId }, data: { status: 'REVOKED' } });
    },
  });

  registerApprovalHandler('ATTENDANCE_EDIT', {
    onApprove: async (tx, r, actor) => {
      await tx.attendance.upsert({
        where: { sessionId_studentId: { sessionId: r.payload.sessionId, studentId: r.payload.studentId } },
        create: { sessionId: r.payload.sessionId, studentId: r.payload.studentId, status: r.payload.status, markedById: actor, enrollmentId: (await tx.enrollment.findFirst({ where: { studentId: r.payload.studentId, status: { in: ['ACTIVE', 'ON_HOLD'] }, batch: { sessions: { some: { id: r.payload.sessionId } } } }, select: { id: true } }))?.id ?? null },
        update: { status: r.payload.status, markedById: actor, markedAt: new Date() },
      });
    },
  });

  // Faculty internal marks: Submitted -> Approved by Admin (final). A rejection or return sends the sheet back to Draft.
  registerApprovalHandler('INTERNAL_MARKS', {
    onApprove: async (tx, r, actor) => {
      const sh = await tx.internalMarkSheet.findUniqueOrThrow({ where: { id: r.entityId } });
      if (sh.status !== 'SUBMITTED') throw badRequest('This mark sheet is no longer waiting for approval.');
      await tx.internalMarkSheet.update({ where: { id: sh.id }, data: { status: 'APPROVED', approvedById: actor, approvedAt: new Date(), returnedNote: null } });
    },
    onReject: async (tx, r) => {
      const last = await tx.approvalAction.findFirst({ where: { requestId: r.id }, orderBy: { createdAt: 'desc' }, select: { comment: true } });
      await tx.internalMarkSheet.updateMany({ where: { id: r.entityId, status: 'SUBMITTED' }, data: { status: 'DRAFT', returnedNote: last?.comment ?? 'Returned by Admin', approvalRequestId: null } });
    },
  });

  // Expenses (Finance phase): Finance prepares, Admin approves; the approver and time are stored on the expense.
  registerApprovalHandler('EXPENSE', {
    onApprove: async (tx, r, actor) => {
      const e = await tx.expense.findUniqueOrThrow({ where: { id: r.entityId } });
      if (e.status !== 'SUBMITTED') throw badRequest('This expense is no longer waiting for approval.');
      await tx.expense.update({ where: { id: e.id }, data: { status: 'APPROVED', approvedById: actor, approvedAt: new Date(), returnedNote: null } });
    },
    onReject: async (tx, r) => {
      const last = await tx.approvalAction.findFirst({ where: { requestId: r.id }, orderBy: { createdAt: 'desc' }, select: { comment: true, action: true } });
      // Returned: back to draft for correction. Rejected: kept on record as rejected.
      if (last?.action === 'REJECT') await tx.expense.updateMany({ where: { id: r.entityId, status: 'SUBMITTED' }, data: { status: 'REJECTED', returnedNote: last.comment ?? 'Rejected by Admin' } });
      else await tx.expense.updateMany({ where: { id: r.entityId, status: 'SUBMITTED' }, data: { status: 'DRAFT', returnedNote: last?.comment ?? 'Returned by Admin', approvalRequestId: null } });
    },
  });

  // Leave (HR phase): decided in the one approval queue; the staff member is told the outcome.
  registerApprovalHandler('LEAVE', {
    onApprove: async (tx, r, actor) => {
      const l = await tx.leaveRequest.findUniqueOrThrow({ where: { id: r.entityId } });
      if (l.status !== 'PENDING') throw badRequest('This leave request is no longer pending.');
      const last = await tx.approvalAction.findFirst({ where: { requestId: r.id }, orderBy: { createdAt: 'desc' }, select: { comment: true } });
      await tx.leaveRequest.update({ where: { id: l.id }, data: { status: 'APPROVED', decidedById: actor, decidedAt: new Date(), decisionNote: last?.comment ?? null } });
      background(() => notifyUser(l.userId, 'Leave approved', `Your leave from ${l.fromDate.split('-').reverse().join('-')} to ${l.toDate.split('-').reverse().join('-')} is approved.`, '/staff/my-hr'));
    },
    onReject: async (tx, r) => {
      const last = await tx.approvalAction.findFirst({ where: { requestId: r.id }, orderBy: { createdAt: 'desc' }, select: { comment: true, action: true, userId: true } });
      const note = last?.comment ? `${last.action === 'RETURN' ? 'Returned: ' : ''}${last.comment}` : last?.action === 'RETURN' ? 'Returned for changes; please apply again' : 'Not approved';
      const l = await tx.leaveRequest.findUniqueOrThrow({ where: { id: r.entityId } });
      if (l.status !== 'PENDING') return;
      await tx.leaveRequest.update({ where: { id: l.id }, data: { status: 'REJECTED', decidedById: last?.userId ?? null, decidedAt: new Date(), decisionNote: note } });
      background(() => notifyUser(l.userId, 'Leave not approved', `Your leave from ${l.fromDate.split('-').reverse().join('-')}: ${note}`, '/staff/my-hr'));
    },
  });

  // Monthly payroll: Finance prepares, Admin approves; a returned or rejected sheet goes back to Finance with the note.
  registerApprovalHandler('PAYROLL', {
    onApprove: async (tx, r, actor) => {
      const run = await tx.payrollRun.findUniqueOrThrow({ where: { id: r.entityId } });
      if (run.status !== 'SUBMITTED') throw badRequest('This payroll is no longer waiting for approval.');
      await tx.payrollRun.update({ where: { id: run.id }, data: { status: 'APPROVED', approvedById: actor, approvedAt: new Date() } });
    },
    onReject: async (tx, r) => {
      const last = await tx.approvalAction.findFirst({ where: { requestId: r.id }, orderBy: { createdAt: 'desc' }, select: { comment: true, action: true } });
      await tx.payrollRun.updateMany({ where: { id: r.entityId, status: 'SUBMITTED' }, data: { status: 'INPUTS_SENT', approvalRequestId: null, returnedNote: last?.comment ?? (last?.action === 'REJECT' ? 'Rejected by Admin' : 'Returned by Admin') } });
    },
  });

  registerApprovalHandler('EXAM_REATTEMPT', {
    onApprove: async (tx, r) => {
      await tx.examAssignment.upsert({
        where: { examId_studentId: { examId: r.payload.examId, studentId: r.payload.studentId } },
        create: { examId: r.payload.examId, studentId: r.payload.studentId },
        update: {},
      });
      // Re-attempts: mark the extra attempt allowance in the payload by archiving previous attempts' status
      if (r.payload.reattempt) await tx.examAttempt.updateMany({ where: { examId: r.payload.examId, studentId: r.payload.studentId }, data: { status: 'VOIDED' } });
    },
  });
}
