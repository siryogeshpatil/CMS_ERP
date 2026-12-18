'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { EnrolDialog } from '@/components/enrol-dialog';
import { StatusBadge } from '@/components/resource';
import { fullName, genderOptions } from '@/components/students';
import { Alert, Button, Dialog, EmptyState, Field, Input, PageHeader, Select } from '@/components/ui';
import { ApiError, get, type Page, post, query } from '@/lib/api';
import { useSession } from '@/lib/session';

interface StudentRow {
  id: string;
  studentNo: string;
  firstName: string;
  middleName: string | null;
  lastName: string | null;
  dateOfBirth: string;
  mobile: string | null;
  aadhaarMasked: string | null;
  enrolmentNos: string | null;
  status: string;
}
interface Option {
  id: string;
  name: string;
  code?: string;
}

export default function StudentsPage() {
  const { can } = useSession();
  const router = useRouter();
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [institutionId, setInstitutionId] = useState('');
  const [institutions, setInstitutions] = useState<Option[]>([]);
  const [creating, setCreating] = useState(false);
  const list = useResource<Page<StudentRow>>(`/students${query({ q: search || undefined, institutionId: institutionId || undefined, limit: 100 })}`);

  useEffect(() => {
    get<Page<Option>>('/institutions?limit=200')
      .then((r) => setInstitutions(r.data))
      .catch(() => setInstitutions([]));
  }, []);

  return (
    <div>
      <PageHeader
        title="Students"
        description="One record per person across the group. You see students your college created or has enrolled."
        actions={can('stu.student.manage') ? <Button onClick={() => setCreating(true)}>New student</Button> : null}
      />
      <form
        className="mb-4 flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setSearch(q.trim());
        }}
      >
        <Input aria-label="Search by name or student number" placeholder="Search by name or student number" value={q} onChange={(e) => setQ(e.target.value)} className="w-72" />
        <Select aria-label="Institution" value={institutionId} onChange={(e) => setInstitutionId(e.target.value)} className="w-64">
          <option value="">Institution: all</option>
          {institutions.map((i) => (
            <option key={i.id} value={i.id}>
              {i.name}
            </option>
          ))}
        </Select>
        <Button type="submit" variant="secondary">
          Search
        </Button>
      </form>
      {list.error ? <Alert>{errorText(list.error)}</Alert> : null}
      {list.data && list.data.data.length === 0 ? (
        <EmptyState title="No students found">{search ? 'Try another name or number.' : 'Add a student to start their record.'}</EmptyState>
      ) : null}
      {list.data && list.data.data.length > 0 ? (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2 font-medium">Student no.</th>
                <th className="px-4 py-2 font-medium">Name</th>
                <th className="px-4 py-2 font-medium">Date of birth</th>
                <th className="px-4 py-2 font-medium">Enrolments</th>
                <th className="px-4 py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {list.data.data.map((s) => (
                <tr key={s.id} className="border-t border-line">
                  <td className="px-4 py-2 font-mono text-xs">
                    <Link href={`/students/${s.id}`} className="text-brand hover:underline">
                      {s.studentNo}
                    </Link>
                  </td>
                  <td className="px-4 py-2">{fullName(s)}</td>
                  <td className="px-4 py-2">{s.dateOfBirth}</td>
                  <td className="px-4 py-2 text-muted">{s.enrolmentNos ?? 'Not enrolled'}</td>
                  <td className="px-4 py-2">
                    <StatusBadge value={s.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <NewStudentDialog
        open={creating}
        institutions={institutions}
        onClose={() => setCreating(false)}
        onCreated={(id) => router.push(`/students/${id}`)}
      />
    </div>
  );
}

function NewStudentDialog({
  open,
  institutions,
  onClose,
  onCreated,
}: {
  open: boolean;
  institutions: Option[];
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const blank = {
    institutionId: '', firstName: '', middleName: '', lastName: '', dateOfBirth: '', gender: '', categoryId: '',
    mobile: '', email: '', aadhaar: '', abcId: '', noticeVersion: '', givenBy: 'self', guardianName: '',
  };
  const [form, setForm] = useState(blank);
  const [categories, setCategories] = useState<Option[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [existing, setExisting] = useState<{ id: string; studentNo: string; link?: boolean } | null>(null);
  const [last, setLast] = useState(false);
  if (open !== last) {
    setLast(open);
    if (open) {
      setForm(blank);
      setError(null);
      setExisting(null);
    }
  }
  useEffect(() => {
    if (!open) return;
    get<Page<Option>>('/reservation-categories?status=active&limit=200')
      .then((r) => setCategories(r.data))
      .catch(() => setCategories([]));
  }, [open]);
  const set = (k: keyof typeof blank) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm({ ...form, [k]: e.target.value });
  const opt = (v: string) => (v.trim() ? v.trim() : undefined);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setExisting(null);
    try {
      const s = await post<{ id: string }>('/students', {
        institutionId: form.institutionId,
        firstName: form.firstName.trim(),
        middleName: opt(form.middleName),
        lastName: opt(form.lastName),
        dateOfBirth: form.dateOfBirth,
        gender: form.gender,
        categoryId: form.categoryId || undefined,
        mobile: opt(form.mobile),
        email: opt(form.email),
        aadhaar: opt(form.aadhaar),
        abcId: opt(form.abcId),
        consent: {
          noticeVersion: form.noticeVersion.trim(),
          givenBy: form.givenBy,
          ...(form.givenBy === 'guardian' ? { guardianName: form.guardianName.trim() } : {}),
        },
      });
      onCreated(s.id);
    } catch (err) {
      if (err instanceof ApiError && err.slug === 'student-exists') {
        setExisting({ id: String(err.body.existingStudentId), studentNo: String(err.body.studentNo) });
      }
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Dialog open={open && !existing?.link} title="New student" onClose={onClose} wide>
        <form onSubmit={submit} className="space-y-4">
          {error ? (
            <Alert>
              <span className="whitespace-pre-line">{error}</span>
              {existing ? (
                <Button type="button" variant="secondary" className="ml-3" onClick={() => setExisting({ ...existing, link: true })}>
                  Enrol the existing record
                </Button>
              ) : null}
            </Alert>
          ) : null}
          <Field label="Institution" required>
            {(fid) => (
              <Select id={fid} required value={form.institutionId} onChange={set('institutionId')}>
                <option value="">Select…</option>
                {institutions.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <div className="grid grid-cols-3 gap-3">
            <Field label="First name" required>
              {(fid) => <Input id={fid} required value={form.firstName} onChange={set('firstName')} />}
            </Field>
            <Field label="Middle name">{(fid) => <Input id={fid} value={form.middleName} onChange={set('middleName')} />}</Field>
            <Field label="Last name">{(fid) => <Input id={fid} value={form.lastName} onChange={set('lastName')} />}</Field>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <Field label="Date of birth" required>
              {(fid) => <Input id={fid} type="date" required value={form.dateOfBirth} onChange={set('dateOfBirth')} />}
            </Field>
            <Field label="Gender" required>
              {(fid) => (
                <Select id={fid} required value={form.gender} onChange={set('gender')}>
                  <option value="">Select…</option>
                  {genderOptions.map((g) => (
                    <option key={g.value} value={g.value}>
                      {g.label}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Category">
              {(fid) => (
                <Select id={fid} value={form.categoryId} onChange={set('categoryId')}>
                  <option value="">Not set</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.code} · {c.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Mobile">{(fid) => <Input id={fid} inputMode="tel" value={form.mobile} onChange={set('mobile')} />}</Field>
            <Field label="Email">{(fid) => <Input id={fid} type="email" value={form.email} onChange={set('email')} />}</Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Aadhaar number" hint="Stored encrypted; only the last 4 digits are shown later">
              {(fid) => <Input id={fid} inputMode="numeric" autoComplete="off" value={form.aadhaar} onChange={set('aadhaar')} />}
            </Field>
            <Field label="ABC ID" hint="Academic Bank of Credits, 12 digits">
              {(fid) => <Input id={fid} inputMode="numeric" value={form.abcId} onChange={set('abcId')} />}
            </Field>
          </div>
          <fieldset className="rounded-md border border-line p-3">
            <legend className="px-1 text-sm font-medium">Privacy notice and consent</legend>
            <div className="grid grid-cols-3 gap-3">
              <Field label="Notice version shown" required hint="The privacy notice the person read">
                {(fid) => <Input id={fid} required value={form.noticeVersion} onChange={set('noticeVersion')} />}
              </Field>
              <Field label="Consent given by" required>
                {(fid) => (
                  <Select id={fid} value={form.givenBy} onChange={set('givenBy')}>
                    <option value="self">The student</option>
                    <option value="guardian">Parent or guardian</option>
                  </Select>
                )}
              </Field>
              {form.givenBy === 'guardian' ? (
                <Field label="Guardian's name" required>
                  {(fid) => <Input id={fid} required value={form.guardianName} onChange={set('guardianName')} />}
                </Field>
              ) : null}
            </div>
          </fieldset>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" busy={busy}>
              Create
            </Button>
          </div>
        </form>
      </Dialog>
      {existing ? (
        <EnrolDialog
          open={open && !!existing.link}
          studentId={existing.id}
          aadhaar={form.aadhaar.trim()}
          institutionId={form.institutionId || undefined}
          onClose={() => setExisting({ ...existing, link: false })}
          onDone={() => onCreated(existing.id)}
        />
      ) : null}
    </>
  );
}
