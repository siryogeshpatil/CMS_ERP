'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { cn } from '@/lib/cn';
import { useSession } from '@/lib/session';
import { Bell } from './notifications';
import { Alert } from './ui';

interface NavItem {
  href: string;
  label: string;
  /** Shown when the user holds any of these. */
  permission?: string | string[];
}

const sections: { title: string; items: NavItem[] }[] = [
  {
    title: 'Overview',
    items: [
      { href: '/', label: 'Dashboard' },
      { href: '/approvals', label: 'Approvals' },
      { href: '/stand-ins', label: 'Stand-ins' },
      { href: '/requests', label: 'Requests' },
      {
        href: '/reports',
        label: 'Reports',
        permission: ['stu.student.view', 'stu.student.manage', 'att.report.view', 'fin.report.view', 'exm.result.view', 'exm.result.publish', 'ews.flag.view', 'ews.flag.manage', 'lib.report.view', 'lib.circulation.manage'],
      },
      {
        href: '/import-history',
        label: 'Excel imports',
        permission: ['exm.marks.enter_own', 'exm.marks.enter_any', 'qbk.question.manage_own', 'qbk.question.manage_any', 'stu.student.manage', 'hrm.staff.manage', 'acad.programme.manage', 'fbk.form.manage', 'att.mark.own', 'att.mark.any', 'exm.result.compute', 'fin.config.manage', 'alu.alumni.manage', 'imp.history.view'],
      },
    ],
  },
  {
    title: 'Organisation',
    items: [
      { href: '/groups', label: 'Groups', permission: 'org.group.view' },
      { href: '/institutions', label: 'Institutions', permission: 'org.institution.view' },
      { href: '/campuses', label: 'Campuses', permission: 'org.campus.view' },
      { href: '/departments', label: 'Departments', permission: 'org.department.view' },
      { href: '/universities', label: 'Universities and boards', permission: 'org.authority.view' },
      { href: '/affiliations', label: 'Affiliations', permission: 'org.affiliation.view' },
    ],
  },
  {
    title: 'Academics',
    items: [
      { href: '/regulations', label: 'Regulations', permission: 'acad.regulation.view' },
      { href: '/programme-categories', label: 'Programme categories', permission: 'acad.programme.view' },
      { href: '/programmes', label: 'Programmes', permission: 'acad.programme.view' },
      { href: '/subjects', label: 'Subjects', permission: 'acad.subject.view' },
      { href: '/academic-years', label: 'Academic calendar', permission: 'acad.calendar.view' },
    ],
  },
  {
    title: 'Students',
    items: [
      { href: '/students', label: 'Students', permission: 'stu.student.view' },
      { href: '/batches', label: 'Batches', permission: 'acad.programme.view' },
      { href: '/electives', label: 'Electives', permission: 'stu.student.view' },
      { href: '/transfers', label: 'Transfers', permission: 'stu.student.view' },
      { href: '/document-types', label: 'Document types', permission: 'stu.student.view' },
      { href: '/certificate-templates', label: 'Certificate templates', permission: 'stu.student.view' },
      { href: '/reservation-categories', label: 'Reservation categories', permission: 'stu.student.view' },
      { href: '/early-warning', label: 'Early warning', permission: ['ews.flag.view', 'ews.flag.manage', 'ews.flag.own', 'ews.rule.manage'] },
      { href: '/mentors', label: 'Mentors', permission: 'ews.mentor.manage' },
      { href: '/warning-rules', label: 'Early-warning rules', permission: ['ews.rule.manage', 'ews.flag.view', 'ews.flag.manage'] },
    ],
  },
  {
    title: 'Admissions',
    items: [
      { href: '/admission-cycles', label: 'Admission cycles', permission: 'adm.cycle.view' },
    ],
  },
  {
    title: 'Teaching',
    items: [
      { href: '/lectures', label: 'Lectures', permission: ['tt.timetable.view', 'att.mark.own', 'att.mark.any'] },
      { href: '/timetable', label: 'Timetable', permission: 'tt.timetable.view' },
      { href: '/teaching-plans', label: 'Teaching plans', permission: ['tt.plan.own', 'tt.plan.approve'] },
      { href: '/attendance', label: 'Attendance', permission: 'att.report.view' },
      { href: '/attendance-corrections', label: 'Attendance corrections', permission: ['att.correction.request', 'att.correction.approve'] },
      { href: '/rooms', label: 'Rooms', permission: ['tt.room.manage', 'tt.timetable.manage'] },
      { href: '/attendance-statuses', label: 'Attendance statuses', permission: 'att.settings.manage' },
      { href: '/attendance-settings', label: 'Attendance settings', permission: 'att.settings.manage' },
    ],
  },
  {
    title: 'Exams',
    items: [
      { href: '/marks', label: 'Marks', permission: ['exm.marks.enter_own', 'exm.marks.enter_any', 'exm.marks.review', 'exm.marks.approve'] },
      { href: '/results', label: 'Results', permission: 'exm.result.view' },
      { href: '/revaluations', label: 'Revaluations', permission: 'exm.result.compute' },
      { href: '/reexams', label: 'Re-exams', permission: ['exm.result.compute', 'exm.marks.enter_any', 'exm.marks.enter_own'] },
      { href: '/question-bank', label: 'Question bank', permission: ['qbk.question.view', 'qbk.question.manage_own', 'qbk.question.manage_any'] },
      { href: '/exam-sessions', label: 'Exam sessions', permission: 'exm.schedule.manage' },
      { href: '/online-exams', label: 'Online exams', permission: ['exm.scheme.view', 'exm.marks.enter_own', 'exm.marks.enter_any'] },
      { href: '/assignments', label: 'Assignments', permission: ['asg.assignment.view', 'asg.assignment.manage_own', 'asg.assignment.manage_any'] },
      { href: '/assessment-schemes', label: 'Assessment schemes', permission: 'exm.scheme.view' },
      { href: '/exam-types', label: 'Exam types', permission: 'exm.config.manage' },
      { href: '/exam-settings', label: 'Exam settings', permission: 'exm.config.manage' },
    ],
  },
  {
    title: 'Finance',
    items: [
      { href: '/fee-invoices', label: 'Invoices', permission: 'fin.invoice.view' },
      { href: '/online-payments', label: 'Online payments', permission: 'fin.invoice.view' },
      { href: '/fee-approvals', label: 'Fee approvals', permission: ['fin.concession.approve', 'fin.refund.approve'] },
      { href: '/fee-report', label: 'Fee report', permission: 'fin.report.view' },
      { href: '/fee-claims', label: 'Government reimbursements', permission: ['fin.claim.manage', 'fin.invoice.view', 'fin.report.view'] },
      { href: '/fee-structures', label: 'Fee structures', permission: ['fin.config.manage', 'fin.invoice.view'] },
      { href: '/fee-schemes', label: 'Scholarships and discounts', permission: ['fin.config.manage', 'fin.invoice.view'] },
      { href: '/fee-heads', label: 'Fee heads', permission: 'fin.config.manage' },
    ],
  },
  {
    title: 'Library',
    items: [
      { href: '/library-desk', label: 'Circulation desk', permission: 'lib.circulation.manage' },
      { href: '/library-catalogue', label: 'Catalogue', permission: ['lib.catalogue.view', 'lib.catalogue.manage', 'lib.circulation.manage'] },
      { href: '/library-serials', label: 'Journal subscriptions', permission: ['lib.catalogue.view', 'lib.catalogue.manage', 'lib.report.view'] },
      { href: '/library-orders', label: 'Purchase orders', permission: ['lib.catalogue.view', 'lib.catalogue.manage', 'lib.report.view'] },
      { href: '/library-loans', label: 'Loans', permission: ['lib.circulation.manage', 'lib.report.view'] },
      { href: '/library-ill', label: 'Inter-library loans', permission: ['lib.circulation.manage', 'lib.report.view'] },
      { href: '/library-fines', label: 'Library fines', permission: ['lib.fine.collect', 'lib.fine.waive', 'lib.circulation.manage', 'lib.report.view'] },
      { href: '/library-report', label: 'Library report', permission: 'lib.report.view' },
      { href: '/library-settings', label: 'Library settings', permission: ['lib.config.manage', 'lib.circulation.manage'] },
    ],
  },
  {
    title: 'Staff',
    items: [
      { href: '/staff', label: 'Staff', permission: ['hrm.staff.view', 'hrm.staff.manage'] },
      { href: '/leave-requests', label: 'Leave requests', permission: ['hrm.leave.approve', 'hrm.staff.view', 'hrm.staff.manage'] },
      { href: '/staff-attendance', label: 'Staff attendance', permission: ['hrm.attendance.mark', 'hrm.staff.view', 'hrm.staff.manage'] },
      { href: '/payroll', label: 'Payroll', permission: ['pay.payroll.manage'] },
      { href: '/appraisals', label: 'Appraisals', permission: ['hrm.appraisal.review', 'hrm.staff.manage', 'hrm.staff.view'] },
      { href: '/workload', label: 'Teaching workload', permission: 'hrm.report.view' },
      { href: '/hr-report', label: 'HR report', permission: 'hrm.report.view' },
      { href: '/leave-types', label: 'Leave types and rules', permission: 'hrm.staff.manage' },
    ],
  },
  {
    title: 'Placements',
    items: [
      { href: '/placement-drives', label: 'Drives', permission: ['plc.drive.view', 'plc.drive.manage', 'plc.selection.manage'] },
      { href: '/placement-employers', label: 'Employers', permission: ['plc.drive.view', 'plc.drive.manage', 'plc.selection.manage'] },
      { href: '/placement-sessions', label: 'Talks and training', permission: ['plc.drive.view', 'plc.drive.manage', 'plc.selection.manage'] },
      { href: '/placement-internships', label: 'Internships', permission: ['plc.drive.view', 'plc.drive.manage', 'plc.selection.manage'] },
      { href: '/placement-report', label: 'Placement report', permission: 'plc.report.view' },
      { href: '/placement-settings', label: 'Placement settings', permission: 'plc.drive.manage' },
    ],
  },
  {
    title: 'Quality',
    items: [
      { href: '/co-attainment', label: 'CO attainment', permission: ['obe.attainment.view', 'obe.mapping.manage', 'obe.settings.manage'] },
      { href: '/po-attainment', label: 'PO attainment', permission: ['obe.attainment.view', 'obe.mapping.manage', 'obe.settings.manage'] },
      { href: '/attainment-rules', label: 'Attainment rules', permission: ['obe.attainment.view', 'obe.settings.manage'] },
      { href: '/accreditation-data', label: 'Accreditation data', permission: ['qa.data.view', 'qa.data.manage', 'qa.data.verify'] },
      { href: '/accreditation-evidence', label: 'Evidence', permission: ['qa.data.view', 'qa.data.manage', 'qa.data.verify'] },
      { href: '/iqac', label: 'IQAC meetings', permission: ['qa.data.view', 'qa.data.manage', 'qa.data.verify'] },
      { href: '/academic-audits', label: 'Academic audits', permission: ['qa.data.view', 'qa.data.manage', 'qa.data.verify'] },
      { href: '/peer-visits', label: 'Peer-team visits', permission: ['qa.data.view', 'qa.data.manage', 'qa.data.verify'] },
      { href: '/accreditation-frameworks', label: 'Frameworks', permission: ['qa.framework.manage', 'qa.data.view', 'qa.data.manage', 'qa.data.verify'] },
    ],
  },
  {
    title: 'Alumni',
    items: [
      { href: '/alumni-records', label: 'Alumni', permission: ['alu.alumni.view', 'alu.alumni.manage', 'alu.event.manage', 'alu.contribution.manage'] },
      { href: '/graduates', label: 'Convert graduates', permission: 'alu.alumni.manage' },
      { href: '/alumni-events', label: 'Alumni events', permission: ['alu.alumni.view', 'alu.alumni.manage', 'alu.event.manage', 'alu.contribution.manage'] },
      { href: '/alumni-chapters', label: 'Chapters', permission: ['alu.alumni.view', 'alu.alumni.manage', 'alu.event.manage', 'alu.contribution.manage'] },
      { href: '/alumni-mentoring', label: 'Mentoring', permission: ['alu.alumni.view', 'alu.alumni.manage', 'alu.event.manage', 'alu.contribution.manage'] },
      { href: '/alumni-newsletters', label: 'Newsletters', permission: ['alu.alumni.view', 'alu.alumni.manage', 'alu.event.manage', 'alu.contribution.manage'] },
      { href: '/alumni-contributions', label: 'Contributions', permission: ['alu.alumni.view', 'alu.alumni.manage', 'alu.event.manage', 'alu.contribution.manage'] },
      { href: '/alumni-report', label: 'Alumni report', permission: 'alu.alumni.view' },
    ],
  },
  {
    title: 'Communication',
    items: [
      { href: '/announcements', label: 'Announcements', permission: 'ntf.announcement.manage' },
      { href: '/notification-templates', label: 'Message templates', permission: 'ntf.template.manage' },
      { href: '/delivery-log', label: 'Message log', permission: ['ntf.delivery.view', 'ntf.delivery.manage'] },
      { href: '/workflows', label: 'Approval workflows', permission: 'wfl.workflow.manage' },
      { href: '/request-types', label: 'Request types', permission: 'wfl.workflow.manage' },
      { href: '/grievances', label: 'Grievances', permission: ['grv.grievance.view', 'grv.grievance.handle'] },
      { href: '/grievance-report', label: 'Grievance report', permission: ['grv.grievance.view', 'grv.grievance.handle'] },
      { href: '/grievance-categories', label: 'Grievance categories', permission: 'grv.category.manage' },
    ],
  },
  {
    title: 'Privacy',
    items: [
      { href: '/privacy-requests', label: 'Privacy requests', permission: ['prv.request.handle', 'prv.record.view'] },
      { href: '/privacy-breaches', label: 'Data breaches', permission: ['prv.breach.manage', 'prv.record.view'] },
      { href: '/privacy-settings', label: 'Privacy contact', permission: ['prv.request.handle', 'prv.record.view'] },
      { href: '/retention', label: 'Data retention', permission: ['prv.retention.manage', 'prv.record.view'] },
    ],
  },
  {
    title: 'Feedback',
    items: [
      { href: '/feedback', label: 'Feedback', permission: ['fbk.form.view', 'fbk.form.manage', 'fbk.report.view', 'fbk.report.own'] },
      { href: '/feedback-forms', label: 'Feedback forms', permission: ['fbk.form.view', 'fbk.form.manage'] },
      { href: '/feedback-comments', label: 'Feedback comments', permission: 'fbk.comment.moderate' },
      { href: '/feedback-settings', label: 'Feedback settings', permission: 'fbk.form.manage' },
    ],
  },
  {
    title: 'Access',
    items: [
      { href: '/users', label: 'Users', permission: 'iam.user.view' },
      { href: '/roles', label: 'Roles', permission: 'iam.role.view' },
      { href: '/audit', label: 'Audit log', permission: 'ops.audit.view' },
    ],
  },
  {
    title: 'Me',
    items: [
      { href: '/portal', label: 'My student portal', permission: 'portal.self.view' },
      { href: '/my-alumni', label: 'My alumni record', permission: 'alu.self.view' },
      { href: '/notifications', label: 'Notifications' },
      { href: '/my-hr', label: 'My HR' },
      { href: '/my-library', label: 'My library' },
      { href: '/my-exam-duties', label: 'My exam duties' },
      { href: '/account', label: 'Account security' },
    ],
  },
];

