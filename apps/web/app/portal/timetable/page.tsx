'use client';

import { errorText, useResource } from '@/components/academics';
import { type Slot, SlotRow, todayWeekday, useEnrolment, weekdays } from '@/components/portal';
import { Alert } from '@/components/ui';

export default function PortalTimetable() {
  const e = useEnrolment()!;
  const tt = useResource<{ data: Slot[] }>(`/me/enrolments/${e.enrolmentId}/timetable`);
  if (tt.error) return <Alert>{errorText(tt.error)}</Alert>;
  if (!tt.data) return <p className="text-sm text-muted">Loading…</p>;
  const days = [1, 2, 3, 4, 5, 6, 7].filter((d) => tt.data!.data.some((s) => s.weekday === d));
  const today = todayWeekday();
  return (
    <div className="space-y-4">
      <h1 className="text-lg font-semibold text-navy">Weekly timetable{tt.data.data[0] ? ` · ${tt.data.data[0].termLabel}` : ''}</h1>
      {!days.length ? <p className="text-sm text-muted">No timetable for the current term yet.</p> : null}
      {days.map((d) => (
        <section key={d} aria-label={weekdays[d]} className="rounded-lg border border-line bg-white px-4 py-2">
          <h2 className="pt-2 font-semibold text-navy">
            {weekdays[d]}
            {d === today ? <span className="ml-2 text-xs font-normal text-brand">Today</span> : null}
          </h2>
          <ul className="divide-y divide-line">
            {tt.data!.data
              .filter((s) => s.weekday === d)
              .map((s, i) => (
                <SlotRow key={i} s={s} />
              ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
