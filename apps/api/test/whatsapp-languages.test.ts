import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/common/config';
import { Transport } from '../src/ntf/transport';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

// College A writes its announcement templates in English and Marathi, and a WhatsApp template it
// had approved. Faculty A reads Marathi and turns WhatsApp on; HOD A keeps the defaults.
let t: TestApp;
let w: World;
let instA: Client;
let instB: Client;
let faculty: Client;
let hod: Client;
let transport: Transport;
let mobile = '';

const announce = async (title: string) => {
  const d = await instA.post('/announcements', { institutionId: w.institutions.a, title, body: 'Friday at 16:00.', audience: 'staff' });
  const p = await instA.postIf(`/announcements/${d.body.id}/publish`, d.body.version);
  expect(p.status, JSON.stringify(p.body)).toBe(200);
};
const tpl = (extra: Record<string, unknown>) => instA.post('/notification-templates', { institutionId: w.institutions.a, kind: 'announcement', ...extra });
type Row = { channel: string; language: string | null; status: string; skipReason: string | null; recipient: string };

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  faculty = await Client.signIn(t, w.users.facultyA);
  hod = await Client.signIn(t, w.users.hodA);
  transport = t.app.get(Transport);
  const n = String(Date.now()).slice(-8);
  await owner(async (c) => {
    await c.query(`update iam.users set mobile = $2 where id = $1`, [w.users.facultyA.id, `+9198${n}`]);
    await c.query(`update iam.users set mobile = $2 where id = $1`, [w.users.hodA.id, `+9197${n}`]);
  });
  mobile = `+9198${n}`;
});
afterAll(() => t?.close());

