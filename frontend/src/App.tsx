import React, { lazy, Suspense, type ReactNode } from 'react';
import { registerPage } from '@/lib/prefetch';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { pendingStep, useAuth } from './lib/auth';
import { PageLoader, Spinner } from './components/ui';
import PublicLayout from './components/PublicLayout';
import StaffLayout from './components/StaffLayout';
import StudentLayout from './components/StudentLayout';
import { Forbidden, NotFound } from './pages/Errors';

const L = <T extends React.ComponentType<any>>(f: () => Promise<{ default: T }>) => { registerPage(f); return lazy(f); };
// Public
const Home = L(() => import('./pages/public/Home'));
const Courses = L(() => import('./pages/public/Courses'));
const CourseDetail = L(() => import('./pages/public/CourseDetail'));
const Apply = L(() => import('./pages/public/Apply'));
const Track = L(() => import('./pages/public/Track'));
const Verify = L(() => import('./pages/public/Verify'));
const Contact = L(() => import('./pages/public/Contact'));
const Careers = L(() => import('./pages/public/Careers'));
// Auth
const Login = L(() => import('./pages/auth/Login'));
const Forgot = L(() => import('./pages/auth/Forgot'));
const Reset = L(() => import('./pages/auth/Reset'));
const ChangePassword = L(() => import('./pages/auth/ChangePassword'));
const MfaSetup = L(() => import('./pages/auth/MfaSetup'));
const Security = L(() => import('./pages/auth/Security'));
// Staff
const Dashboard = L(() => import('./pages/staff/Dashboard'));
const Leads = L(() => import('./pages/staff/Leads'));
const LeadDetail = L(() => import('./pages/staff/LeadDetail'));
const FollowUps = L(() => import('./pages/staff/FollowUps'));
const Applications = L(() => import('./pages/staff/Applications'));
const ApplicationDetail = L(() => import('./pages/staff/ApplicationDetail'));
const Students = L(() => import('./pages/staff/Students'));
const StudentNew = L(() => import('./pages/staff/StudentNew'));
const StudentProfile = L(() => import('./pages/staff/StudentProfile'));
const Documents = L(() => import('./pages/staff/Documents'));
const Finance = L(() => import('./pages/staff/Finance'));
const Courses2 = L(() => import('./pages/staff/AcademicCourses'));
const Batches = L(() => import('./pages/staff/Batches'));
const BatchDetail = L(() => import('./pages/staff/BatchDetail'));
const Timetable = L(() => import('./pages/staff/Timetable'));
const CheckIn = L(() => import('./pages/staff/CheckIn'));
const AttendanceReport = L(() => import('./pages/staff/AttendanceReport'));
const LessonPlans = L(() => import('./pages/staff/LessonPlans'));
const DailyUpdate = L(() => import('./pages/staff/DailyUpdate'));
const Practicals = L(() => import('./pages/staff/Practicals'));
const Assignments = L(() => import('./pages/staff/Assignments'));
const Recordings = L(() => import('./pages/staff/Recordings'));
const Remarks = L(() => import('./pages/staff/Remarks'));
const InternalMarks = L(() => import('./pages/staff/InternalMarks'));
const TeachingReport = L(() => import('./pages/staff/TeachingReport'));
const Administration = L(() => import('./pages/staff/Administration'));
const Sales = L(() => import('./pages/staff/Sales'));
const FinanceDesk = L(() => import('./pages/staff/FinanceDesk'));
const HR = L(() => import('./pages/staff/HR'));
const MyHr = L(() => import('./pages/staff/MyHr'));
const Recruitment = L(() => import('./pages/staff/Recruitment'));
const IdCardsReceipts = L(() => import('./pages/staff/IdCardsReceipts'));
const VerifyId = L(() => import('./pages/public/VerifyId'));
const Policies = L(() => import('./pages/staff/Policies'));
const Attendance = L(() => import('./pages/staff/Attendance'));
const Exams = L(() => import('./pages/staff/Exams'));
const ExamDetail = L(() => import('./pages/staff/ExamDetail'));
const QuestionBank = L(() => import('./pages/staff/QuestionBank'));
const Evaluation = L(() => import('./pages/staff/Evaluation'));
const Certificates = L(() => import('./pages/staff/Certificates'));
const Approvals = L(() => import('./pages/staff/Approvals'));
const WaInbox = L(() => import('./pages/staff/whatsapp/Inbox'));
const WaBroadcasts = L(() => import('./pages/staff/whatsapp/Broadcasts'));
const WaBroadcastEditor = L(() => import('./pages/staff/whatsapp/BroadcastEditor'));
const WaBroadcastDetail = L(() => import('./pages/staff/whatsapp/BroadcastDetail'));
const Reports = L(() => import('./pages/staff/Reports'));
const Users = L(() => import('./pages/staff/Users'));
const Settings = L(() => import('./pages/staff/Settings'));
const Audit = L(() => import('./pages/staff/Audit'));
// Student
const SHome = L(() => import('./pages/student/Home'));
const STimetable = L(() => import('./pages/student/Timetable'));
const SFees = L(() => import('./pages/student/Fees'));
const SExams = L(() => import('./pages/student/Exams'));
const STakeExam = L(() => import('./pages/student/TakeExam'));
const SResults = L(() => import('./pages/student/Results'));
const SLearning = L(() => import('./pages/student/Learning'));
const SProfile = L(() => import('./pages/student/Profile'));
const ParentHome = L(() => import('./pages/parent/ParentHome'));

