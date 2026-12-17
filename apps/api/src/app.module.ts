import { type DynamicModule, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { AuditController } from './audit/audit.controller';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { DevMailer, Mailer } from './auth/mailer';
import { RateLimiter } from './auth/rate-limit';
import { SessionGuard } from './auth/session.guard';
import { APP_CONFIG, type AppConfig } from './common/config';
import { DbService } from './common/db.service';
import { ProblemFilter } from './common/problem.filter';
import { HealthController } from './health.controller';
import { IamController } from './iam/iam.controller';
import { IamService } from './iam/iam.service';
import {
  AffiliationsController,
  AuthoritiesController,
  CampusesController,
  DepartmentsController,
  GroupsController,
  InstitutionsController,
} from './org/org.controller';
import { OrgService } from './org/org.service';

@Module({})
export class AppModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      controllers: [
        HealthController,
        AuthController,
        GroupsController,
        InstitutionsController,
        CampusesController,
        DepartmentsController,
        AuthoritiesController,
        AffiliationsController,
        IamController,
        AuditController,
      ],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        { provide: Mailer, useClass: DevMailer },
        { provide: APP_GUARD, useClass: SessionGuard },
        { provide: APP_FILTER, useClass: ProblemFilter },
        DbService,
        RateLimiter,
        AuthService,
        OrgService,
        IamService,
      ],
    };
  }
}
