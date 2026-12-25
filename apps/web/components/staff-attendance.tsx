export type AttendanceStatus = 'present' | 'absent' | 'half_day' | 'on_duty';

export interface AttendanceCell {
  status?: AttendanceStatus;
  note?: string | null;
  leave?: string;
  halfLeave?: boolean;
}

export interface AttendanceDay {
  date: string;
  off: boolean;
  holiday: string | null;
}

export interface AttendanceTotals {
  present: number;
  absent: number;
  halfDay: number;
  onDuty: number;
  leave: number;
  unmarked: number;
}

export const STATUS_LABEL: Record<AttendanceStatus, string> = { present: 'Present', absent: 'Absent', half_day: 'Half day', on_duty: 'On duty' };
const CODE: Record<AttendanceStatus, string> = { present: 'P', absent: 'A', half_day: 'H', on_duty: 'OD' };

/** The short code shown in a register cell, and its full meaning for screen readers and tooltips. */
export function cellText(day: AttendanceDay, c: AttendanceCell | undefined): { code: string; title: string } {
  const parts: string[] = [];
  if (c?.leave) parts.push(c.halfLeave ? `Half-day ${c.leave}` : c.leave);
  if (c?.status) parts.push(STATUS_LABEL[c.status] + (c.note ? ` (${c.note})` : ''));
  if (!parts.length && day.off) parts.push(day.holiday ?? 'Weekly off');
  const code = c?.status ? CODE[c.status] : c?.leave ? 'L' : day.off ? '·' : '';
  return { code, title: parts.join('; ') || 'Not marked' };
}

export const thisMonth = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).slice(0, 7);
export const todayIst = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

export function TotalsText({ t }: { t: AttendanceTotals }) {
  return (
    <span>
      {t.present} present · {t.absent} absent · {t.halfDay} half day · {t.onDuty} on duty · {t.leave} on leave
      {t.unmarked ? ` · ${t.unmarked} not marked` : ''}
    </span>
  );
}
