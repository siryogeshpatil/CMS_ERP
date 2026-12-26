import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Query, Req, Res, StreamableFile } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { parse, parseId, parseIfMatch } from '../common/validation';
import * as S from './documents.service';

function download(res: Response, f: { content: Buffer; mediaType: string; name: string }) {
  res.setHeader('Content-Type', f.mediaType);
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  return new StreamableFile(f.content);
}

/** The document types an institution keeps on student records. */
@Controller('document-types')
export class DocumentTypesController {
  constructor(private readonly s: S.StudentDocumentsService) {}

  @Get() @RequirePermission('stu.student.view')
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listTypes(a, parse(S.institutionQuery, q).institutionId);
  }

  @Post() @RequirePermission('stu.document.manage')
  create(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.createType(a, parse(S.typeCreate, b));
  }

  @Patch(':id') @RequirePermission('stu.document.manage')
  update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.updateType(a, parseId(id), parseIfMatch(m), parse(S.typePatch, b));
  }
}

/** A student's documents. The upload body is the file itself; X-File-Name carries its name. */
@Controller('students/:id/documents')
export class StudentDocumentsController {
  constructor(private readonly s: S.StudentDocumentsService) {}

  @Get() @RequirePermission('stu.document.view')
  list(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.list(a, parseId(id));
  }

  @Post() @HttpCode(200) @RequirePermission('stu.document.manage')
  upload(@Access() a: AccessContext, @Param('id') id: string, @Query() q: Record<string, unknown>, @Req() req: Request, @Headers('x-file-name') name?: string) {
    return this.s.upload(a, parseId(id), parse(S.uploadQuery, q).typeId, req.body, name);
  }
}

@Controller('student-documents')
export class StudentDocumentController {
  constructor(private readonly s: S.StudentDocumentsService) {}

  @Get('pending') @RequirePermission('stu.document.view')
  pending(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.pending(a, parse(S.institutionQuery, q).institutionId);
  }

  /** Sends the institution's due expiry reminders now. */
  @Post('send-reminders') @HttpCode(200) @RequirePermission('stu.document.manage')
  remind(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.remindNow(a, parse(S.institutionQuery, q).institutionId);
  }

  @Get(':id/file') @RequirePermission('stu.document.view')
  async file(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return download(res, await this.s.file(a, parseId(id)));
  }

  @Post(':id/accept') @HttpCode(200) @RequirePermission('stu.document.manage')
  accept(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.decide(a, parseId(id), parseIfMatch(m), 'accepted', null, parse(S.acceptPost, b ?? {}).validUntil);
  }

  @Post(':id/reject') @HttpCode(200) @RequirePermission('stu.document.manage')
  reject(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.decide(a, parseId(id), parseIfMatch(m), 'rejected', parse(S.rejectPost, b).note);
  }
}

/** The student's own documents. */
@Controller('me/enrolments/:id/documents')
export class MyDocumentsController {
  constructor(private readonly s: S.StudentDocumentsService) {}

  @Get() @RequirePermission('portal.self.view')
  list(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.mine(a, parseId(id));
  }

  @Post() @HttpCode(200) @RequirePermission('portal.self.view')
  upload(@Access() a: AccessContext, @Param('id') id: string, @Query() q: Record<string, unknown>, @Req() req: Request, @Headers('x-file-name') name?: string) {
    return this.s.uploadMine(a, parseId(id), parse(S.uploadQuery, q).typeId, req.body, name);
  }

  @Get(':did/file') @RequirePermission('portal.self.view')
  async file(@Access() a: AccessContext, @Param('id') id: string, @Param('did') did: string, @Res({ passthrough: true }) res: Response) {
    return download(res, await this.s.myFile(a, parseId(id), parseId(did)));
  }
}