describe('WhatsApp and templates in several languages', () => {
  it('takes a template per language and a WhatsApp template by its approved name', async () => {
    const kinds = (await faculty.get('/notification-kinds')).body;
    expect(kinds.channels).toContain('whatsapp');
    expect(kinds.languages.map((l: { code: string }) => l.code)).toEqual(expect.arrayContaining(['en', 'hi', 'mr']));

    expect((await tpl({ channel: 'email', language: 'en', subject: '{{title}}', body: 'Dear {{name}}, {{body}}' })).status).toBe(201);
    expect((await tpl({ channel: 'email', language: 'mr', subject: '{{title}}', body: 'प्रिय {{name}}, {{body}}' })).status).toBe(201);
    expect((await tpl({ channel: 'email', language: 'mr', subject: 'x', body: 'y' })).status).toBe(409);
    expect((await tpl({ channel: 'email', language: 'xx', subject: 'x', body: 'y' })).status).toBe(422);
    expect((await tpl({ channel: 'whatsapp', language: 'en', body: 'Hello {{name}}: {{title}}' })).status).toBe(422);
    expect((await tpl({ channel: 'whatsapp', language: 'en', body: 'Hello {{name}}', waTemplateName: 'Bad Name' })).status).toBe(422);
    expect((await tpl({ channel: 'whatsapp', language: 'en', body: 'Hi', subject: 'No', waTemplateName: 'staff_notice' })).status).toBe(422);
    expect((await tpl({ channel: 'whatsapp', language: 'en', body: 'x'.repeat(1025), waTemplateName: 'staff_notice' })).status).toBe(422);
    expect((await tpl({ channel: 'email', language: 'en', subject: 'x', body: 'y', waTemplateName: 'staff_notice' })).status).toBe(422);
    const wa = await tpl({ channel: 'whatsapp', language: 'en', body: 'Hello {{name}}, {{institution}} says: {{title}}', waTemplateName: 'staff_notice' });
    expect(wa.status, JSON.stringify(wa.body)).toBe(201);
    expect(wa.body).toMatchObject({ language: 'en', waTemplateName: 'staff_notice' });
    expect((await instB.post('/notification-templates', { institutionId: w.institutions.a, kind: 'announcement', channel: 'whatsapp', body: 'x', waTemplateName: 'x' })).status).toBe(404);

    const pv = await instA.post('/notification-templates/preview', { channel: 'whatsapp', body: 'Hello {{name}}, {{title}}' });
    expect(pv.body.parameters).toEqual(['Asha Patil', 'Results published']);
  });

  it('lets people choose their language and opt in to WhatsApp', async () => {
    const p = (await faculty.get('/me/notification-preferences')).body;
    expect(p.language).toBeNull();
    expect(p.data.find((k: { kind: string }) => k.kind === 'announcement')).toMatchObject({ email: true, sms: true, whatsapp: false });
    expect((await faculty.put('/me/notification-preferences/language', { language: 'zz' })).status).toBe(422);
    expect((await faculty.put('/me/notification-preferences/language', { language: 'mr' })).status).toBe(204);
    expect((await faculty.put('/me/notification-preferences', { kind: 'announcement', channel: 'whatsapp', enabled: true })).status).toBe(204);
    // WhatsApp can be turned off even for messages that cannot be refused elsewhere.
    expect((await faculty.put('/me/notification-preferences', { kind: 'fee.receipt', channel: 'whatsapp', enabled: false })).status).toBe(204);
    expect((await faculty.put('/me/notification-preferences', { kind: 'fee.receipt', channel: 'email', enabled: false })).status).toBe(409);
    const after = (await faculty.get('/me/notification-preferences')).body;
    expect(after.language).toBe('mr');
    expect(after.data.find((k: { kind: string }) => k.kind === 'announcement').whatsapp).toBe(true);
  });

  it('sends each person the template in their language, else the college default, and WhatsApp only to those who opted in', async () => {
    await announce('Staff meeting');
    const rows = (await instA.get(`/notification-deliveries?institutionId=${w.institutions.a}`)).body.data as Row[];
    const of = (who: string, ch: string) => rows.find((r) => r.recipient === who && r.channel === ch);
    expect(of('faculty-a', 'email')).toMatchObject({ language: 'mr', status: 'queued' });
    expect(of('faculty-a', 'whatsapp')).toMatchObject({ language: 'en', status: 'queued' });
    expect(of('hod-a', 'email')).toMatchObject({ language: 'en', status: 'queued' });
    expect(of('hod-a', 'whatsapp')).toMatchObject({ status: 'skipped', skipReason: 'not turned on for WhatsApp by the user' });

    transport.outbox.length = 0;
    expect((await instA.post('/notification-deliveries/send-now', {})).body.failed).toBe(0);
    const mr = transport.outbox.find((m) => m.channel === 'email' && m.to === w.users.facultyA.email);
    expect(mr?.body).toBe('प्रिय faculty-a, Friday at 16:00.');
    const en = transport.outbox.find((m) => m.channel === 'email' && m.to === w.users.hodA.email);
    expect(en?.body).toBe('Dear hod-a, Friday at 16:00.');
    const msg = transport.outbox.find((m) => m.channel === 'whatsapp');
    expect(msg).toMatchObject({ to: mobile, waTemplateName: 'staff_notice', language: 'en' });
    expect(msg?.parameters?.[0]).toBe('faculty-a');
    expect(msg?.parameters?.[2]).toBe('Staff meeting');
    expect(transport.outbox.filter((m) => m.channel === 'whatsapp')).toHaveLength(1);
  });

  it('uses the college default language when it is not English', async () => {
    await owner((c) => c.query(`update org.institutions set default_language = 'mr' where id = $1`, [w.institutions.a]));
    await announce('Second meeting');
    const rows = (await instA.get(`/notification-deliveries?institutionId=${w.institutions.a}`)).body.data as Row[];
    const hodEmail = rows.find((r) => r.recipient === 'hod-a' && r.channel === 'email');
    expect(hodEmail?.language).toBe('mr');
    // No WhatsApp template in Marathi, so nobody gets WhatsApp for this one.
    expect(rows.filter((r) => r.channel === 'whatsapp' && r.recipient === 'faculty-a')).toHaveLength(1);
    expect((await hod.get('/me/notification-preferences')).status).toBe(200);
    // Leave nothing queued for the stories after this one.
    await instA.post('/notification-deliveries/send-now', {});
  });
});

describe('the WhatsApp provider', () => {
  it('posts the approved template, its language and parameters with the server token', async () => {
    const tr = new Transport(
      loadConfig({ DATABASE_URL: 'postgres://x@localhost/x', FIELD_ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'), WHATSAPP_TRANSPORT: 'http', WHATSAPP_HTTP_URL: 'https://wa.example.test/send', WHATSAPP_HTTP_TOKEN: 'wa-secret' }),
    );
    const real = globalThis.fetch;
    const calls: { url: string; init: RequestInit }[] = [];
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ messages: [{ id: 'wamid.1' }] }), { status: 200 });
    }) as unknown as typeof fetch;
    try {
      const ref = await tr.send({ channel: 'whatsapp', to: '+919800000000', body: 'Hi', waTemplateName: 'staff_notice', language: 'mr', parameters: ['Asha', 'Meeting'] });
      expect(ref).toBe('wamid.1');
      expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer wa-secret');
      expect(JSON.parse(calls[0].init.body as string)).toEqual({ to: '+919800000000', template: 'staff_notice', language: 'mr', parameters: ['Asha', 'Meeting'] });
    } finally {
      globalThis.fetch = real;
    }
    expect(() => loadConfig({ DATABASE_URL: 'postgres://x@localhost/x', FIELD_ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'), WHATSAPP_TRANSPORT: 'http' })).toThrow(/WHATSAPP_HTTP_URL/);
  });
});