function RequireAuth({ children, student, parent, perm, anyPortal }: { children: ReactNode; student?: boolean; parent?: boolean; perm?: string[]; anyPortal?: boolean }) {
  const { user, can, ready } = useAuth();
  const loc = useLocation();
  if (!ready) return <div className="flex min-h-screen items-center justify-center"><Spinner className="h-6 w-6" /></div>;
  if (!user) return <Navigate to={student ? '/student/login' : '/login'} state={{ from: loc.pathname + loc.search }} replace />;
  // Forced password change, then mandatory MFA enrolment, before anything else (the API enforces the same).
  const step = pendingStep(user);
  if (step && loc.pathname !== step) return <Navigate to={step} replace />;
  if (anyPortal) return <>{children}</>;
  // Parents (guardian accounts) only ever see the parent portal.
  const isParent = user.roles.includes('parent') && user.roles.length === 1;
  if (parent && !isParent) return <Navigate to="/staff" replace />;
  if (!parent && isParent) return <Navigate to="/parent" replace />;
  if (parent) return <>{children}</>;
  const isStudent = user.roles.includes('student') && user.roles.length === 1;
  if (student && !isStudent) return <Navigate to="/staff" replace />;
  if (!student && isStudent) return <Navigate to="/student" replace />;
  if (perm && !can(...perm)) return <Forbidden />;
  return <>{children}</>;
}

const P = (perm: string[], el: ReactNode) => <RequireAuth perm={perm}>{el}</RequireAuth>;

