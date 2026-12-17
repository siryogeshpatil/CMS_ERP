import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DevMailer } from '../src/auth/mailer';
import { loadConfig } from '../src/common/config';

const base = {
  DATABASE_URL: 'postgres://x@localhost/x',
  FIELD_ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'),
};

describe('development mail outbox', () => {
  it('writes an invite with a link to the web app when MAIL_OUTBOX_DIR is set', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'outbox-'));
    try {
      const mailer = new DevMailer(loadConfig({ ...base, MAIL_OUTBOX_DIR: dir, WEB_BASE_URL: 'http://localhost:3000/' }));
      await mailer.send({ to: 'new.user@college.test', template: 'account_invite', data: { token: 'abc+/=' } });
      const files = await readdir(dir);
      expect(files).toHaveLength(1);
      const text = await readFile(path.join(dir, files[0]), 'utf8');
      expect(text).toContain('To: new.user@college.test');
      expect(text).toContain('http://localhost:3000/reset-password?token=abc%2B%2F%3D');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps messages in memory only when no folder is set', async () => {
    const mailer = new DevMailer(loadConfig(base));
    await mailer.send({ to: 'a@b.test', template: 'password_reset', data: { token: 't' } });
    expect(mailer.outbox).toHaveLength(1);
  });

  it('refuses a mail folder in production', () => {
    expect(() => loadConfig({ ...base, NODE_ENV: 'production', MAIL_OUTBOX_DIR: '/tmp/x' })).toThrow(/MAIL_OUTBOX_DIR/);
  });
});
