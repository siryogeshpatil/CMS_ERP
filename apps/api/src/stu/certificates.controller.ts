import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { parse, parseId, parseIfMatch } from '../common/validation';
import * as S from './certificates.service';

function pdf(res: Response, f: { filename: string; content: Buffer }) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${f.filename}"`);
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  return new StreamableFile(f.content);
}

/** The certificate templates an institution issues from. */
@Controller('certificate-templates')
export class CertificateTemplatesController {
  constructor(private readonly s: S.StudentCertificatesService) {}

  @Get() @RequirePermission('stu.student.view')
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listTemplates(a, parse(S.institutionQuery, q).institutionId);
  }

  @Post() @RequirePermission('stu.certificate.issue')
  create(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.createTemplate(a, parse(S.templateCreate, b));
  }

  @Patch(':id') @RequirePermission('stu.certificate.issue')
  update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.updateTemplate(a, parseId(id), parseIfMatch(m), parse(S.templatePatch, b));
  }
}

/** A student's certificates. */
@Controller('students/:id/certificates')
export class StudentCertificatesController {
  constructor(private readonly s: S.StudentCertificatesService) {}

  @Get() @RequirePermission('stu.student.view')
  list(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.list(a, parseId(id));
  }

  @Post() @HttpCode(200) @RequirePermission('stu.certificate.issue')
  issue(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.issue(a, parseId(id), parse(S.issuePost, b));
  }
}

@Controller('certificates')
export class CertificateController {
  constructor(private readonly s: S.StudentCertificatesService) {}

  @Get(':id/file') @RequirePermission('stu.student.view')
  async file(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return pdf(res, await this.s.file(a, parseId(id)));
  }

  @Post(':id/cancel') @HttpCode(200) @RequirePermission('stu.certificate.issue')
  cancel(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.cancel(a, parseId(id), parse(S.cancelPost, b).reason);
  }
}

/** The student's own certificates. */
@Controller('me/enrolments/:id/certificates')
export class MyCertificatesController {
  constructor(private readonly s: S.StudentCertificatesService) {}

  @Get() @RequirePermission('portal.self.view')
  list(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.mine(a, parseId(id));
  }

  @Get(':cid/file') @RequirePermission('portal.self.view')
  async file(@Access() a: AccessContext, @Param('id') id: string, @Param('cid') cid: string, @Res({ passthrough: true }) res: Response) {
    return pdf(res, await this.s.myFile(a, parseId(id), parseId(cid)));
  }
}
