import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { parse, parseId, parseIfMatch, uuid } from '../common/validation';
import * as S from './attainment.service';
import { AttainmentService } from './attainment.service';

const VIEW = ['obe.attainment.view', 'obe.mapping.manage', 'obe.settings.manage'];

@Controller('attainment')
export class AttainmentController {
  constructor(private readonly s: AttainmentService) {}

  @Get('settings') @RequirePermission(...VIEW)
  settings(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.getSettings(a, parse(z.object({ institutionId: uuid }), q).institutionId);
  }

  @Put('settings') @RequirePermission('obe.settings.manage')
  putSettings(@Access() a: AccessContext, @Headers('if-match') m: string | undefined, @Body() b: unknown) {
    return this.s.putSettings(a, m ? parseIfMatch(m) : null, parse(S.settingsPut, b));
  }

  @Get('schemes') @RequirePermission(...VIEW)
  schemes(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listSchemes(a, parse(S.schemeQuery, q));
  }

  @Get('schemes/:id') @RequirePermission(...VIEW)
  scheme(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.scheme(a, parseId(id));
  }

  @Put('schemes/:id/components/:cid/outcomes') @RequirePermission('obe.mapping.manage')
  map(@Access() a: AccessContext, @Param('id') id: string, @Param('cid') cid: string, @Body() b: unknown) {
    const m = parse(S.mappingPut, b);
    return this.s.mapComponent(a, parseId(id), parseId(cid), m.coIds, m.fromQuestions);
  }

  @Put('schemes/:id/components/:cid/parts') @RequirePermission('obe.mapping.manage')
  parts(@Access() a: AccessContext, @Param('id') id: string, @Param('cid') cid: string, @Body() b: unknown) {
    return this.s.setParts(a, parseId(id), parseId(cid), parse(S.partsPut, b).parts);
  }

  @Get('programme') @RequirePermission(...VIEW)
  programme(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.programme(a, parse(S.programmeView, q));
  }

  @Get('freezes') @RequirePermission(...VIEW)
  freezes(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.freezes(a, parse(S.programmeQuery, q));
  }

  @Post('freezes') @HttpCode(200) @RequirePermission('obe.settings.manage')
  freeze(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.freeze(a, parse(S.freezePost, b));
  }

  @Post('freezes/:id/unfreeze') @HttpCode(200) @RequirePermission('obe.settings.manage')
  unfreeze(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.unfreeze(a, parseId(id), parseIfMatch(m), parse(S.unfreezePost, b).reason);
  }

  @Put('po-indirect') @RequirePermission('obe.settings.manage')
  putIndirect(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.putIndirect(a, parse(S.indirectPut, b));
  }

  @Delete('po-indirect/:id') @HttpCode(204) @RequirePermission('obe.settings.manage')
  async removeIndirect(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    await this.s.removeIndirect(a, parseId(id), parseIfMatch(m));
  }
}
