'use client';

import { useEffect, useState } from 'react';
import { errorText } from '@/components/academics';
import { DocumentList } from '@/components/admission-documents';
import { useEnrolment } from '@/components/portal';
import { type RecordDocument, recordStatusText, recordViaText } from '@/components/student-documents';
import { Alert } from '@/components/ui';
import { get, upload } from '@/lib/api';

/** The student's documents at the college: upload the ones students may, and see what the office verified. */
export default function PortalDocuments() {
  const e = useEnrolment()!;
  const base = `/me/enrolments/${e.enrolmentId}/documents`;
  const [docs, setDocs] = useState<RecordDocument[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    get<{ data: RecordDocument[] }>(base)
      .then((r) => setDocs(r.data))
      .catch((x) => setError(errorText(x)));
  }, [base]);

  if (!docs) return error ? <Alert>{error}</Alert> : <p className="text-sm text-muted">Loading…</p>;
  return (
    <section aria-label="Documents" className="rounded-lg border border-line bg-white p-4">
      <h2 className="mb-1 font-semibold text-navy">Documents</h2>
      <p className="mb-3 text-sm text-muted">The college keeps these documents on your record. Upload a clear scan; the office verifies it.</p>
      <DocumentList
        docs={docs}
        canUpload
        canUploadDoc={(d) => (d as RecordDocument).studentUpload}
        upload={(typeId, file) => upload<{ data: RecordDocument[] }>(`${base}?typeId=${typeId}`, file).then((r) => setDocs(r.data))}
        href={(id) => `/api/v1${base}/${id}/file`}
        statusText={recordStatusText}
        viaText={{ ...recordViaText, student: 'uploaded by you' }}
        empty="Your college does not keep any documents on student records."
      />
    </section>
  );
}
