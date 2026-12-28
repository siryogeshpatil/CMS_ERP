import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import type { NextFunction, Request, Response } from 'express';
import { AppModule } from './app.module';
import type { AppConfig } from './common/config';

/** Builds the HTTP app; shared by main.ts and the integration tests. */
export async function createApp(config: AppConfig): Promise<INestApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(config), {
    logger: process.env.NODE_ENV === 'test' ? ['error'] : ['log', 'warn', 'error'],
  });
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(cookieParser());
  // File uploads send the file itself as the body, on upload routes only.
  app.useBodyParser('raw', {
    limit: `${config.UPLOAD_MAX_MB}mb`,
    type: (req: { method?: string; url?: string; originalUrl?: string }) =>
      req.method === 'POST' &&
      /^\/api\/v1\/(me\/enrolments\/[^/]+\/assignments\/[^/]+\/files|assignments\/[^/]+\/attachments|me\/enrolments\/[^/]+\/grievances\/[^/]+\/files|me\/hr\/[^/]+\/grievances\/[^/]+\/files|public\/application-grievances\/[^/]+\/files|requests\/[^/]+\/files|announcements\/[^/]+\/files|me\/enrolments\/[^/]+\/documents|me\/enrolments\/[^/]+\/placements\/resumes|placement-offers\/[^/]+\/letter|students\/[^/]+\/documents|accreditation\/files|applications\/[^/]+\/documents|public\/application-documents|imports\/check|me\/hr\/(records\/[a-z]+|leave)\/[^/]+\/file|staff-records\/[a-z]+\/[^/]+\/file|leave-requests\/[^/]+\/file|staff\/[^/]+\/photo|questions\/[^/]+\/image|payments\/razorpay\/webhook)$/.test((req.originalUrl ?? req.url ?? '').split('?')[0]),
  });
  app.useBodyParser('json', { limit: '1mb' });
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.setGlobalPrefix('api/v1');
  app.enableShutdownHooks();
  return app;
}
