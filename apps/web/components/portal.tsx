'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useContext, useEffect, useState } from 'react';
import { cn } from '@/lib/cn';
import { errorText, useResource } from './academics';
import { Bell } from './notifications';
import { Alert, Badge, Select } from './ui';
import { useSession } from '@/lib/session';
import { isStudentOnly } from './shell';

export interface MyEnrolment {
  enrolmentId: string;
  institutionName: string;
  enrolmentNo: string;
  status: string;
  admittedOn: string;
  programmeLabel: string;
  periodCount: number;
  batchCode: string;
  divisionCode: string | null;
  firstName: string;
  middleName: string | null;
  lastName: string | null;
  email: string | null;
  mobile: string | null;
  dateOfBirth: string;
}

const EnrolmentContext = createContext<MyEnrolment | null>(null);
export const useEnrolment = () => useContext(EnrolmentContext);

const tabs = [
  { href: '/portal', label: 'Home' },
  { href: '/portal/timetable', label: 'Timetable' },
  { href: '/portal/electives', label: 'Electives' },
  { href: '/portal/assignments', label: 'Assignments' },
  { href: '/portal/exams', label: 'Exams' },
  { href: '/portal/hall-tickets', label: 'Hall tickets' },
  { href: '/portal/attendance', label: 'Attendance' },
  { href: '/portal/results', label: 'Results' },
  { href: '/portal/fees', label: 'Fees' },
  { href: '/portal/documents', label: 'Documents' },
  { href: '/portal/certificates', label: 'Certificates' },
  { href: '/portal/library', label: 'Library' },
  { href: '/portal/placements', label: 'Placements' },
  { href: '/portal/mentoring', label: 'Mentoring' },
  { href: '/portal/requests', label: 'Requests' },
  { href: '/portal/privacy', label: 'Privacy' },
];
const alumniTab = { href: '/portal/alumni', label: 'Alumni' };

/** Phone-first frame for the student portal: a header, the enrolment choice and tabs at the bottom. */
export function PortalShell({ children }: { children: React.ReactNode }) {
  const { me, can, signOut } = useSession();
  const pathname = usePathname();
  const router = useRouter();
  const allowed = can('portal.self.view');
  const alumnus = can('alu.self.view');
  // The alumni page needs no enrolment; an alumnus without student access lands there.
  const alumniPage = pathname.startsWith(alumniTab.href);
  const shown = [...(allowed ? tabs : []), ...(alumnus ? [alumniTab] : [])];
  useEffect(() => {
    if (!allowed && alumnus && !alumniPage) router.replace(alumniTab.href);
  }, [allowed, alumnus, alumniPage, router]);
  const list = useResource<{ data: MyEnrolment[] }>(allowed ? '/me/enrolments' : null);
  const [chosen, setChosen] = useState('');
  const data = list.data?.data;
  useEffect(() => {
    if (data?.length && !data.some((e) => e.enrolmentId === chosen)) setChosen(data[0].enrolmentId);
  }, [data, chosen]);
  const enrolment = data?.find((e) => e.enrolmentId === chosen) ?? null;

  return (
    <div className="flex min-h-screen flex-col bg-surface">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:bg-white focus:p-2">
        Skip to content
      </a>
      <header className="bg-navy px-4 py-3 text-white">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-semibold">UCMAQS · {allowed ? 'Student portal' : 'Alumni portal'}</p>
            <p className="truncate text-xs text-white/70">{me.user.displayName}</p>
          </div>
          <div className="flex shrink-0 items-center gap-3 text-sm">
            <Bell href="/portal/notifications" />
            {!isStudentOnly(me) ? (
              <Link href="/" className="underline">
                Staff workspace
              </Link>
            ) : (
              <Link href="/account" className="underline">
                Account
              </Link>
            )}
            <button className="font-medium underline" onClick={() => void signOut()}>
              Sign out
            </button>
          </div>
        </div>
      </header>
      <nav aria-label="Portal" className="sticky top-0 z-10 hidden border-b border-line bg-white md:block">
        <TabLinks tabs={shown} pathname={pathname} className="mx-auto max-w-3xl px-4" />
      </nav>
      <main id="main" className="mx-auto w-full max-w-3xl flex-1 p-4 pb-24 md:pb-8">
        {alumniPage && alumnus ? (
          children
        ) : !allowed && alumnus ? null : !allowed ? (
          <Alert>
            Your account has no student portal access. <Link href="/" className="underline">Go to the staff workspace</Link>.
          </Alert>
        ) : list.error ? (
          <Alert>{errorText(list.error)}</Alert>
        ) : !data ? (
          <p className="text-sm text-muted">Loading…</p>
        ) : !data.length ? (
          <Alert tone="info">No enrolment is linked to your account yet. Please contact your college office.</Alert>
        ) : (
          <>
            {data.length > 1 ? (
              <div className="mb-4">
                <label className="mb-1 block text-sm font-medium" htmlFor="enrolment">
                  Enrolment
                </label>
                <Select id="enrolment" value={chosen} onChange={(e) => setChosen(e.target.value)}>
                  {data.map((e) => (
                    <option key={e.enrolmentId} value={e.enrolmentId}>
                      {e.programmeLabel} · {e.enrolmentNo} · {e.institutionName}
                    </option>
                  ))}
                </Select>
              </div>
            ) : null}
            <EnrolmentContext.Provider value={enrolment}>{enrolment ? children : null}</EnrolmentContext.Provider>
          </>
        )}
      </main>
      <nav aria-label="Portal sections" className="fixed inset-x-0 bottom-0 z-10 border-t border-line bg-white md:hidden">
        <TabLinks tabs={shown} pathname={pathname} className="px-2" />
      </nav>
    </div>
  );
}

