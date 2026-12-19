# UCMAQS

Unified College Management, Academic Quality & Administration System: one platform for many institutions, universities and course structures, with one academic record per student.

The design is in the SRS and architecture document reviewed on 17 Dec 2026. This repository has **Phase 1 (foundation)** complete, with the admin web app, **Phase 2 module 1 (programmes and regulations)** **Phase 2 module 2 (curriculum and academic calendar)** **Phase 2 module 3 (student records and enrolment)**, **Phase 2 module 4 (admissions)**, **module 5 (timetable and attendance, from SRS Phase 3)** and **module 6 (exams and results)** and **module 7 (student portal, first part)**.

## What works today

| Area | Status |
| --- | --- |
| Database foundation | PostgreSQL schemas `app`, `org`, `iam`, `ops`; UUIDv7 keys; optimistic-lock versions; plain SQL migrations with checksums |
| Tenant isolation | Row-level security on every tenant table, driven by a per-transaction context; the API role cannot bypass it |
| Audit log | Append-only, monthly partitions, SHA-256 hash chain with a verification endpoint; secrets are never logged |
| Sign-in | Argon2id passwords, httpOnly session cookies with idle and absolute expiry, CSRF header check, lockout after 5 failures, per-IP and per-email rate limits |
| MFA | TOTP enrolment and sign-in step; sensitive permissions require an MFA-verified session |
| Passwords | Reset by one-time link, change, invite-to-set-password; other sessions revoked on change |
| RBAC | 21 Phase 1 permissions, 20 system roles from SRS section 8, scoped assignments (platform, group, institution, campus, department), custom group roles, no self-grant and no privilege escalation |
| Org masters API | Groups, institutions, campuses, departments, universities and other awarding bodies, affiliations with overlap protection, expiry query and history |
| Admin web app | Next.js 16: sign-in with MFA, password reset and invite pages, dashboard, screens for every org master, users and invites, role assignment, custom roles, audit log, account security. Menus follow the user's permissions; the server still enforces every check |
| Programmes and regulations | Group-owned regulations per university with numbered versions whose rules (grade scale, passing, GPA, attendance, grace, ATKT, revaluation, completion) are validated data, plus a rule preview on sample marks. Institution-owned programmes, versions (structure, periods, duration, credits, batches), subjects and curriculum with electives. Publishing freezes a version in the database itself; only retiring is allowed afterwards |
| Curriculum and calendar | Syllabus units and topics with planned hours per subject. Programme outcomes (PO and PSO) and course outcomes with Bloom's level per programme version, and a CO–PO matrix (strength 1–3); outcomes freeze with the version. Academic years per institution (no overlapping active years), terms that can be tied to a programme period, and calendar events (holidays, exam and internal-assessment windows, registration, results) that must fall inside the year |
| Students and enrolment | One student record per person across the group, visible only to the college that created it and colleges where the person is enrolled; another college links the same person by entering their Aadhaar number. Aadhaar is validated (Verhoeff), stored AES-256-GCM encrypted with a keyed hash for de-duplication, shown only as the last 4 digits and kept out of the audit log. DPDP notice and consent recorded at creation (a guardian consents for under-18s), with withdrawal. Guardians, previous education with computed percentage, group-defined reservation categories. Batches and divisions with seat limits. Enrolment on a published programme version fixes the regulation version; statuses move only along allowed paths, with reasons required for detain, transfer and withdraw, and a status history |
| Admissions | Admission cycles per published programme version, with rules stored as validated data: the scores applicants give, eligibility minimums with per-category relaxations and an age range, and a weighted merit score (weights add to 100) with tie-breakers. Opening a cycle freezes its programme and rules. A seat matrix with an open pool and seats reserved per category. Applications from the office or a public form (no account: the applicant gets an application number and a private tracking link, rate-limited per IP), with DPDP notice and consent (guardian for under-18s) and encrypted Aadhaar. Verification works out eligibility at once with the reasons; once the cycle closes, a merit list ranks applicants and seat allotment fills open seats on merit, then reserved seats, then a waitlist, and can be re-run after declines. An accepted application becomes a student record (or links the person already on file in the group) and an enrolment. Every status change is kept in a history with reasons |
| Timetable and attendance | Rooms; teaching assignments (a teacher for a subject from the class curriculum, for a whole batch or a division, in a term); weekly timetable slots, and dated lectures generated from them with a Lecture ID each, skipping holidays and vacations on the calendar. The database refuses a teacher, a room or a class booked twice at the same time, in the template and on dated lectures. Lectures can be added, rescheduled, given to a substitute or cancelled with a reason; marking attendance completes a lecture and records the topic covered. Each group defines its attendance statuses (present, absent or excused); each institution sets how long marking stays open. After that, changes need a correction request approved by someone else. Subject, term and overall percentages and eligibility follow each student's regulation (minimum, condonation band, basis, whether excused leave counts). Defaulter lists, and shortage alerts emailed to the student and primary guardian below the minimum plus a set margin. Marks carry their source (manual today; QR, biometric and import are accepted by the API) |
| Local email | Without a mail server, invite and reset emails are written as text files to a local folder (development only; refused in production) |
| Exams and results | Each group defines its exam types (unit test, end-semester exam and so on), each counting towards a head the regulation has a passing rule for, such as internal or external. An assessment scheme per subject and academic year says how each head is worked out (sum, scaled, weighted, best n, average) and lists the exams with their maximum marks; it can be approved only when complete, and is then frozen. Teachers enter marks (present with marks, absent or exempt) for subjects they teach or evaluate; a sheet is submitted only when every student on the class list has an entry. Maker-checker approval: the person who entered marks can never review or approve them, and each institution chooses whether a reviewer step comes before approval. Sending marks back needs a reason, and every change to a mark is kept in its history. Results are computed per batch and period from approved marks and each student's regulation: per-head and aggregate passing, grace within the per-subject and per-period limits (least-needed first), grades and points from the grade scale, AB for absence, SGPA, CGPA across published periods, credits, backlogs and pass, ATKT or fail. Publishing needs MFA, freezes the results in the database and emails students; corrections are new, recorded revisions that supersede the published one. Detained students are not examined |
| Student portal | Staff with the permission give a student portal access from the student's page (the student's email must be on record): the account is created or linked and a link to set a password is emailed. A student's sign-in goes straight to a phone-first portal showing their details, today's classes and the weekly timetable, attendance by term and subject judged by their regulation, and published results with SGPA, CGPA and grades per subject. Their session carries no institution data at all: the database only gives them their own rows, through dedicated functions that check the record is theirs and their access is current. Access can be removed with a reason, which signs the student out and is audited |
| Assignments | A teacher sets an assignment for a class they teach: instructions, maximum marks, opening and due times, an optional late window with a percentage penalty, and whether students hand in a typed answer, files (chosen types and size limit), or both. Published assignments appear in the student portal; students upload files and hand in, and can replace their work until it is marked. Files are checked by their contents (not the name), stored outside the database under FILE_STORAGE_DIR with their SHA-256, and always downloaded as attachments. The teacher sees the whole class, downloads files, marks each piece of work with feedback (late penalty applied exactly) and returns the marks, which only then reach the student and can no longer change. Heads of department and principals can see assignments; every change is audited |
| Question bank and online exams | Questions per subject in ten types (single and multiple choice, true or false, fill in the blank, numerical, short and long answers, descriptive, case study, practical), with marks, negative marks, difficulty, Bloom level, unit, topic, course outcomes and an explanation. Exact duplicates are refused. Each institution chooses whether new questions need approval (by a head of department or the examination office) before use; a question students have seen is never edited, only replaced by a new version. An online exam belongs to an online component of an approved assessment scheme: a window, a time limit, attempts (best or last counts), a grace period, shuffling, and a paper of fixed questions and random draws that must add up to the component's marks. Students take it in the portal on a phone: a server-timed clock, answers saved as they go (and kept on the device while offline), a question palette with marking for review, and a receipt. Attempts still open when time runs out are submitted with what was saved. Objective answers are marked exactly; the teacher marks written answers with feedback, releases results, and sends each student's counted score into the mark sheet, which then follows the usual approval. Leaving the exam page and changes of network or sign-in are logged for the teacher. Every change is audited |
| Student feedback | Forms for lectures, subjects, teachers, courses and the institution, built from rating (on a chosen scale), single and multiple choice, yes or no, and short or long text questions, with a preview. A published form is locked; changing it starts a new version, and feedback already sent keeps its version. Each institution can choose a lecture form that opens automatically when a teacher completes a lecture, for a set number of hours, to the students not marked absent (or the whole class). Staff can also send a form to a class, about a subject and its teacher. Each student answers once, from the student portal. Confidential answers are stored with a random id and only the date, with no link to the student, and staff never read individual answers: the database returns only aggregates, and hides them until the form's minimum number and share of answers is reached. Lectures with too few answers still count in combined results for a subject and teacher. Written comments reach teachers only after a moderator approves them. Teachers see results about their own teaching; heads of department, principals and IQAC see their scope. Forms, versions, settings, sent feedback and moderation are audited; answers are not, so the log cannot identify who answered |
| Notifications and announcements | Every user, staff or student, has a private inbox behind a bell with an unread count. The database itself writes notifications when an online exam is published or its results released, an assignment is set or marked work returned, feedback opens for a student, or results are published; each links to the page it is about, and one event notifies a person once. Announcements go to the students of an institution or one batch, to staff (everyone with a role reaching the institution), or to both; publishing puts them in each inbox, withdrawing takes them back, and the sender sees how many received and read one. Inboxes are protected by row-level security so a user reads and marks only their own; announcements are audited |
| Grievances | Each institution configures categories with a first handler, an escalation contact, the hours within which a decision is due and the days a student may reopen it. Students raise grievances from the portal, optionally confidential, and follow every update. Staff take them up, reply, write staff-only notes, assign them to anyone who can handle grievances there, and resolve or reject them with the action taken. Every change writes an append-only action trail, and the people involved are notified. Overdue grievances escalate on their own: first to the escalation contact, then to every handler. Decisions not reopened in time close automatically. A confidential grievance never shows who raised it in any staff screen, API answer or audit entry. Only a role holding grv.identity.view can reveal it, with a reason, and each reveal is audit-logged; the database role the API uses cannot even read the identifying columns. The action-taken report gives outcomes, SLA compliance, escalations, time to decide and satisfaction by category for any period |
| Fees and finance | Each institution sets up fee heads (tuition, examination, development and so on, each refundable or not). A fee structure covers one batch for one academic year, with an amount per head and, where needed, a different amount for a reservation category. Publishing freezes the structure, and it then raises one invoice per current student at that student's price; the student is notified. Scholarships, freeships, discounts and concessions are configurable schemes: a fixed amount, a percentage of chosen heads, or chosen heads waived in full. Each scheme is funded by the government, the institution or another body. Applying a scheme to an invoice records a sanction number, and payments recorded at the counter (cash, cheque, demand draft, UPI, bank transfer, card) get numbered receipts that print and that the student sees in the portal. A receipt can be cancelled only with a reason. Schemes and refunds need a second person to approve them, and a refund is limited to money beyond what is owed (a credit, or everything paid on a cancelled invoice). The database keeps invoice totals and refuses overpayments, schemes above the bill and refunds of money still owed; the API's database role cannot change totals, payments or invoice lines directly. Finance has its own permission set (no academic role holds any of it), changing money needs two-step verification, and a fee default never blocks anything else. The fee report shows dues, overdue amounts, relief by kind and funder, collections by mode and refunds, by batch |
| Library | Each institution catalogues books, journals, theses and other items (with ISBNs checked by their check digit, call numbers and subjects) and digital resources such as e-books and online databases with their https link and how to get in. Copies carry accession numbers (given, or numbered automatically), a shelf and a price. Lending rules are set separately for students and staff: items at a time, loan days, renewals, reservations, days a reserved copy is held, the fine per day late with grace days and a cap, and whether unpaid fines or overdue items stop further issues; nothing is lent until they are set. Due dates move off the days the library is closed and the institution's holidays and vacations. The circulation desk finds a borrower by enrolment number, name or staff email and issues and returns by accession number. Returns work out the overdue fine; a damaged return or a lost item is charged (the copy's price plus a processing fee). A title with every copy out can be reserved from the portal or the desk; the returned copy is held for the first reader in the queue, who is notified, and a hold not collected in time passes to the next. Renewals are refused for overdue items, past the limit, or while someone is waiting. Fines are collected at the counter with a numbered receipt or waived with a reason, both with two-step verification. Students see their loans, reservations, fines and receipts, renew, reserve and search the catalogue (with links to e-resources) in the portal; staff see theirs under My library. Reminders go out before the due date and once an item is overdue. The API's database role cannot change loans, fines or a copy's status directly; every change is audited. The library report gives the collection, issues and returns, overdue items, the most borrowed titles and fines by kind |
| Tests | 211 API integration tests against a real PostgreSQL database, plus 62 browser tests in Chrome against the real API (MFA, CRUD, invite flow, institution isolation, audit, regulation and programme set-up, outcomes and CO–PO matrix, syllabus, academic calendar, student records, enrolment and status changes, admission cycle, public application, merit list, allotment and enrolment from an application, timetable with clash checks, lecture generation, taking attendance, attendance percentages, exam setup, marks entry and approval, result computation and publishing, giving portal access, a student using the portal on a phone, setting, handing in, marking and returning an assignment, writing and approving questions, building and publishing an online exam, a student taking it on a phone, marking written answers, releasing results and sending them to the mark sheet, building, publishing and sending a feedback form, a student answering it on a phone, moderating a comment and a teacher seeing the results, announcing to a batch and to staff, finding announcements and module news in the inbox, and a confidential grievance raised on a phone, handled, revealed with a reason, accepted and reported, and fees set up, invoiced, part-paid with a receipt, a freeship sent for approval, seen by the student on a phone and reported, and library rules and cataloguing, issuing a book at the circulation desk, a damaged return with the charge collected, the student's library record and e-resource search on a phone, and the library report) |
| Containers | API and web images and a Compose stack, built and run end to end on 17 Dec 2026 |

Not done yet: for the library: barcode label printing, importing the catalogue (MARC or Excel), journal subscriptions and serials control, purchase orders and inter-library loans, and paying library fines through the fees module; for fees: online payment through a gateway (students pay at the accounts office for now), late fees and fines, instalment plans, quota-wise pricing (category-wise pricing is done), tracking government reimbursement of freeships and scholarships, expenses, budgets and ledgers, and admission fees; generated OpenAPI documentation, a Redis-backed rate limiter for running several API instances, applicant accounts and document uploads for admissions (applicants track status with a private link), admission fees (needs the fees module), automatic timetable building (slots are placed by hand, with clash checks), subject registration for electives (the class list is every active student of the batch or division), QR and biometric devices themselves, transfers between divisions, campuses or programmes with credit carry-over, period and subject registration, document uploads for student records (file storage now exists, for assignments), teaching plans (with timetabling), CO attainment calculation (marks are now recorded per exam; mapping exams or questions to outcomes comes next), regulation migration of existing batches, for the question bank: importing from Excel, warnings about near-duplicate questions and images in questions; for online exams: paper sections, resume codes from the invigilator, webcam proctoring, hall tickets and seating, revaluation, re-exams and improvement attempts (the regulation already holds their rules), importing marks from Excel, grade cards or marksheets as PDF, and for assignments: attachments from the teacher, plagiarism checks, virus scanning of uploads, clearing out uploads never handed in, and email reminders; for notifications: email and SMS delivery with templates, per-user preferences and delivery logs, scheduled announcements and attachments, and notifications for staff work queues (mark sheets to approve, corrections to decide); for feedback: importing questions from Excel, questions shown only on a condition, reminders, exports, comparisons and trends across terms, and using course-end surveys for indirect CO attainment; for grievances: attachments, grievance committees with hearings, grievances from staff, parents and applicants, and mandated UGC or AICTE portal reporting formats; in the student portal: documents and certificates, and students editing their own contact details.

## Layout

```
apps/api           NestJS 12 API (TypeScript, SWC build, Vitest + Supertest)
apps/web           Next.js 16 admin app (Tailwind 4, Playwright browser tests)
packages/db        SQL migrations, migration runner, local setup, demo seed
docker/            Container init script for PostgreSQL
```

## Run on your own computer

There are two ways. Both give you the app at http://localhost:3000. Everything is configured through environment variables, so the same code moves to a cloud server later without changes.

### Option A: Docker (easiest)

Needs Docker Desktop (Windows or macOS) or Docker Engine with the Compose plugin (Linux).

1. Create a file named `.env` in the repository folder:

   ```
   FIELD_ENCRYPTION_KEY=<paste a key from the command below>
   SEED_ADMIN_PASSWORD=<choose a password of 12+ characters>
   ```

   Make a key with `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`, or any 32 random bytes in base64.

2. Start everything and load the demo data once:

   ```bash
   docker compose up --build -d
   docker compose --profile demo run --rm seed
   ```

3. Open http://localhost:3000 and sign in as `admin@demo.test` with your `SEED_ADMIN_PASSWORD`. Turn on two-step verification under **Account security**, then sign out and in again to unlock admin actions.

Invite and password-reset emails are saved inside the API container. To read them: `docker compose exec api sh -c 'cat /outbox/*'`.

PostgreSQL is published on port 5433 (to avoid clashing with a local install). Stop with `docker compose down`; add `-v` to delete the data too.

### Option B: without Docker (Windows, macOS or Linux)

Needs Node.js 22 or later, pnpm 10 (`corepack enable`), and PostgreSQL 16 or later. On Windows use the PostgreSQL installer from postgresql.org and run the commands below in PowerShell; no bash or psql is needed.

```bash
pnpm install

# creates the roles and database, runs migrations, writes .env, loads demo data
# macOS / Linux:
PGSUPER_URL=postgres://postgres:<postgres-password>@localhost:5432/postgres SEED_ADMIN_PASSWORD='<12+ characters>' pnpm setup:local
# Windows PowerShell:
#   $env:PGSUPER_URL="postgres://postgres:<postgres-password>@localhost:5432/postgres"; $env:SEED_ADMIN_PASSWORD="<12+ characters>"; pnpm setup:local

pnpm local    # starts the API on :4000 and the web app on :3000
```

Invite and reset emails appear as text files in the `local-mail` folder. The setup is safe to run again: it keeps an existing `.env` and skips work already done.

### Moving to a cloud server later

- Run the same two images (`apps/api/Dockerfile`, `apps/web/Dockerfile`) on any container platform, with a managed PostgreSQL 17.
- Replace the development role passwords from `packages/db/bootstrap.sql`, keep secrets in the platform's secret store, set `COOKIE_SECURE=true` behind HTTPS, and set `WEB_BASE_URL` to the public address.
- Do not set `MAIL_OUTBOX_DIR` in production (the API refuses to start with it); a real email adapter arrives with the notification module.
- Set `FILE_STORAGE_DIR` to durable, backed-up storage in production (the API refuses to start without it). Uploaded files are not scanned for viruses yet.
- Run migrations with `node db/src/migrate.ts` from the API image before starting a new version.

## Tests

```bash
PGSUPER_URL=postgres://postgres@localhost:5432/postgres pnpm test   # API, recreates database ucmaqs_test
PGSUPER_URL=postgres://postgres@localhost:5432/postgres pnpm e2e    # browser tests, recreates ucmaqs_e2e
```

The browser tests use the installed Google Chrome; set `PW_CHANNEL=chromium` after `npx playwright install chromium` to use Playwright's own browser instead. CI runs both suites and builds both images.

## Defaults adopted while the SRS questions are open

These follow SRS section 18.1 and are easy to change:

- Backend is NestJS (decided).
- Deployment is Docker-based and cloud-agnostic; an Indian AWS region is assumed for production.
- One student master record per person per group, with separate enrolments (Phase 2).
- The schema supports many groups; a multi-group admin UI is deferred.
- Pilot universities and team size are still open; demo data uses fictional names.

## Conventions

- Every tenant query runs through `DbService.tx(access, ...)`, which sets the RLS context.
- Services check the exact scope with `access.assert(permission, target)`; routes only check that the permission exists somewhere.
- Records outside the caller's scope return 404, so their existence is not revealed.
- Updates need `If-Match: "<version>"`; an optional `X-Reason` header is stored in the audit log.
- Errors are RFC 9457 `application/problem+json`.
- Organisation records are deactivated, never deleted.
