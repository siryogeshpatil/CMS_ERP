'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ConfirmAction, errorText, useResource } from '@/components/academics';
import { PortalAccess } from '@/components/portal-access';
import { EnrolDialog } from '@/components/enrol-dialog';
import { StudentCertificates } from '@/components/student-certificates';
import { StudentDocuments } from '@/components/student-documents';
import { TransferDialog } from '@/components/transfers';
import { FormDialog, numOrNull, orNull } from '@/components/form-dialog';
import { StatusBadge } from '@/components/resource';
import {
  educationLevels, EnrolmentBadge, enrolmentStatusLabels, fullName, genderOptions, nextStatuses,
} from '@/components/students';
import { Alert, Button, PageHeader } from '@/components/ui';
import { api, get, type Page, post } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Guardian {
  id: string;
  version: number;
  relation: string;
  name: string;
  mobile: string | null;
  email: string | null;
  occupation: string | null;
  isPrimary: boolean;
}
interface Education {
  id: string;
  version: number;
  level: string;
  qualification: string;
  boardOrUniversity: string;
  institutionName: string | null;
  yearOfPassing: number;
  marksObtained: number | null;
  marksMax: number | null;
  percentage: number | null;
  grade: string | null;
}
interface Consent {
  id: string;
  version: number;
  purpose: string;
  noticeVersion: string;
  givenBy: string;
  guardianName: string | null;
  givenAt: string;
  withdrawnAt: string | null;
}
interface Enrolment {
  id: string;
  version: number;
  institutionId: string;
  institutionName: string;
  programmeCode: string;
  programmeName: string;
  versionLabel: string;
  batchId: string;
  batchCode: string;
  divisionId: string | null;
  divisionCode: string | null;
  enrolmentNo: string;
  prn: string | null;
  admittedOn: string;
  currentPeriodSeq: number;
  regulationName: string;
  regulationVersionNo: number;
  status: string;
  history: { fromStatus: string | null; toStatus: string; reason: string | null; changedAt: string; changedBy: string | null }[];
}
interface Student {
  id: string;
  version: number;
  originInstitutionId: string;
  studentNo: string;
  firstName: string;
  middleName: string | null;
  lastName: string | null;
  dateOfBirth: string;
  gender: string;
  categoryId: string | null;
  email: string | null;
  mobile: string | null;
  aadhaarMasked: string | null;
  abcId: string | null;
  status: string;
  guardians: Guardian[];
  education: Education[];
  consents: Consent[];
  enrolments: Enrolment[];
}

type DialogState =
  | null
  | { kind: 'edit' | 'guardian' | 'education' | 'consent' | 'enrol' }
  | { kind: 'status' | 'enrolment' | 'transfer'; e: Enrolment };

const genderLabel = new Map(genderOptions.map((g) => [g.value, g.label]));
const levelLabel = new Map(educationLevels.map((l) => [l.value, l.label]));
const when = (ts: string) => new Date(ts).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

