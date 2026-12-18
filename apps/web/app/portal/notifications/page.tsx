'use client';

import { Inbox } from '@/components/notifications';

export default function PortalNotifications() {
  return (
    <div className="space-y-4">
      <h1 className="text-lg font-semibold text-navy">Notifications</h1>
      <Inbox />
    </div>
  );
}
