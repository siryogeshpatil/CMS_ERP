import { z } from 'zod';

const schema = z.object({
  DATABASE_URL: z.string().url(),
  FIELD_ENCRYPTION_KEY: z
    .string()
    .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, base64-encoded'),
  SESSION_IDLE_MINUTES: z.coerce.number().int().min(5).max(240).default(30),
  SESSION_ABSOLUTE_HOURS: z.coerce.number().int().min(1).max(72).default(12),
  COOKIE_SECURE: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  LOCKOUT_THRESHOLD: z.coerce.number().int().min(3).max(20).default(5),
  LOCKOUT_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),
  AUTH_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(10),
  PORT: z.coerce.number().int().default(4000),
  // Base URL of the web app, used in links inside emails.
  WEB_BASE_URL: z.string().url().default('http://localhost:3000'),
  // Development only: when set, outgoing emails are also written here as text files,
  // so invite and reset links can be opened on a local machine without an email server.
  MAIL_OUTBOX_DIR: z.string().optional(),
  // Where uploaded files are kept (a directory on this server). Required in production; point it at
  // durable, backed-up storage.
  FILE_STORAGE_DIR: z.string().min(1).default('local-files'),
  // The largest upload the server reads at all; each assignment sets its own lower limit.
  UPLOAD_MAX_MB: z.coerce.number().int().min(1).max(200).default(50),
  ENABLE_API_DOCS: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

export type AppConfig = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${issues}`);
  }
  if (parsed.data.MAIL_OUTBOX_DIR && env.NODE_ENV === 'production') {
    throw new Error('Invalid configuration: MAIL_OUTBOX_DIR is for development and cannot be used with NODE_ENV=production');
  }
  if (env.NODE_ENV === 'production' && !env.FILE_STORAGE_DIR) {
    throw new Error('Invalid configuration: FILE_STORAGE_DIR must be set in production');
  }
  return parsed.data;
}

export const APP_CONFIG = Symbol('APP_CONFIG');