export default function StudentPage() {
  const { id } = useParams<{ id: string }>();
  const { can } = useSession();
  const s = useResource<Student>(`/students/${id}`);
  const [categories, setCategories] = useState<{ value: string; label: string }[]>([]);
  const [divisions, setDivisions] = useState<{ value: string; label: string }[]>([]);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    get<Page<{ id: string; code: string; name: string }>>('/reservation-categories?status=active&limit=200')
      .then((r) => setCategories(r.data.map((c) => ({ value: c.id, label: `${c.code} · ${c.name}` }))))
      .catch(() => setCategories([]));
  }, []);
  const editingEnrolment = dialog?.kind === 'enrolment' ? dialog.e : null;
  useEffect(() => {
    if (!editingEnrolment) return;
    get<{ divisions: { id: string; code: string; status: string }[] }>(`/batches/${editingEnrolment.batchId}`)
      .then((b) => setDivisions(b.divisions.filter((d) => d.status === 'active').map((d) => ({ value: d.id, label: `Division ${d.code}` }))))
      .catch(() => setDivisions([]));
  }, [editingEnrolment]);

  if (s.error) return <Alert>{s.error.status === 404 ? 'This student does not exist or is outside your access.' : errorText(s.error)}</Alert>;
  if (!s.data) return <p className="text-sm text-muted">Loading…</p>;
  const st = s.data;
  const manage = can('stu.student.manage');
  const close = () => setDialog(null);
  const done = () => {
    setDialog(null);
    s.reload();
  };
  const remove = async (path: string, version: number) => {
    setError(null);
    try {
      await api('DELETE', path, { ifMatch: version });
      s.reload();
    } catch (e) {
      setError(errorText(e));
    }
  };
  const categoryName = categories.find((c) => c.value === st.categoryId)?.label ?? (st.categoryId ? '—' : 'Not set');

  return (
    <div>
      <p className="mb-2 text-sm">
        <Link href="/students" className="text-brand hover:underline">
          Students
        </Link>
      </p>
      <PageHeader
        title={fullName(st)}
        description={`Student ${st.studentNo}`}
        actions={
          <div className="flex items-center gap-2">
            <StatusBadge value={st.status} />
            {manage ? (
              <Button variant="secondary" onClick={() => setDialog({ kind: 'edit' })}>
                Edit details
              </Button>
            ) : null}
            {can('stu.enrolment.manage') ? <Button onClick={() => setDialog({ kind: 'enrol' })}>Enrol</Button> : null}
          </div>
        }
      />
      {error ? (
        <div className="mb-4">
          <Alert>
            <span className="whitespace-pre-line">{error}</span>
          </Alert>
        </div>
      ) : null}

      <section aria-label="Personal details" className="mb-6 rounded-lg border border-line bg-white p-4">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm md:grid-cols-4">
          {[
            ['Date of birth', st.dateOfBirth],
            ['Gender', genderLabel.get(st.gender) ?? st.gender],
            ['Category', categoryName],
            ['Mobile', st.mobile ?? '—'],
            ['Email', st.email ?? '—'],
            ['Aadhaar', st.aadhaarMasked ?? 'Not given'],
            ['ABC ID', st.abcId ?? '—'],
          ].map(([k, v]) => (
            <div key={k}>
              <dt className="text-muted">{k}</dt>
              <dd className="font-medium">{v}</dd>
            </div>
          ))}
        </dl>
      </section>

      {can('stu.portal.manage') || can('stu.student.view') ? <PortalAccess key={st.email ?? ''} studentId={id} /> : null}

      <section aria-label="Enrolments" className="mb-6">
        <h2 className="mb-2 font-semibold text-navy">Enrolments</h2>
        {st.enrolments.length === 0 ? <p className="text-sm text-muted">Not enrolled on any programme yet.</p> : null}
        <div className="space-y-3">
          {st.enrolments.map((e) => (
            <article key={e.id} aria-label={`${e.programmeCode} enrolment`} className="rounded-lg border border-line bg-white">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
                <div>
                  <h3 className="font-semibold">
                    {e.programmeCode} {e.versionLabel} · {e.programmeName}
                  </h3>
                  <p className="text-sm text-muted">{e.institutionName}</p>
                </div>
                <div className="flex items-center gap-2">
                  <EnrolmentBadge status={e.status} />
                  {e.status === 'admitted' || e.status === 'active' ? (
                    <a className="text-sm font-medium text-brand hover:underline" href={`/api/v1/enrolments/${e.id}/identity-card`} download>
                      Identity card
                    </a>
                  ) : null}
                  {can('stu.enrolment.manage') && nextStatuses[e.status] && e.status !== 'completed' ? (
                    <Button variant="secondary" onClick={() => setDialog({ kind: 'enrolment', e })}>
                      Edit
                    </Button>
                  ) : null}
                  {can('stu.enrolment.status') && (e.status === 'admitted' || e.status === 'active') ? (
                    <Button variant="secondary" onClick={() => setDialog({ kind: 'transfer', e })}>
                      Transfer
                    </Button>
                  ) : null}
                  {can('stu.enrolment.status') && nextStatuses[e.status] ? (
                    <Button variant="secondary" onClick={() => setDialog({ kind: 'status', e })}>
                      Change status
                    </Button>
                  ) : null}
                </div>
              </div>
              <dl className="grid grid-cols-2 gap-x-6 gap-y-2 px-4 py-3 text-sm md:grid-cols-4">
                {[
                  ['Enrolment no.', e.enrolmentNo],
                  ['University PRN', e.prn ?? '—'],
                  ['Batch', `${e.batchCode}${e.divisionCode ? ` · Division ${e.divisionCode}` : ''}`],
                  ['Current period', String(e.currentPeriodSeq)],
                  ['Admitted on', e.admittedOn],
                  ['Regulation', `${e.regulationName} v${e.regulationVersionNo}`],
                ].map(([k, v]) => (
                  <div key={k}>
                    <dt className="text-muted">{k}</dt>
                    <dd className="font-medium">{v}</dd>
                  </div>
                ))}
              </dl>
              <ol aria-label="Status history" className="border-t border-line px-4 py-2 text-xs text-muted">
                {e.history.map((h, i) => (
                  <li key={i}>
                    {when(h.changedAt)}: {h.fromStatus ? `${enrolmentStatusLabels[h.fromStatus]} → ` : ''}
                    {enrolmentStatusLabels[h.toStatus]}
                    {h.reason ? ` (${h.reason})` : ''}
                    {h.changedBy ? ` by ${h.changedBy}` : ''}
                  </li>
                ))}
              </ol>
            </article>
          ))}
        </div>
      </section>

      {can('stu.document.view') && st.enrolments.length ? <StudentDocuments studentId={id} /> : null}
      {st.enrolments.length ? <StudentCertificates studentId={id} /> : null}

      <Section title="Guardians" action={manage ? <Button variant="secondary" onClick={() => setDialog({ kind: 'guardian' })}>Add guardian</Button> : null}>
        {st.guardians.length === 0 ? <Empty>No guardians recorded.</Empty> : null}
        <Table>
          {st.guardians.map((g) => (
            <tr key={g.id} className="border-t border-line first:border-0">
              <td className="px-4 py-2 font-medium">
                {g.name}
                {g.isPrimary ? <span className="ml-2 text-xs text-brand">Primary contact</span> : null}
              </td>
              <td className="px-4 py-2">{g.relation}</td>
              <td className="px-4 py-2">{g.mobile ?? '—'}</td>
              <td className="px-4 py-2 text-muted">{g.occupation ?? ''}</td>
              <td className="w-24 px-4 py-2 text-right">
                {manage ? (
                  <Button variant="ghost" aria-label={`Remove ${g.name}`} onClick={() => void remove(`/guardians/${g.id}`, g.version)}>
                    Remove
                  </Button>
                ) : null}
              </td>
            </tr>
          ))}
        </Table>
      </Section>

      <Section title="Previous education" action={manage ? <Button variant="secondary" onClick={() => setDialog({ kind: 'education' })}>Add qualification</Button> : null}>
        {st.education.length === 0 ? <Empty>No previous education recorded.</Empty> : null}
        <Table>
          {st.education.map((x) => (
            <tr key={x.id} className="border-t border-line first:border-0">
              <td className="px-4 py-2 font-medium">{x.qualification}</td>
              <td className="px-4 py-2 text-muted">{levelLabel.get(x.level)}</td>
              <td className="px-4 py-2">{x.boardOrUniversity}</td>
              <td className="px-4 py-2">{x.yearOfPassing}</td>
              <td className="px-4 py-2">
                {x.percentage !== null ? `${x.marksObtained}/${x.marksMax} (${x.percentage}%)` : (x.grade ?? '—')}
              </td>
              <td className="w-24 px-4 py-2 text-right">
                {manage ? (
                  <Button variant="ghost" aria-label={`Remove ${x.qualification}`} onClick={() => void remove(`/education-history/${x.id}`, x.version)}>
                    Remove
                  </Button>
                ) : null}
              </td>
            </tr>
          ))}
        </Table>
      </Section>

      <Section title="Consent" action={manage ? <Button variant="secondary" onClick={() => setDialog({ kind: 'consent' })}>Record consent</Button> : null}>
        <Table>
          {st.consents.map((c) => (
            <tr key={c.id} className="border-t border-line first:border-0">
              <td className="px-4 py-2">{c.purpose.replaceAll('_', ' ')}</td>
              <td className="px-4 py-2">Notice {c.noticeVersion}</td>
              <td className="px-4 py-2">{c.givenBy === 'guardian' ? `Guardian: ${c.guardianName}` : 'Student'}</td>
              <td className="px-4 py-2 text-muted">{c.withdrawnAt ? `Withdrawn ${when(c.withdrawnAt)}` : `Given ${when(c.givenAt)}`}</td>
              <td className="w-28 px-4 py-2 text-right">
                {manage && !c.withdrawnAt ? (
                  <ConfirmAction
                    label="Withdraw"
                    danger
                    title="Record that consent was withdrawn?"
                    message="Withdrawal is recorded with the date. Records the institution must keep by law are not deleted."
                    run={(reason) => api('POST', `/consents/${c.id}/withdraw`, { ifMatch: c.version, reason, body: {} })}
                    onDone={s.reload}
                  />
                ) : null}
              </td>
            </tr>
          ))}
        </Table>
      </Section>

      <FormDialog
        open={dialog?.kind === 'edit'}
        title="Edit details"
        wide
        initial={{
          firstName: st.firstName, middleName: st.middleName ?? '', lastName: st.lastName ?? '', dateOfBirth: st.dateOfBirth,
          gender: st.gender, categoryId: st.categoryId ?? '', mobile: st.mobile ?? '', email: st.email ?? '', abcId: st.abcId ?? '',
        }}
        fields={[
          { name: 'firstName', label: 'First name', required: true },
          { name: 'middleName', label: 'Middle name' },
          { name: 'lastName', label: 'Last name' },
          { name: 'dateOfBirth', label: 'Date of birth', type: 'date', required: true },
          { name: 'gender', label: 'Gender', type: 'select', options: genderOptions, required: true },
          { name: 'categoryId', label: 'Category', type: 'select', options: categories },
          { name: 'mobile', label: 'Mobile' },
          { name: 'email', label: 'Email' },
          { name: 'abcId', label: 'ABC ID' },
          { name: 'aadhaar', label: st.aadhaarMasked ? 'Replace Aadhaar number' : 'Aadhaar number', hint: 'Leave empty to keep the current one' },
        ]}
        submit={(v) =>
          api('PATCH', `/students/${id}`, {
            ifMatch: st.version,
            body: {
              firstName: v.firstName.trim(), middleName: orNull(v.middleName), lastName: orNull(v.lastName), dateOfBirth: v.dateOfBirth,
              gender: v.gender, categoryId: orNull(v.categoryId), mobile: orNull(v.mobile), email: orNull(v.email), abcId: orNull(v.abcId),
              ...(orNull(v.aadhaar) ? { aadhaar: orNull(v.aadhaar) } : {}),
            },
          })
        }
        onClose={close}
        onDone={done}
      />
      <FormDialog
        open={dialog?.kind === 'guardian'}
        title="Add a guardian"
        submitLabel="Add"
        fields={[
          { name: 'relation', label: 'Relation', required: true, hint: 'e.g. Mother, Father, Uncle' },
          { name: 'name', label: 'Name', required: true },
          { name: 'mobile', label: 'Mobile' },
          { name: 'email', label: 'Email' },
          { name: 'occupation', label: 'Occupation' },
          { name: 'isPrimary', label: 'Primary contact', type: 'checkbox' },
        ]}
        submit={(v) =>
          post(`/students/${id}/guardians`, {
            relation: v.relation, name: v.name, mobile: orNull(v.mobile), email: orNull(v.email), occupation: orNull(v.occupation),
            isPrimary: v.isPrimary === 'true',
          })
        }
        onClose={close}
        onDone={done}
      />
      <FormDialog
        open={dialog?.kind === 'education'}
        title="Add a qualification"
        submitLabel="Add"
        fields={[
          { name: 'level', label: 'Level', type: 'select', options: educationLevels, required: true },
          { name: 'qualification', label: 'Qualification', required: true, hint: 'e.g. HSC Commerce' },
          { name: 'boardOrUniversity', label: 'Board or university', required: true },
          { name: 'institutionName', label: 'School or college' },
          { name: 'yearOfPassing', label: 'Year of passing', type: 'number', required: true },
          { name: 'marksObtained', label: 'Marks obtained', type: 'number' },
          { name: 'marksMax', label: 'Out of', type: 'number' },
          { name: 'grade', label: 'Grade (if no marks)' },
        ]}
        submit={(v) =>
          post(`/students/${id}/education`, {
            level: v.level, qualification: v.qualification, boardOrUniversity: v.boardOrUniversity, institutionName: orNull(v.institutionName),
            yearOfPassing: Number(v.yearOfPassing), marksObtained: numOrNull(v.marksObtained), marksMax: numOrNull(v.marksMax), grade: orNull(v.grade),
          })
        }
        onClose={close}
        onDone={done}
      />
      <FormDialog
        open={dialog?.kind === 'consent'}
        title="Record consent"
        submitLabel="Record"
        initial={{ givenBy: 'self' }}
        fields={[
          { name: 'noticeVersion', label: 'Notice version shown', required: true },
          { name: 'givenBy', label: 'Consent given by', type: 'select', required: true, options: [{ value: 'self', label: 'The student' }, { value: 'guardian', label: 'Parent or guardian' }] },
          { name: 'guardianName', label: "Guardian's name", required: true, when: (v) => v.givenBy === 'guardian' },
        ]}
        submit={(v) =>
          post(`/students/${id}/consents`, {
            noticeVersion: v.noticeVersion, givenBy: v.givenBy, ...(v.givenBy === 'guardian' ? { guardianName: v.guardianName } : {}),
          })
        }
        onClose={close}
        onDone={done}
      />
      {dialog?.kind === 'status' ? (
        <FormDialog
          open
          title={`Change status of ${dialog.e.enrolmentNo}`}
          intro={<p className="text-sm">Now {enrolmentStatusLabels[dialog.e.status]}. The change and its reason are kept in the status history.</p>}
          fields={[
            { name: 'status', label: 'New status', type: 'select', required: true, options: (nextStatuses[dialog.e.status] ?? []).map((x) => ({ value: x, label: enrolmentStatusLabels[x] })) },
            { name: 'reason', label: 'Reason', hint: 'Required to detain, transfer or withdraw' },
          ]}
          submit={(v) =>
            api('POST', `/enrolments/${dialog.e.id}/status`, { ifMatch: dialog.e.version, reason: v.reason?.trim(), body: { status: v.status } })
          }
          onClose={close}
          onDone={done}
        />
      ) : null}
      {editingEnrolment ? (
        <FormDialog
          open
          title={`Edit ${editingEnrolment.enrolmentNo}`}
          initial={{ divisionId: editingEnrolment.divisionId ?? '', currentPeriodSeq: String(editingEnrolment.currentPeriodSeq), prn: editingEnrolment.prn ?? '' }}
          fields={[
            { name: 'divisionId', label: 'Division', type: 'select', options: divisions },
            { name: 'currentPeriodSeq', label: 'Current period', type: 'number', required: true },
            { name: 'prn', label: 'University PRN' },
          ]}
          submit={(v) =>
            api('PATCH', `/enrolments/${editingEnrolment.id}`, {
              ifMatch: editingEnrolment.version,
              body: { divisionId: orNull(v.divisionId), currentPeriodSeq: Number(v.currentPeriodSeq), prn: orNull(v.prn) },
            })
          }
          onClose={close}
          onDone={done}
        />
      ) : null}
      <TransferDialog enrolment={dialog?.kind === 'transfer' ? dialog.e : null} onClose={close} onDone={done} />
      <EnrolDialog open={dialog?.kind === 'enrol'} studentId={id} onClose={close} onDone={done} />
    </div>
  );
}

function Section({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="mb-6 rounded-lg border border-line bg-white">
      <div className="flex items-center justify-between border-b border-line px-4 py-3">
        <h2 className="font-semibold text-navy">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}
const Table = ({ children }: { children: React.ReactNode }) => (
  <table className="w-full text-sm">
    <tbody>{children}</tbody>
  </table>
);
const Empty = ({ children }: { children: React.ReactNode }) => <p className="px-4 py-3 text-sm text-muted">{children}</p>;
