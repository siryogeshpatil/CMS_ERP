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
  // Email: 'dev' keeps messages in memory (and in MAIL_OUTBOX_DIR when set); 'smtp' sends through
  // SMTP_URL, such as smtps://user:password@smtp.example.com:465, from EMAIL_FROM.
  EMAIL_TRANSPORT: z.enum(['dev', 'smtp']).default('dev'),
  SMTP_URL: z.string().url().optional(),
  EMAIL_FROM: z.string().min(3).optional(),
  // SMS: 'off' skips SMS, 'dev' keeps messages in memory, 'http' posts JSON
  // {to, message, dltTemplateId, sender} to SMS_HTTP_URL with SMS_HTTP_TOKEN as a bearer token,
  // which fits most Indian SMS gateways directly or through a small relay.
  SMS_TRANSPORT: z.enum(['off', 'dev', 'http']).default('dev'),
  SMS_HTTP_URL: z.string().url().optional(),
  SMS_HTTP_TOKEN: z.string().optional(),
  // The 6-character sender ID (header) registered on DLT.
  SMS_SENDER_ID: z.string().regex(/^[A-Za-z0-9]{3,11}$/).optional(),
  // WhatsApp Business: 'off' skips it, 'dev' keeps messages in memory, 'http' posts JSON
  // {to, template, language, parameters} to WHATSAPP_HTTP_URL with WHATSAPP_HTTP_TOKEN as a bearer
  // token, which fits most WhatsApp Business solution providers directly or through a small relay.
  WHATSAPP_TRANSPORT: z.enum(['off', 'dev', 'http']).default('dev'),
  WHATSAPP_HTTP_URL: z.string().url().optional(),
  WHATSAPP_HTTP_TOKEN: z.string().optional(),
  // How often queued email and SMS are sent; 0 turns the background sender off (tests).
  NOTIFY_DISPATCH_SECONDS: z.coerce.number().int().min(0).max(3600).default(30),
  /** How often to look for scheduled reports that are due; 0 turns the scheduler off. */
  REPORT_SCHEDULE_SECONDS: z.coerce.number().int().min(0).max(3600).default(60),
  // Online fee payments. 'off' hides them; 'razorpay' uses Razorpay payment links with the keys
  // below (server-side only, never sent to the browser); 'dev' is a pretend gateway page for a
  // local machine, refused in production.
  PAYMENT_GATEWAY: z.enum(['off', 'dev', 'razorpay']).default('off'),
  RAZORPAY_KEY_ID: z.string().min(5).optional(),
  RAZORPAY_KEY_SECRET: z.string().min(5).optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().min(5).optional(),
  RAZORPAY_API_URL: z.string().url().default('https://api.razorpay.com'),
  // How long a payment link stays open, in minutes (Razorpay needs at least 15).
  PAYMENT_LINK_MINUTES: z.coerce.number().int().min(15).max(10080).default(60),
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
  if (parsed.data.EMAIL_TRANSPORT === 'smtp' && (!parsed.data.SMTP_URL || !parsed.data.EMAIL_FROM)) {
    throw new Error('Invalid configuration: EMAIL_TRANSPORT=smtp needs SMTP_URL and EMAIL_FROM');
  }
  if (parsed.data.WHATSAPP_TRANSPORT === 'http' && !parsed.data.WHATSAPP_HTTP_URL) {
    throw new Error('Invalid configuration: WHATSAPP_TRANSPORT=http needs WHATSAPP_HTTP_URL');
  }
  if (parsed.data.SMS_TRANSPORT === 'http' && (!parsed.data.SMS_HTTP_URL || !parsed.data.SMS_SENDER_ID)) {
    throw new Error('Invalid configuration: SMS_TRANSPORT=http needs SMS_HTTP_URL and SMS_SENDER_ID');
  }
  if (parsed.data.PAYMENT_GATEWAY === 'razorpay' && (!parsed.data.RAZORPAY_KEY_ID || !parsed.data.RAZORPAY_KEY_SECRET || !parsed.data.RAZORPAY_WEBHOOK_SECRET)) {
    throw new Error('Invalid configuration: PAYMENT_GATEWAY=razorpay needs RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET and RAZORPAY_WEBHOOK_SECRET');
  }
  if (parsed.data.PAYMENT_GATEWAY === 'dev' && env.NODE_ENV === 'production') {
    throw new Error('Invalid configuration: PAYMENT_GATEWAY=dev is for development and cannot be used with NODE_ENV=production');
  }
  if (env.NODE_ENV === 'production' && !env.FILE_STORAGE_DIR) {
    throw new Error('Invalid configuration: FILE_STORAGE_DIR must be set in production');
  }
  return parsed.data;
}

export const APP_CONFIG = Symbol('APP_CONFIG');
