'use client';

import { Inbox } from '@/components/notifications';
import { PageHeader } from '@/components/ui';

export default function NotificationsPage() {
  return (
    <div className="max-w-3xl">
      <PageHeader title="Notifications" description="Announcements and news from the modules you work in." />
      <Inbox />
    </div>
  );
}