export default function App() {
  return (
    <Suspense fallback={<PageLoader />}>
      <Routes>
        <Route element={<PublicLayout />}>
          <Route index element={<Home />} />
          <Route path="courses" element={<Courses />} />
          <Route path="courses/:slug" element={<CourseDetail />} />
          <Route path="apply" element={<Apply />} />
          <Route path="careers" element={<Careers />} />
          <Route path="track" element={<Track />} />
          <Route path="verify" element={<Verify />} />
          <Route path="verify/id/:token" element={<VerifyId />} />
          <Route path="contact" element={<Contact />} />
        </Route>
        <Route path="login" element={<Login portal="staff" />} />
        <Route path="student/login" element={<Login portal="student" />} />
        <Route path="forgot-password" element={<Forgot />} />
        <Route path="reset-password" element={<Reset />} />
        <Route path="change-password" element={<RequireAuth anyPortal><ChangePassword /></RequireAuth>} />
        <Route path="mfa-setup" element={<RequireAuth anyPortal><MfaSetup /></RequireAuth>} />
        <Route path="security" element={<RequireAuth anyPortal><Security /></RequireAuth>} />

        <Route path="staff" element={<RequireAuth><StaffLayout /></RequireAuth>}>
          <Route index element={<Navigate to="dashboard" replace />} />
          <Route path="dashboard" element={<Dashboard />} />
          <Route path="leads" element={P(['leads:read'], <Leads />)} />
          <Route path="leads/:id" element={P(['leads:read'], <LeadDetail />)} />
          <Route path="follow-ups" element={P(['leads:read'], <FollowUps />)} />
          <Route path="sales" element={P(['leads:read'], <Sales />)} />
          <Route path="applications" element={P(['leads:read', 'students:manage'], <Applications />)} />
          <Route path="applications/:id" element={P(['leads:read', 'students:manage'], <ApplicationDetail />)} />
          <Route path="students" element={P(['students:read', 'students:read_batch', 'students:read_own'], <Students />)} />
          <Route path="students/new" element={P(['students:manage'], <StudentNew />)} />
          <Route path="students/:id" element={P(['students:read', 'students:read_batch', 'students:read_own'], <StudentProfile />)} />
          <Route path="documents" element={P(['documents:verify'], <Documents />)} />
          <Route path="finance-desk" element={P(['finance:read'], <FinanceDesk />)} />
          <Route path="finance/*" element={P(['finance:read'], <Finance />)} />
          <Route path="courses" element={P(['academics:read', 'masters:manage'], <Courses2 />)} />
          <Route path="batches" element={P(['academics:read'], <Batches />)} />
          <Route path="batches/:id" element={P(['academics:read', 'students:read'], <BatchDetail />)} />
          <Route path="timetable" element={P(['academics:read', 'attendance:mark'], <Timetable />)} />
          <Route path="check-in" element={<CheckIn />} />
          <Route path="my-hr" element={<MyHr />} />
          <Route path="policies" element={<Policies />} />
          <Route path="policies/:slug" element={<Policies />} />
          <Route path="hr" element={P(['hr:read', 'hr:manage', 'payroll:read', 'payroll:manage'], <HR />)} />
          <Route path="recruitment" element={P(['hr:read', 'hr:manage'], <Recruitment />)} />
          <Route path="id-cards" element={P(['students:manage', 'hr:manage', 'finance:read'], <IdCardsReceipts />)} />
          <Route path="attendance-report" element={P(['academics:read', 'attendance:mark'], <AttendanceReport />)} />
          <Route path="lesson-plans" element={P(['academics:read', 'attendance:mark'], <LessonPlans />)} />
          <Route path="daily-update" element={P(['academics:read', 'attendance:mark', 'academics:manage'], <DailyUpdate />)} />
          <Route path="practicals" element={P(['academics:read', 'attendance:mark'], <Practicals />)} />
          <Route path="assignments" element={P(['academics:read', 'materials:manage'], <Assignments />)} />
          <Route path="recordings" element={P(['academics:read', 'attendance:mark'], <Recordings />)} />
          <Route path="remarks" element={P(['attendance:mark', 'academics:manage'], <Remarks />)} />
          <Route path="internal-marks" element={P(['academics:read', 'attendance:mark'], <InternalMarks />)} />
          <Route path="teaching-report" element={P(['academics:read'], <TeachingReport />)} />
          <Route path="attendance/:sessionId" element={P(['attendance:mark'], <Attendance />)} />
          <Route path="exams" element={P(['exams:read'], <Exams />)} />
          <Route path="exams/:id" element={P(['exams:read'], <ExamDetail />)} />
          <Route path="question-bank" element={P(['exams:read'], <QuestionBank />)} />
          <Route path="evaluation" element={P(['exams:manage'], <Evaluation />)} />
          <Route path="certificates" element={P(['exams:read'], <Certificates />)} />
          <Route path="approvals" element={<Approvals />} />
          <Route path="approvals/:id" element={<Approvals />} />
          <Route path="whatsapp" element={P(['whatsapp:send'], <WaInbox />)} />
          <Route path="whatsapp/broadcasts" element={P(['whatsapp:broadcast'], <WaBroadcasts />)} />
          <Route path="whatsapp/broadcasts/new" element={P(['whatsapp:broadcast'], <WaBroadcastEditor />)} />
          <Route path="whatsapp/broadcasts/:id" element={P(['whatsapp:broadcast'], <WaBroadcastDetail />)} />
          <Route path="whatsapp/broadcasts/:id/edit" element={P(['whatsapp:broadcast'], <WaBroadcastEditor />)} />
          <Route path="reports" element={P(['reports:read'], <Reports />)} />
          <Route path="administration" element={P(['users:manage', 'academics:manage', 'audit:read'], <Administration />)} />
          <Route path="users" element={P(['users:read'], <Users />)} />
          <Route path="settings/*" element={P(['settings:manage', 'masters:manage', 'notifications:manage', 'chatbot:manage'], <Settings />)} />
          <Route path="audit" element={P(['audit:read'], <Audit />)} />
          <Route path="*" element={<NotFound />} />
        </Route>

        <Route path="student" element={<RequireAuth student><StudentLayout /></RequireAuth>}>
          <Route index element={<SHome />} />
          <Route path="timetable" element={<STimetable />} />
          <Route path="fees" element={<SFees />} />
          <Route path="exams" element={<SExams />} />
          <Route path="results" element={<SResults />} />
          <Route path="learning" element={<SLearning />} />
          <Route path="profile" element={<SProfile />} />
        </Route>
        <Route path="student/exam/:id" element={<RequireAuth student><STakeExam /></RequireAuth>} />
        <Route path="parent" element={<RequireAuth parent><ParentHome /></RequireAuth>} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </Suspense>
  );
}
