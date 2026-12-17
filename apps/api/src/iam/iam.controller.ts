import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { reasonOf, withEtag } from '../common/http';
import { parsePage } from '../common/pagination';
import { parse, parseId, parseIfMatch } from '../common/validation';
import * as S from './iam.schemas';
import { IamService } from './iam.service';

type Q = Record<string, unknown>;

@Controller('iam')
export class IamController {
  constructor(private readonly iam: IamService) {}

  @Get('users') @RequirePermission('iam.user.view')
  listUsers(@Access() a: AccessContext, @Query() q: Q) {
    return this.iam.listUsers(a, { ...parse(S.userListQuery, q), ...parsePage(q) });
  }

  @Get('users/:id') @RequirePermission('iam.user.view')
  async getUser(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.iam.getUser(a, parseId(id)));
  }

  @Post('users') @RequirePermission('iam.user.manage')
  async createUser(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.iam.createUser(a, parse(S.userCreate, b)));
  }

  @Patch('users/:id') @RequirePermission('iam.user.manage')
  async updateUser(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.iam.updateUser(a, parseId(id), parseIfMatch(m), parse(S.userUpdate, b), reasonOf(req)));
  }

  @Post('users/:id/unlock') @HttpCode(200) @RequirePermission('iam.user.manage')
  unlock(@Access() a: AccessContext, @Param('id') id: string) {
    return this.iam.unlockUser(a, parseId(id));
  }

  @Get('permissions') @RequirePermission('iam.role.view')
  permissions(@Access() a: AccessContext) {
    return this.iam.listPermissions(a);
  }

  @Get('roles') @RequirePermission('iam.role.view')
  roles(@Access() a: AccessContext, @Query() q: Q) {
    return this.iam.listRoles(a, { ...parse(S.roleListQuery, q), ...parsePage(q) });
  }

  @Get('roles/:id') @RequirePermission('iam.role.view')
  role(@Access() a: AccessContext, @Param('id') id: string) {
    return this.iam.getRole(a, parseId(id));
  }

  @Post('roles') @RequirePermission('iam.role.manage')
  createRole(@Access() a: AccessContext, @Body() b: unknown) {
    return this.iam.createRole(a, parse(S.roleCreate, b));
  }

  @Put('roles/:id/permissions') @RequirePermission('iam.role.manage')
  setPermissions(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.iam.setRolePermissions(a, parseId(id), parse(S.rolePermissions, b).permissions);
  }

  @Get('assignments') @RequirePermission('iam.assignment.view')
  assignments(@Access() a: AccessContext, @Query() q: Q) {
    return this.iam.listAssignments(a, { ...parse(S.assignmentListQuery, q), ...parsePage(q) });
  }

  @Post('assignments') @RequirePermission('iam.assignment.manage')
  assign(@Access() a: AccessContext, @Body() b: unknown) {
    return this.iam.createAssignment(a, parse(S.assignmentCreate, b));
  }

  @Post('assignments/:id/revoke') @HttpCode(200) @RequirePermission('iam.assignment.manage')
  revoke(@Access() a: AccessContext, @Param('id') id: string, @Req() req: Request) {
    return this.iam.revokeAssignment(a, parseId(id), reasonOf(req));
  }
}