function TabLinks({ tabs, pathname, className }: { tabs: { href: string; label: string }[]; pathname: string; className?: string }) {
  return (
    <ul className={cn('flex overflow-x-auto', className)}>
      {tabs.map((t) => {
        const active = t.href === '/portal' ? pathname === '/portal' : pathname.startsWith(t.href);
        return (
          <li key={t.href} className="min-w-[4.25rem] flex-1">
            <Link
              href={t.href}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'block border-b-2 px-1 py-3 text-center text-xs sm:text-sm',
                active ? 'border-brand font-semibold text-brand' : 'border-transparent text-muted hover:text-ink',
              )}
            >
              {t.label}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export const standingLabel: Record<string, [string, 'good' | 'warn' | 'bad']> = {
  eligible: ['Eligible', 'good'],
  needs_condonation: ['Needs condonation', 'warn'],
  not_eligible: ['Below the minimum', 'bad'],
};
export function Standing({ value }: { value: string | null }) {
  if (!value) return <Badge>No lectures yet</Badge>;
  const [label, tone] = standingLabel[value] ?? [value, 'neutral' as const];
  return <Badge tone={tone}>{label}</Badge>;
}

export const weekdays = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
/** ISO weekday (1 = Monday) of today on this device. */
export const todayWeekday = () => {
  const d = new Date().getDay();
  return d === 0 ? 7 : d;
};

export interface Slot {
  termLabel: string;
  weekday: number;
  startTime: string;
  endTime: string;
  subjectCode: string;
  subjectName: string;
  kind: string;
  facultyName: string;
  roomCode: string | null;
}
export const kindLabel: Record<string, string> = { lecture: 'Lecture', tutorial: 'Tutorial', practical: 'Practical' };

export function SlotRow({ s }: { s: Slot }) {
  return (
    <li className="flex gap-3 py-3">
      <div className="w-24 shrink-0 text-sm font-medium tabular-nums">
        {s.startTime}–{s.endTime}
      </div>
      <div className="min-w-0 text-sm">
        <p className="font-medium">
          {s.subjectCode} · {s.subjectName}
        </p>
        <p className="text-muted">
          {kindLabel[s.kind] ?? s.kind} · {s.facultyName}
          {s.roomCode ? ` · Room ${s.roomCode}` : ''}
        </p>
      </div>
    </li>
  );
}
