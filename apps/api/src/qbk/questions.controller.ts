import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { withEtag } from '../common/http';
import { parsePage } from '../common/pagination';
import { parse, parseId, parseIfMatch } from '../common/validation';
import * as S from './questions.schemas';
import { QuestionsService } from './questions.service';

const VIEW = ['qbk.question.view', 'qbk.question.manage_own', 'qbk.question.manage_any'];
const MANAGE = ['qbk.question.manage_own', 'qbk.question.manage_any'];

@Controller('questions')
export class QuestionsController {
  constructor(private readonly s: QuestionsService) {}

  @Get() @RequirePermission(...VIEW)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.list(a, { ...parse(S.questionListQuery, q), ...parsePage(q) });
  }

  @Get('subjects/:subjectId') @RequirePermission(...VIEW)
  formOptions(@Access() a: AccessContext, @Param('subjectId') id: string) {
    return this.s.formOptions(a, parseId(id));
  }

  @Post('similar') @HttpCode(200) @RequirePermission(...VIEW)
  similar(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.similar(a, parse(S.similarQuery, b));
  }

  @Get(':id') @RequirePermission(...VIEW)
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.get(a, parseId(id)));
  }

  @Post() @RequirePermission(...MANAGE)
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.create(a, parse(S.questionCreate, b) as S.QuestionCreate));
  }

  @Patch(':id') @RequirePermission(...MANAGE)
  async update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.update(a, parseId(id), parseIfMatch(m), parse(S.questionContent, b)));
  }

  @Post(':id/versions') @RequirePermission(...MANAGE)
  async newVersion(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.newVersion(a, parseId(id), parseIfMatch(m), parse(S.questionContent, b)));
  }

  @Post(':id/approve') @HttpCode(200) @RequirePermission('qbk.question.approve')
  async approve(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.setStatus(a, parseId(id), parseIfMatch(m), 'approved'));
  }

  @Post(':id/retire') @HttpCode(200) @RequirePermission('qbk.question.approve')
  async retire(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.setStatus(a, parseId(id), parseIfMatch(m), 'retired'));
  }
}
