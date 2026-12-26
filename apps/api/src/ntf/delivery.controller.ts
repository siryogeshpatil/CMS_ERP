import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { withEtag } from '../common/http';
import { parsePage } from '../common/pagination';
import { parse, parseId, parseIfMatch, uuid } from '../common/validation';
import { DeliveryService, deliveryQuery, languageFields, preferenceFields, previewFields, templateFields, templateUpdate } from './delivery.service';
import { reminderPut, reminderQuery, WaitingRemindersService } from './reminders.service';

const T = 'ntf.template.manage';

/** The kinds of news that can go out, and the placeholders templates may use. */
@Controller('notification-kinds')
export class NotificationKindsController {
  constructor(private readonly s: DeliveryService) {}

  @Get()
  list() {
    return this.s.eventTypes();
  }
}

/** Each institution's email and SMS templates; with no template, nothing goes out on that channel. */
@Controller('notification-templates')
export class NotificationTemplatesController {
  constructor(private readonly s: DeliveryService) {}

  @Get() @RequirePermission(T)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listTemplates(a, parse(z.object({ institutionId: uuid }), q).institutionId);
  }

  @Post('preview') @RequirePermission(T) @HttpCode(200)
  preview(@Body() b: unknown) {
    return this.s.preview(parse(previewFields, b));
  }

  @Post() @RequirePermission(T)
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createTemplate(a, parse(templateFields, b)));
  }

  @Patch(':id') @RequirePermission(T)
  async update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.updateTemplate(a, parseId(id), parseIfMatch(m), parse(templateUpdate, b)));
  }
}

/** The signed-in user's own choice of email and SMS for each kind of news. */
@Controller('me/notification-preferences')
export class MyNotificationPreferencesController {
  constructor(private readonly s: DeliveryService) {}

  @Get()
  list(@Access() a: AccessContext) {
    return this.s.myPreferences(a);
  }

  @Put() @HttpCode(204)
  async set(@Access() a: AccessContext, @Body() b: unknown) {
    await this.s.setPreference(a, parse(preferenceFields, b));
  }

  /** The language messages come in. */
  @Put('language') @HttpCode(204)
  async language(@Access() a: AccessContext, @Body() b: unknown) {
    await this.s.setLanguage(a, parse(languageFields, b).language);
  }
}

/** The email and SMS delivery log. */
@Controller('notification-deliveries')
export class NotificationDeliveriesController {
  constructor(private readonly s: DeliveryService) {}

  @Get() @RequirePermission('ntf.delivery.view', 'ntf.delivery.manage')
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.deliveries(a, { ...parse(deliveryQuery, q), ...parsePage(q) });
  }

  /** Sends what is due now instead of waiting for the background sender. */
  @Post('send-now') @RequirePermission('ntf.delivery.manage') @HttpCode(200)
  sendNow() {
    return this.s.dispatch();
  }

  @Post(':id/retry') @RequirePermission('ntf.delivery.manage') @HttpCode(204)
  async retry(@Access() a: AccessContext, @Param('id') id: string) {
    await this.s.retry(a, parseId(id));
  }
}

/** Each institution's reminders about work left waiting. */
@Controller('notification-reminders')
export class WaitingRemindersController {
  constructor(private readonly s: WaitingRemindersService) {}

  @Get() @RequirePermission(T)
  get(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.get(a, parse(reminderQuery, q).institutionId);
  }

  /** If-Match is the settings' version, or 0 before there are any. */
  @Put() @RequirePermission(T)
  put(@Access() a: AccessContext, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.put(a, parseIfMatch(m), parse(reminderPut, b));
  }

  @Post('run') @HttpCode(200) @RequirePermission(T)
  run(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.run(a, parse(reminderQuery, b).institutionId);
  }
}
