import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NotificationsService } from '../src/ntf/notifications.service';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

// College A's office schedules a staff announcement for tomorrow morning; it stays a draft until
// the run after that time publishes it to staff, as if the office had pressed Publish then.
let t: TestApp;
let w: World;
let instA: Client;
let instC: Client;
let faculty: Client;
const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
const staffNews = async (c: Client, title: string) =>
  ((await c.get('/me/notifications?limit=200')).body.data as { kind: string; title: string }[]).filter((n) => n.kind === 'announcement' && n.title === title);

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instC = await Client.signIn(t, w.users.instAdminC);
  faculty = await Client.signIn(t, w.users.facultyA);
});
afterAll(() => t?.close());

describe('scheduled announcements', () => {
  it('schedules a draft for later and publishes it when the time comes', async () => {
    const title = `Staff meeting ${w.suffix}`;
    const d = await instA.post('/announcements', { institutionId: w.institutions.a, title, body: 'In the seminar hall at 4 pm.', audience: 'staff' });
    expect(d.status).toBe(201);
    const path = `/announcements/${d.body.id}/schedule`;
    expect((await instA.postIf(path, d.body.version, { publishAt: inHours(-1) })).status).toBe(422);
    expect((await instA.postIf(path, d.body.version, { publishAt: inHours(24 * 100) })).status).toBe(422);
    expect((await instA.postIf(path, d.body.version, { publishAt: 'tomorrow' })).status).toBe(422);
    expect((await instC.postIf(path, d.body.version, { publishAt: inHours(20) })).status).toBe(404);
    expect((await faculty.postIf(path, d.body.version, { publishAt: inHours(20) })).status).toBe(403);
    const s = await instA.postIf(path, d.body.version, { publishAt: inHours(20) });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    expect(s.body).toMatchObject({ status: 'draft', scheduledBy: expect.any(String) });
    expect(Date.parse(s.body.publishAt)).toBeGreaterThan(Date.now());

    // Not yet due: nothing goes out.
    await t.app.get(NotificationsService).publishDue();
    expect(await staffNews(faculty, title)).toHaveLength(0);

    // The time comes.
    await owner((c) => c.query(`update ntf.announcements set publish_at = now() - interval '1 minute' where id = $1`, [d.body.id]));
    expect(await t.app.get(NotificationsService).publishDue()).toBeGreaterThanOrEqual(1);
    const after = await instA.get(`/announcements/${d.body.id}`);
    expect(after.body).toMatchObject({ status: 'published', publishedBy: s.body.scheduledBy });
    expect(after.body.recipients).toBeGreaterThan(0);
    expect(await staffNews(faculty, title)).toHaveLength(1);
    expect((await instA.postIf(path, after.body.version, { publishAt: null })).status).toBe(409);
  });

  it('can be taken off the schedule, or published at once', async () => {
    const title = `Exam duty list ${w.suffix}`;
    const d = await instA.post('/announcements', { institutionId: w.institutions.a, title, body: 'See the notice board.', audience: 'staff' });
    const s = await instA.postIf(`/announcements/${d.body.id}/schedule`, d.body.version, { publishAt: inHours(5) });
    const off = await instA.postIf(`/announcements/${d.body.id}/schedule`, s.body.version, { publishAt: null });
    expect(off.body).toMatchObject({ publishAt: null, scheduledBy: null, status: 'draft' });
    await owner((c) => c.query(`update ntf.announcements set publish_at = null where id = $1`, [d.body.id]));
    await t.app.get(NotificationsService).publishDue();
    expect((await instA.get(`/announcements/${d.body.id}`)).body.status).toBe('draft');

    const cur = await instA.get(`/announcements/${d.body.id}`);
    const again = await instA.postIf(`/announcements/${d.body.id}/schedule`, cur.body.version, { publishAt: inHours(5) });
    const now = await instA.postIf(`/announcements/${d.body.id}/publish`, again.body.version);
    expect(now.body).toMatchObject({ status: 'published' });
    expect(await staffNews(faculty, title)).toHaveLength(1);
  });
});
