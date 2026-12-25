'use client';

import { Inbox } from '@/components/notifications';
import { ChannelPreferences } from '@/components/notify';

export default function PortalNotifications() {
  return (
    <div className="space-y-4">
      <h1 className="text-lg font-semibold text-navy">Notifications</h1>
      <Inbox />
      <section className="rounded-lg border border-line bg-white p-4">
        <h2 className="mb-2 font-semibold text-navy">Email, SMS and WhatsApp</h2>
        <ChannelPreferences />
      </section>
    </div>
  );
}
