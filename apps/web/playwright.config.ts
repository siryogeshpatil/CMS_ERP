import os from 'node:os';
import path from 'node:path';
import { defineConfig } from '@playwright/test';
import { E2E } from './e2e/fixtures';

// End-to-end tests run the real API against a throwaway database (ucmaqs_e2e)
// and the production build of the web app. Needs PGSUPER_URL (a PostgreSQL superuser URL).
const API_PORT = 4200;
const WEB_PORT = 3200;
export const OUTBOX = path.join(os.tmpdir(), 'ucmaqs-e2e-outbox');
/** The admin's TOTP secret, handed from the admin story to the stories that run after it. */
export const MFA_FILE = path.join(os.tmpdir(), 'ucmaqs-e2e-mfa.txt');
const db = (role: string) => `postgres://ucmaqs_${role}:ucmaqs_${role}_dev@localhost:5432/ucmaqs_e2e`;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  reporter: [['list']],
  projects: [
    { name: 'admin', testMatch: 'admin.spec.ts' },
    { name: 'academics', testMatch: 'academics.spec.ts', dependencies: ['admin'] },
    { name: 'students', testMatch: 'students.spec.ts', dependencies: ['academics'] },
    { name: 'admissions', testMatch: 'admissions.spec.ts', dependencies: ['students'] },
    { name: 'attendance', testMatch: 'attendance.spec.ts', dependencies: ['admissions'] },
    { name: 'exams', testMatch: 'exams.spec.ts', dependencies: ['attendance'] },
    { name: 'portal', testMatch: 'portal.spec.ts', dependencies: ['exams'] },
    { name: 'assignments', testMatch: 'assignments.spec.ts', dependencies: ['portal'] },
    { name: 'exam-schedule', testMatch: 'exam-schedule.spec.ts', dependencies: ['assignments'] },
    { name: 'online-exams', testMatch: 'online-exams.spec.ts', dependencies: ['exam-schedule'] },
    { name: 'feedback', testMatch: 'feedback.spec.ts', dependencies: ['online-exams'] },
    { name: 'notifications', testMatch: 'notifications.spec.ts', dependencies: ['feedback'] },
    { name: 'grievances', testMatch: 'grievances.spec.ts', dependencies: ['notifications'] },
    { name: 'fees', testMatch: 'fees.spec.ts', dependencies: ['grievances'] },
    { name: 'late-fees', testMatch: 'late-fees.spec.ts', dependencies: ['fees'] },
    { name: 'library', testMatch: 'library.spec.ts', dependencies: ['late-fees'] },
    { name: 'placements', testMatch: 'placements.spec.ts', dependencies: ['library'] },
    { name: 'hr', testMatch: 'hr.spec.ts', dependencies: ['placements'] },
    { name: 'alumni', testMatch: 'alumni.spec.ts', dependencies: ['hr'] },
    { name: 'attainment', testMatch: 'attainment.spec.ts', dependencies: ['alumni'] },
    { name: 'accreditation', testMatch: 'accreditation.spec.ts', dependencies: ['attainment'] },
    { name: 'early-warning', testMatch: 'early-warning.spec.ts', dependencies: ['accreditation'] },
    { name: 'reports', testMatch: 'reports.spec.ts', dependencies: ['early-warning'] },
    { name: 'notify-channels', testMatch: 'notify-channels.spec.ts', dependencies: ['reports'] },
    { name: 'workflows', testMatch: 'workflows.spec.ts', dependencies: ['notify-channels'] },
    { name: 'imports', testMatch: 'imports.spec.ts', dependencies: ['workflows'] },
    { name: 'privacy', testMatch: 'privacy.spec.ts', dependencies: ['imports'] },
    { name: 'online-payments', testMatch: 'online-payments.spec.ts', dependencies: ['privacy'] },
    { name: 'revaluation', testMatch: 'revaluation.spec.ts', dependencies: ['online-payments'] },
    { name: 'reexams', testMatch: 'reexams.spec.ts', dependencies: ['revaluation'] },
    { name: 'exam-fees', testMatch: 'exam-fees.spec.ts', dependencies: ['reexams'] },
    { name: 'reexam-sessions', testMatch: 'reexam-sessions.spec.ts', dependencies: ['exam-fees'] },
    { name: 'admission-documents', testMatch: 'admission-documents.spec.ts', dependencies: ['reexam-sessions'] },
    { name: 'electives', testMatch: 'electives.spec.ts', dependencies: ['admission-documents'] },
    { name: 'transfers', testMatch: 'transfers.spec.ts', dependencies: ['electives'] },
    { name: 'student-documents', testMatch: 'student-documents.spec.ts', dependencies: ['transfers'] },
    { name: 'saved-reports', testMatch: 'saved-reports.spec.ts', dependencies: ['student-documents'] },
    { name: 'grade-cards', testMatch: 'grade-cards.spec.ts', dependencies: ['saved-reports'] },
    { name: 'accreditation-fill', testMatch: 'accreditation-fill.spec.ts', dependencies: ['grade-cards'] },
    { name: 'teaching-plans', testMatch: 'teaching-plans.spec.ts', dependencies: ['accreditation-fill'] },
    { name: 'fee-claims', testMatch: 'fee-claims.spec.ts', dependencies: ['teaching-plans'] },
    { name: 'contact-corrections', testMatch: 'contact-corrections.spec.ts', dependencies: ['fee-claims'] },
    { name: 'retention', testMatch: 'retention.spec.ts', dependencies: ['contact-corrections'] },
    { name: 'staff-attendance', testMatch: 'staff-attendance.spec.ts', dependencies: ['retention'] },
    { name: 'payroll', testMatch: 'payroll.spec.ts', dependencies: ['staff-attendance'] },
    { name: 'whatsapp-languages', testMatch: 'whatsapp-languages.spec.ts', dependencies: ['payroll'] },
    { name: 'payroll-filings', testMatch: 'payroll-filings.spec.ts', dependencies: ['whatsapp-languages'] },
    { name: 'income-tax', testMatch: 'income-tax.spec.ts', dependencies: ['payroll-filings'] },
    { name: 'leave-year-end', testMatch: 'leave-year-end.spec.ts', dependencies: ['income-tax'] },
    { name: 'staff-documents', testMatch: 'staff-documents.spec.ts', dependencies: ['leave-year-end'] },
    { name: 'waiting-reminders', testMatch: 'waiting-reminders.spec.ts', dependencies: ['staff-documents'] },
    { name: 'salary-arrears', testMatch: 'salary-arrears.spec.ts', dependencies: ['waiting-reminders'] },
    { name: 'scheduled-announcements', testMatch: 'scheduled-announcements.spec.ts', dependencies: ['salary-arrears'] },
    { name: 'elective-waitlist', testMatch: 'elective-waitlist.spec.ts', dependencies: ['scheduled-announcements'] },
    { name: 'claim-recovery', testMatch: 'claim-recovery.spec.ts', dependencies: ['elective-waitlist'] },
    { name: 'salary-recovery', testMatch: 'salary-recovery.spec.ts', dependencies: ['claim-recovery'] },
    { name: 'elective-minimums', testMatch: 'elective-minimums.spec.ts', dependencies: ['salary-recovery'] },
    { name: 'plan-copy', testMatch: 'plan-copy.spec.ts', dependencies: ['elective-minimums'] },
    { name: 'student-flags', testMatch: 'student-flags.spec.ts', dependencies: ['plan-copy'] },
    { name: 'mentoring', testMatch: 'mentoring.spec.ts', dependencies: ['student-flags'] },
    { name: 'newsletters', testMatch: 'newsletters.spec.ts', dependencies: ['mentoring'] },
    { name: 'online-gifts', testMatch: 'online-gifts.spec.ts', dependencies: ['newsletters'] },
    { name: 'placement-sessions', testMatch: 'placement-sessions.spec.ts', dependencies: ['online-gifts'] },
    { name: 'category-approvals', testMatch: 'category-approvals.spec.ts', dependencies: ['placement-sessions'] },
    { name: 'announcement-files', testMatch: 'announcement-files.spec.ts', dependencies: ['category-approvals'] },
    { name: 'document-expiry', testMatch: 'document-expiry.spec.ts', dependencies: ['announcement-files'] },
    { name: 'document-reminders', testMatch: 'document-reminders.spec.ts', dependencies: ['document-expiry'] },
    { name: 'student-certificates', testMatch: 'student-certificates.spec.ts', dependencies: ['document-reminders'] },
    { name: 'certificate-verification', testMatch: 'certificate-verification.spec.ts', dependencies: ['student-certificates'] },
    { name: 'grade-card-verification', testMatch: 'grade-card-verification.spec.ts', dependencies: ['certificate-verification'] },
    { name: 'receipt-verification', testMatch: 'receipt-verification.spec.ts', dependencies: ['grade-card-verification'] },
    { name: 'ticket-donation-verification', testMatch: 'ticket-donation-verification.spec.ts', dependencies: ['receipt-verification'] },
    { name: 'hall-ticket-photo', testMatch: 'hall-ticket-photo.spec.ts', dependencies: ['ticket-donation-verification'] },
    { name: 'identity-cards', testMatch: 'identity-cards.spec.ts', dependencies: ['hall-ticket-photo'] },
    { name: 'library-labels', testMatch: 'library-labels.spec.ts', dependencies: ['identity-cards'] },
  ],
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    channel: process.env.PW_CHANNEL ?? 'chrome',
    trace: 'retain-on-failure',
  },
  webServer: [
    {
      command: 'node e2e/prepare-db.mts && node ../api/dist/main.js',
      url: `http://localhost:${API_PORT}/api/v1/health`,
      env: {
        DATABASE_URL: db('app'),
        DATABASE_OWNER_URL: db('owner'),
        FIELD_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
        COOKIE_SECURE: 'false',
        PORT: String(API_PORT),
        WEB_BASE_URL: `http://localhost:${WEB_PORT}`,
        MAIL_OUTBOX_DIR: OUTBOX,
        FILE_STORAGE_DIR: path.join(os.tmpdir(), 'ucmaqs-e2e-files'),
        // The stories sign in far more often than a person would; keep the limiter on but roomier.
        // On a fast CI runner the stories reached 60 sign-ins a minute for the admin, and the next
        // sign-in was refused (seen in the exam fee stories), so allow more.
        AUTH_RATE_LIMIT_PER_MINUTE: '300',
        PGSUPER_URL: process.env.PGSUPER_URL ?? 'postgres://postgres@localhost:5432/postgres',
        SEED_ADMIN_EMAIL: E2E.admin.email,
        SEED_ADMIN_PASSWORD: E2E.admin.password,
        // The pretend gateway page stands in for the real one.
        PAYMENT_GATEWAY: 'dev',
      },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      // Rewrites are fixed at build time, so the app is built with API_URL pointing at the test API.
      command: `next build && next start -p ${WEB_PORT}`,
      url: `http://localhost:${WEB_PORT}/login`,
      env: { API_URL: `http://localhost:${API_PORT}`, NEXT_TELEMETRY_DISABLED: '1' },
      reuseExistingServer: false,
      timeout: 240_000,
    },
  ],
});
