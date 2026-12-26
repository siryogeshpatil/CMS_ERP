import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Query, Req, Res, StreamableFile } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { withEtag } from '../common/http';
import { parse, parseId, parseIfMatch, uuid } from '../common/validation';
import { actFields, delegationFields, requestFields, requestQuery, typeFields, typeUpdate, WorkflowService, workflowFields, workflowUpdate } from './workflow.service';

const M = 'wfl.workflow.manage';
const inst = z.object({ institutionId: uuid });

@Controller('workflows')
export class WorkflowsController {
  constructor(private readonly s: WorkflowService) {}

  @Get() @RequirePermission(M)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listWorkflows(a, parse(inst, q).institutionId);
  }

  @Get('roles') @RequirePermission(M)
  roles(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.roles(a, parse(inst, q).institutionId);
  }

  @Post() @RequirePermission(M)
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createWorkflow(a, parse(workflowFields, b)));
  }

  @Patch(':id') @RequirePermission(M)
  async update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.updateWorkflow(a, parseId(id), parseIfMatch(m), parse(workflowUpdate, b)));
  }
}

@Controller('request-types')
export class RequestTypesController {
  constructor(private readonly s: WorkflowService) {}

  @Get() @RequirePermission(M)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listTypes(a, parse(inst, q).institutionId);
  }

  @Post() @RequirePermission(M)
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createType(a, parse(typeFields, b)));
  }

  @Patch(':id') @RequirePermission(M)
  async update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.updateType(a, parseId(id), parseIfMatch(m), parse(typeUpdate, b)));
  }
}

/** Requests: anyone signed in raises the kinds offered to them and follows their own. */
@Controller('requests')
export class RequestsController {
  constructor(private readonly s: WorkflowService) {}

  /** Request types the user may raise. */
  @Get('available')
  available(@Access() a: AccessContext) {
    return this.s.available(a);
  }

  @Get('mine')
  mine(@Access() a: AccessContext) {
    return this.s.mine(a);
  }

  /** Waiting for the user's decision. */
  @Get('approvals')
  approvals(@Access() a: AccessContext) {
    return this.s.approvals(a);
  }

  @Get() @RequirePermission('wfl.request.view')
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.list(a, parse(requestQuery, q));
  }

  @Post()
  async submit(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.submit(a, parse(requestFields, b)));
  }

  /** The certificate or letter issued when the request was approved, as a PDF. */
  @Get(':id/letter')
  async letter(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    const f = await this.s.letter(a, parseId(id));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${f.filename}"`);
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    return new StreamableFile(f.content);
  }

  /** The request body is the file itself; X-File-Name carries its URL-encoded name. */
  @Post(':id/files')
  async addFile(@Access() a: AccessContext, @Param('id') id: string, @Req() req: Request, @Headers('x-file-name') name: string | undefined, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.addFile(a, parseId(id), req.body, name));
  }

  @Get(':id/files/:fid')
  async file(@Access() a: AccessContext, @Param('id') id: string, @Param('fid') fid: string, @Res({ passthrough: true }) res: Response) {
    const f = await this.s.file(a, parseId(id), parseId(fid));
    res.setHeader('Content-Type', f.mediaType);
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`);
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    return new StreamableFile(f.content);
  }

  @Get(':id')
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.get(a, parseId(id)));
  }

  /** approve, reject (with a reason), comment or withdraw; decisions need the current version. */
  @Post(':id/actions') @HttpCode(200)
  async act(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string | undefined, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    const input = parse(actFields, b);
    const version = input.action === 'comment' ? undefined : parseIfMatch(m);
    return withEtag(res, await this.s.act(a, parseId(id), version, input));
  }
}

/** Handing approval steps to a stand-in for a while. */
@Controller('delegations')
export class DelegationsController {
  constructor(private readonly s: WorkflowService) {}

  @Get()
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listDelegations(a, parse(inst, q).institutionId);
  }

  @Get('staff')
  staff(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.staff(a, parse(inst, q).institutionId);
  }

  @Post()
  create(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.createDelegation(a, parse(delegationFields, b));
  }

  @Post(':id/end') @HttpCode(200)
  end(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.revokeDelegation(a, parseId(id));
  }
}
