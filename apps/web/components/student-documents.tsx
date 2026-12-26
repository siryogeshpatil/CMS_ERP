'use client';

import { useCallback, useEffect, useState } from 'react';
import { errorText } from './academics';
import { type AdmissionDocument, DocumentList } from './admission-documents';
import { Alert } from './ui';
import { api, get, upload } from '@/lib/api';

export interface RecordDocument extends AdmissionDocument {
  typeCode: string;
  studentUpload: boolean;
  file: (NonNullable<AdmissionDocument['file']> & { version: number }) | null;
}
interface Place {
  institutionId: string;
  institutionName: string;
  canManage: boolean;
  documents: RecordDocument[];
}

export const recordStatusText = { uploaded: 'Waiting for verification', accepted: 'Verified', rejected: 'Turned down' };
export const recordViaText: Record<string, string> = { office: 'added by the office', student: 'uploaded by the student', admission: 'from the admission application' };

/** The Documents section of a student record: one list per college where the user may see them. */
export function StudentDocuments({ studentId }: { studentId: string }) {
  const [places, setPlaces] = useState<Place[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const base = `/students/${studentId}/documents`;

  const load = useCallback(() => {
    get<{ data: Place[] }>(base)
      .then((r) => setPlaces(r.data))
      .catch((x) => setError(errorText(x)));
  }, [base]);
  useEffect(load, [load]);

  const version = (fileId: string) => places?.flatMap((p) => p.documents).find((d) => d.file?.id === fileId)?.file?.version;
  const apply = (r: { data: Place[] }) => setPlaces(r.data);

  return (
    <section aria-label="Documents" className="mb-6 rounded-lg border border-line bg-white">
      <div className="border-b border-line px-4 py-3">
        <h2 className="font-semibold text-navy">Documents</h2>
      </div>
      <div className="space-y-4 px-4 py-3">
        {error ? <Alert>{error}</Alert> : null}
        {places?.map((p) => (
          <div key={p.institutionId}>
            {places.length > 1 ? <h3 className="text-sm font-semibold">{p.institutionName}</h3> : null}
            <DocumentList
              docs={p.documents}
              canUpload={p.canManage}
              upload={(typeId, file) => upload<{ data: Place[] }>(`${base}?typeId=${typeId}`, file).then(apply)}
              href={(id) => `/api/v1/student-documents/${id}/file`}
              review={
                p.canManage
                  ? {
                      accept: (id, validUntil) => api<{ data: Place[] }>('POST', `/student-documents/${id}/accept`, { body: { validUntil: validUntil ?? null }, ifMatch: version(id) }).then(apply),
                      reject: (id, note) => api<{ data: Place[] }>('POST', `/student-documents/${id}/reject`, { body: { note }, ifMatch: version(id) }).then(apply),
                    }
                  : undefined
              }
              statusText={recordStatusText}
              viaText={recordViaText}
              acceptLabel="Verify"
              rejectNote="The student sees this reason on the portal and a new file can be uploaded."
              empty="This college keeps no documents on student records yet. Add document types under Students, Document types."
            />
          </div>
        ))}
      </div>
    </section>
  );
}
