import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/common/config';
import { renderTemplate, Transport } from '../src/ntf/transport';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let instA: Client;
let instB: Client;
let faculty: Client;
let hod: Client;
let transport: Transport;

type Delivery = { id: string; kind: string; channel: string; status: string; skipReason: string | null; to: string; recipient: string; attempts: number; lastError: string | null };
const log = async (c: Client, q = '') => {
  const r = await c.get(`/notification-deliveries?institutionId=${w.institutions.a}${q}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as { data: Delivery[]; lastSevenDays: Record<string, number>; canManage: boolean };
};
const announce = async (title: string) => {
  const d = await instA.post('/announcements', { institutionId: w.institutions.a, title, body: 'Friday at 16:00 in the board room.', audience: 'staff' });
  const p = await instA.postIf(`/announcements/${d.body.id}/publish`, d.body.version);
  expect(p.status, JSON.stringify(p.body)).toBe(200);
  return p.body as { id: string; version: number };
};
const email = { institutionId: '', kind: 'announcement', channel: 'email', subject: '{{institution}}: {{title}}', body: 'Dear {{name}},\n\n{{body}}\n\n{{link}}' };
const sms = { institutionId: '', kind: 'announcement', channel: 'sms', body: '{{institution}}: {{title}}. {{body}}', dltTemplateId: '1107161234567890123' };

beforeAll(async () => {
  t = await startApp({ WEB_BASE_URL: 'https://erp.college.test' });
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  faculty = await Client.signIn(t, w.users.facultyA);
  hod = await Client.signIn(t, w.users.hodA);
  transport = t.app.get(Transport);
  email.institutionId = w.institutions.a;
  sms.institutionId = w.institutions.a;
  await owner((c) => c.query(`update iam.users set mobile = $2 where id = $1`, [w.users.facultyA.id, `+9198${String(Date.now()).slice(-8)}`]));
});

afterAll(() => t?.close());

describe('templates (NTF-01)', () => {
  it('lets an institution write a template per kind and channel, checked for its channel', async () => {
    const kinds = (await faculty.get('/notification-kinds')).body;
    expect(kinds.placeholders).toEqual(['name', 'title', 'body', 'link', 'institution']);
    expect(kinds.data.find((k: { kind: string }) => k.kind === 'fee.receipt')).toMatchObject({ canOptOut: false });

    expect((await instA.post('/notification-templates', { ...email, subject: null })).status).toBe(422);
    const bad = await instA.post('/notification-templates', { ...email, body: 'Hi {{student}}' });
    expect(bad.status).toBe(422);
    expect(JSON.stringify(bad.body)).toContain('{{student}} is not a placeholder');
    expect((await instA.post('/notification-templates', { ...sms, dltTemplateId: undefined })).status).toBe(422);
    expect((await instA.post('/notification-templates', { ...sms, body: 'x'.repeat(501) })).status).toBe(422);
    expect((await instA.post('/notification-templates', { ...email, kind: 'nothing.here' })).status).toBe(422);
    expect((await faculty.post('/notification-templates', email)).status).toBe(403);
    expect((await instB.post('/notification-templates', email)).status).toBe(404);

    const e = await instA.post('/notification-templates', email);
    expect(e.status, JSON.stringify(e.body)).toBe(201);
    expect((await instA.post('/notification-templates', email)).status).toBe(409);
    const s = await instA.post('/notification-templates', sms);
    expect(s.status, JSON.stringify(s.body)).toBe(201);
    expect((await instA.get(`/notification-templates?institutionId=${w.institutions.a}`)).body.data.map((x: { channel: string }) => x.channel)).toEqual(['email', 'sms']);
    expect((await instB.get(`/notification-templates?institutionId=${w.institutions.a}`)).status).toBe(404);

    // Edits keep to the channel's rules and need the current version.
    expect((await instA.patch(`/notification-templates/${s.body.id}`, { body: 'x', subject: 'Not for SMS', dltTemplateId: sms.dltTemplateId }, s.body.version)).status).toBe(422);
    expect((await instA.patch(`/notification-templates/${e.body.id}`, { subject: email.subject, body: email.body }, e.body.version + 1)).status).toBe(412);
    const upd = await instA.patch(`/notification-templates/${e.body.id}`, { subject: email.subject, body: `${email.body}\n\nThe office` }, e.body.version);
    expect(upd.status).toBe(200);
    expect(upd.body.version).toBe(e.body.version + 1);
  });

  it('previews a template with sample values and counts SMS parts', async () => {
    const p = await instA.post('/notification-templates/preview', { channel: 'sms', body: '{{title}} for {{name}}: {{link}}' });
    expect(p.status).toBe(200);
    expect(p.body).toMatchObject({ body: 'Results published for Asha Patil: https://erp.college.test/portal/results', smsParts: 1, issues: [] });
    expect((await instA.post('/notification-templates/preview', { channel: 'sms', body: 'परिणाम '.repeat(12) })).body.smsParts).toBe(2);
    expect((await instA.post('/notification-templates/preview', { channel: 'email', subject: '{{x}}', body: 'b' })).body.issues).toEqual(['{{x}} is not a placeholder']);
  });
});

describe('preferences and delivery (NTF-01)', () => {
  it('lets each user turn email or SMS off, except for news that cannot be refused', async () => {
    const mine = (await faculty.get('/me/notification-preferences')).body;
    expect(mine.hasMobile).toBe(true);
    expect(mine.data.find((k: { kind: string }) => k.kind === 'announcement')).toMatchObject({ email: true, sms: true, canOptOut: true });
    expect((await faculty.put('/me/notification-preferences', { kind: 'fee.receipt', channel: 'sms', enabled: false })).status).toBe(409);
    expect((await faculty.put('/me/notification-preferences', { kind: 'announcement', channel: 'email', enabled: false })).status).toBe(204);
    expect((await faculty.get('/me/notification-preferences')).body.data.find((k: { kind: string }) => k.kind === 'announcement')).toMatchObject({ email: false, sms: true });
    expect((await hod.get('/me/notification-preferences')).body.hasMobile).toBe(false);
  });

  it('queues email and SMS for each recipient, logs what is skipped and why, and sends', async () => {
    await announce('Staff meeting');
    const rows = (await log(instA)).data;
    const of = (who: string, ch: string) => rows.find((r) => r.recipient === who && r.channel === ch);
    expect(of('faculty-a', 'email')).toMatchObject({ status: 'skipped', skipReason: 'turned off by the user' });
    expect(of('faculty-a', 'sms')).toMatchObject({ status: 'queued' });
    expect(of('faculty-a', 'sms')?.to).toMatch(/^\*+\d{4}$/);
    expect(of('hod-a', 'email')).toMatchObject({ status: 'queued' });
    expect(of('hod-a', 'email')?.to).toMatch(/^.\*\*\*@/);
    expect(of('hod-a', 'sms')).toMatchObject({ status: 'skipped', skipReason: 'no mobile number on the account' });
    // The log never holds the message itself.
    expect(JSON.stringify(rows)).not.toContain('board room');

    expect((await faculty.get(`/notification-deliveries?institutionId=${w.institutions.a}`)).status).toBe(403);
    expect((await instB.get(`/notification-deliveries?institutionId=${w.institutions.a}`)).status).toBe(404);
    expect((await faculty.post('/notification-deliveries/send-now', {})).status).toBe(403);

    transport.outbox.length = 0;
    const sent = await instA.post('/notification-deliveries/send-now', {});
    expect(sent.status).toBe(200);
    expect(sent.body.failed).toBe(0);
    const hodMail = transport.outbox.find((m) => m.channel === 'email' && m.to === w.users.hodA.email);
    expect(hodMail?.subject).toMatch(/: Staff meeting$/);
    expect(hodMail?.body).toBe('Dear hod-a,\n\nFriday at 16:00 in the board room.\n\n\n\nThe office');
    const text = transport.outbox.find((m) => m.channel === 'sms');
    expect(text).toMatchObject({ dltTemplateId: sms.dltTemplateId });
    expect(text?.body).toMatch(/: Staff meeting\. Friday at 16:00 in the board room\.$/);
    expect(transport.outbox.some((m) => m.channel === 'email' && m.to === w.users.facultyA.email)).toBe(false);

    const after = await log(instA, '&status=sent');
    expect(after.data.length).toBe(sent.body.sent);
    expect(after.data.every((r) => r.attempts === 1)).toBe(true);
    expect(after.lastSevenDays.sent).toBe(sent.body.sent);
    expect(after.canManage).toBe(true);
    expect((await log(instA, '&channel=sms&status=sent')).data.map((r) => r.recipient)).toEqual(['faculty-a']);
  });

  it('retries with back-off, gives up after five tries, and can be sent again by hand', async () => {
    await announce('Fire drill');
    transport.failNext = { count: 1000, error: 'connect ECONNREFUSED smtp.college.test:465' };
    for (let i = 0; i < 5; i++) {
      await instA.post('/notification-deliveries/send-now', {});
      const q = await log(instA, '&status=queued');
      if (i === 0) {
        expect(q.data.length).toBeGreaterThan(0);
        expect(q.data[0]).toMatchObject({ attempts: 1, lastError: 'connect ECONNREFUSED smtp.college.test:465' });
        // Not due again yet.
        expect((await instA.post('/notification-deliveries/send-now', {})).body).toEqual({ sent: 0, failed: 0 });
      }
      await owner((c) => c.query(`update ntf.deliveries set next_attempt_at = now() where institution_id = $1 and status = 'queued'`, [w.institutions.a]));
    }
    transport.failNext = null;
    const failed = (await log(instA, '&status=failed')).data;
    expect(failed.length).toBeGreaterThan(0);
    expect(failed.every((r) => r.attempts === 5)).toBe(true);
    expect((await log(instA, '&status=queued')).data).toEqual([]);

    expect((await faculty.post(`/notification-deliveries/${failed[0].id}/retry`, {})).status).toBe(403);
    expect((await instB.post(`/notification-deliveries/${failed[0].id}/retry`, {})).status).toBe(404);
    expect((await instA.post(`/notification-deliveries/${failed[0].id}/retry`, {})).status).toBe(204);
    expect((await instA.post(`/notification-deliveries/${failed[0].id}/retry`, {})).status).toBe(409);
    expect((await instA.post('/notification-deliveries/send-now', {})).body).toEqual({ sent: 1, failed: 0 });
  });

  it('does not send what was taken back, nor on a template that was switched off', async () => {
    const a = await announce('Cancelled meeting');
    const wd = await instA.postIf(`/announcements/${a.id}/withdraw`, a.version);
    expect(wd.status).toBe(200);
    const skipped = (await log(instA, '&status=skipped')).data.filter((r) => r.skipReason === 'withdrawn before it was sent');
    expect(skipped.length).toBeGreaterThan(0);

    const tpl = (await instA.get(`/notification-templates?institutionId=${w.institutions.a}`)).body.data.find((x: { channel: string }) => x.channel === 'sms');
    await announce('Late notice');
    expect((await instA.patch(`/notification-templates/${tpl.id}`, { body: tpl.body, dltTemplateId: tpl.dltTemplateId, active: false }, tpl.version)).status).toBe(200);
    transport.outbox.length = 0;
    await instA.post('/notification-deliveries/send-now', {});
    expect(transport.outbox.some((m) => m.channel === 'sms')).toBe(false);
    expect((await log(instA)).data.find((r) => r.channel === 'sms' && r.status === 'skipped' && r.skipReason?.includes('no longer available'))).toBeTruthy();
  });

  it('audits templates and preference changes', async () => {
    const rows = await owner(
      async (c) =>
        (await c.query(`select action, entity_type from ops.audit_logs where (entity_type = 'ntf.templates' and group_id = $1) or (action = 'ntf.preference_set' and actor_id = $2)`, [w.groups.g1, w.users.facultyA.id])).rows,
    );
    expect(rows.some((r) => r.entity_type === 'ntf.templates')).toBe(true);
    expect(rows.some((r) => r.action === 'ntf.preference_set')).toBe(true);
  });
});

describe('transport set-up', () => {
  const base = { DATABASE_URL: 'postgres://x@localhost/x', FIELD_ENCRYPTION_KEY: Buffer.alloc(32).toString('base64') };
  it('needs the provider details for SMTP and the SMS gateway', () => {
    expect(() => loadConfig({ ...base, EMAIL_TRANSPORT: 'smtp' })).toThrow(/SMTP_URL and EMAIL_FROM/);
    expect(() => loadConfig({ ...base, SMS_TRANSPORT: 'http', SMS_HTTP_URL: 'https://sms.example.test/send' })).toThrow(/SMS_SENDER_ID/);
    expect(loadConfig({ ...base, EMAIL_TRANSPORT: 'smtp', SMTP_URL: 'smtps://u:p@smtp.example.test:465', EMAIL_FROM: 'office@college.test' }).EMAIL_TRANSPORT).toBe('smtp');
  });

  it('fills only known placeholders', () => {
    expect(renderTemplate('{{ name }} / {{title}} / {{other}}', { name: 'A', title: 'B' })).toBe('A / B / {{other}}');
  });

  it('posts SMS to the configured gateway', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ id: 'gw-42' }), { status: 200 });
    }) as typeof fetch;
    try {
      const tr = new Transport(
        loadConfig({ ...base, SMS_TRANSPORT: 'http', SMS_HTTP_URL: 'https://sms.example.test/send', SMS_HTTP_TOKEN: 'secret-token', SMS_SENDER_ID: 'CLGOFF' }),
      );
      expect(await tr.send({ channel: 'sms', to: '+919800000000', body: 'Hello', dltTemplateId: '1107161234567890123' })).toBe('gw-42');
      expect(calls[0].url).toBe('https://sms.example.test/send');
      expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer secret-token');
      expect(JSON.parse(calls[0].init.body as string)).toEqual({ to: '+919800000000', message: 'Hello', dltTemplateId: '1107161234567890123', sender: 'CLGOFF' });
      globalThis.fetch = (async () => new Response('quota exceeded', { status: 429 })) as unknown as typeof fetch;
      await expect(tr.send({ channel: 'sms', to: '+919800000000', body: 'Hello' })).rejects.toThrow('SMS gateway answered 429: quota exceeded');
    } finally {
      globalThis.fetch = real;
    }
    const off = new Transport(loadConfig({ ...base, SMS_TRANSPORT: 'off', WHATSAPP_TRANSPORT: 'off' }));
    expect(off.channels()).toEqual(['email']);
  });
});
