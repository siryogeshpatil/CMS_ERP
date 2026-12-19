'use client';

import { MyAlumni } from '@/components/my-alumni';
import { PageHeader } from '@/components/ui';

export default function MyAlumniPage() {
  return (
    <div className="max-w-3xl">
      <PageHeader title="My alumni record" description="Keep your details up to date, join alumni events and give back." />
      <MyAlumni />
    </div>
  );
}
