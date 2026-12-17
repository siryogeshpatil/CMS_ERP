'use client';

import { useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { ApiError, get, post } from './api';

export interface Me {
  user: { id: string; email: string; displayName: string; mfaEnabled: boolean };
  mfaVerified: boolean;
  assignments: {
    id: string;
    role: string;
    scopeType: string;
    scopeId: string | null;
    groupId: string | null;
    institutionId: string | null;
  }[];
  permissions: string[];
}

interface SessionValue {
  me: Me;
  can(permission: string): boolean;
  refresh(): Promise<void>;
  signOut(): Promise<void>;
}

const SessionContext = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setMe(await get<Me>('/auth/me'));
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) router.replace('/login');
      else setError(err instanceof Error ? err.message : 'Could not load your session');
    }
  }, [router]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const signOut = useCallback(async () => {
    await post('/auth/logout').catch(() => {});
    router.replace('/login');
  }, [router]);

  if (error) {
    return (
      <div className="flex min-h-screen items-center justify-center p-6">
        <div role="alert" className="max-w-md rounded-lg border border-line bg-white p-6 text-center">
          <p className="font-medium">{error}</p>
          <button className="mt-4 text-brand underline" onClick={() => void refresh()}>
            Try again
          </button>
        </div>
      </div>
    );
  }
  if (!me) {
    return (
      <div className="flex min-h-screen items-center justify-center text-muted" aria-busy="true">
        Loading your workspace…
      </div>
    );
  }

  const value: SessionValue = { me, can: (p) => me.permissions.includes(p), refresh, signOut };
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const v = useContext(SessionContext);
  if (!v) throw new Error('useSession outside SessionProvider');
  return v;
}
