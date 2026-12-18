'use client';

import { PortalShell } from '@/components/portal';
import { SessionProvider } from '@/lib/session';

export default function PortalLayout({ children }: { children: React.ReactNode }) {
  return (
    <SessionProvider>
      <PortalShell>{children}</PortalShell>
    </SessionProvider>
  );
}
