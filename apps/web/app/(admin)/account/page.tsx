'use client';

import QRCode from 'qrcode';
import { useState } from 'react';
import { ChannelPreferences } from '@/components/notify';
import { Alert, Button, Field, Input, PageHeader } from '@/components/ui';
import { ApiError, post } from '@/lib/api';
import { useSession } from '@/lib/session';

function MfaSetup() {
  const { me, refresh } = useSession();
  const [secret, setSecret] = useState<string | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [msg, setMsg] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  if (me.user.mfaEnabled) {
    return <Alert tone="success">Two-step verification is on. You will be asked for a code each time you sign in.</Alert>;
  }

  const start = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await post<{ secret: string; otpauthUrl: string }>('/auth/mfa/enroll');
      setSecret(r.secret);
      setQr(await QRCode.toDataURL(r.otpauthUrl, { margin: 1, width: 200 }));
    } catch {
      setMsg({ tone: 'error', text: 'Could not start setup' });
    } finally {
      setBusy(false);
    }
  };

  const confirm = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await post('/auth/mfa/confirm', { code: code.trim() });
      setMsg({ tone: 'success', text: 'Two-step verification is on for this account.' });
      await refresh();
    } catch (err) {
      setMsg({ tone: 'error', text: err instanceof ApiError ? err.title : 'Could not verify the code' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
      {!secret ? (
        <>
          <p className="text-sm text-muted">
            Use an authenticator app such as Google Authenticator or Microsoft Authenticator. Administrative actions need this.
          </p>
          <Button busy={busy} onClick={start}>
            Set up two-step verification
          </Button>
        </>
      ) : (
        <form onSubmit={confirm} className="space-y-4">
          <ol className="list-decimal space-y-2 pl-5 text-sm">
            <li>Scan this code with your authenticator app.</li>
            <li>Enter the 6-digit code it shows.</li>
          </ol>
          {qr ? <img src={qr} alt="QR code for your authenticator app" width={200} height={200} /> : null}
          <p className="text-xs text-muted">
            Cannot scan? Enter this key manually: <code className="break-all rounded bg-surface px-1">{secret}</code>
          </p>
          <Field label="Code from the app">
            {(id) => <Input id={id} inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} className="w-40" />}
          </Field>
          <Button type="submit" busy={busy}>
            Turn on
          </Button>
        </form>
      )}
    </div>
  );
}

function ChangePassword() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [msg, setMsg] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await post('/auth/password/change', { currentPassword: current, newPassword: next });
      setMsg({ tone: 'success', text: 'Password changed. Your other sessions were signed out.' });
      setCurrent('');
      setNext('');
    } catch (err) {
      setMsg({ tone: 'error', text: err instanceof ApiError ? (err.detail ?? err.title) : 'Could not change the password' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="max-w-sm space-y-4">
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
      <Field label="Current password">
        {(id) => <Input id={id} type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />}
      </Field>
      <Field label="New password" hint="At least 12 characters, not containing your email name">
        {(id, d) => <Input id={id} aria-describedby={d} type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />}
      </Field>
      <Button type="submit" busy={busy}>
        Change password
      </Button>
    </form>
  );
}

export default function AccountPage() {
  return (
    <div>
      <PageHeader title="Account security" />
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-lg border border-line bg-white p-6">
          <h2 className="mb-4 font-semibold text-navy">Two-step verification</h2>
          <MfaSetup />
        </section>
        <section className="rounded-lg border border-line bg-white p-6">
          <h2 className="mb-4 font-semibold text-navy">Email, SMS and WhatsApp</h2>
          <ChannelPreferences />
        </section>
        <section className="rounded-lg border border-line bg-white p-6">
          <h2 className="mb-4 font-semibold text-navy">Password</h2>
          <ChangePassword />
        </section>
      </div>
    </div>
  );
}