export function Shell({ children }: { children: React.ReactNode }) {
  const { me, can, signOut } = useSession();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const needsMfa = !me.user.mfaEnabled && me.permissions.some((p) => p.endsWith('.manage') || p === 'org.group.create');
  const router = useRouter();
  // Someone who is only a student or alumnus goes straight to the portal.
  const studentOnly = isStudentOnly(me);
  useEffect(() => {
    if (studentOnly && pathname !== '/account') router.replace('/portal');
  }, [studentOnly, pathname, router]);
  if (studentOnly && pathname !== '/account') return null;

  return (
    <div className="flex min-h-screen">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:bg-white focus:p-2">
        Skip to content
      </a>
      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-40 w-64 transform bg-navy text-white transition md:static md:translate-x-0',
          open ? 'translate-x-0' : '-translate-x-full',
        )}
      >
        <div className="px-6 py-5">
          <p className="text-lg font-semibold">UCMAQS</p>
          <p className="text-xs text-white/60">College management and quality</p>
        </div>
        <nav aria-label="Main" className="space-y-6 px-3 pb-6">
          {sections.map((s) => {
            const items = s.items.filter((i) => !i.permission || [i.permission].flat().some((p) => can(p)));
            if (!items.length) return null;
            return (
              <div key={s.title}>
                <p className="px-3 pb-1 text-xs uppercase tracking-wide text-white/50">{s.title}</p>
                {items.map((i) => {
                  const active = i.href === '/' ? pathname === '/' : pathname.startsWith(i.href);
                  return (
                    <Link
                      key={i.href}
                      href={i.href}
                      onClick={() => setOpen(false)}
                      aria-current={active ? 'page' : undefined}
                      className={cn(
                        'block rounded-md px-3 py-2 text-sm',
                        active ? 'bg-white/15 font-medium' : 'text-white/80 hover:bg-white/10',
                      )}
                    >
                      {i.label}
                    </Link>
                  );
                })}
              </div>
            );
          })}
        </nav>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between border-b border-line bg-white px-4 py-3 md:px-8">
          <button className="rounded-md border border-line px-3 py-1 text-sm md:hidden" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
            Menu
          </button>
          <div className="ml-auto flex items-center gap-4 text-sm">
            <Bell href="/notifications" className="text-ink" />
            <span className="text-muted">
              {me.user.displayName} <span className="hidden sm:inline">· {me.user.email}</span>
            </span>
            <button className="font-medium text-brand hover:underline" onClick={() => void signOut()}>
              Sign out
            </button>
          </div>
        </header>
        <main id="main" className="mx-auto w-full max-w-7xl flex-1 p-4 md:p-8">
          {needsMfa ? (
            <div className="mb-6">
              <Alert tone="warning">
                Your role needs two-step verification for administrative changes.{' '}
                <Link href="/account" className="font-medium underline">
                  Set it up now
                </Link>
                , then sign in again.
              </Alert>
            </div>
          ) : null}
          {children}
        </main>
      </div>
    </div>
  );
}

/**
 * Someone whose only roles are their own student or alumni portal access (the 'self' scope) has no
 * staff work to do.
 */
export const isStudentOnly = (me: { permissions: string[]; assignments: { scopeType: string }[] }) =>
  (me.permissions.includes('portal.self.view') || me.permissions.includes('alu.self.view')) && me.assignments.every((a) => a.scopeType === 'self');
