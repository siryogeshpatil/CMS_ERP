import { Body, Controller, Get, Headers, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { reasonOf, withEtag } from '../common/http';
import { parsePage } from '../common/pagination';
import { parse, parseId, parseIfMatch } from '../common/validation';
import * as S from './org.schemas';
import { OrgService } from './org.service';

type Q = Record<string, unknown>;

@Controller('groups')
export class GroupsController {
  constructor(private readonly org: OrgService) {}

  @Get() @RequirePermission('org.group.view')
  list(@Access() a: AccessContext, @Query() q: Q) {
    return this.org.listGroups(a, { ...parse(S.groupListQuery, q), ...parsePage(q) });
  }

  @Get(':id') @RequirePermission('org.group.view')
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.org.getGroup(a, parseId(id)));
  }

  @Post() @RequirePermission('org.group.create')
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.org.createGroup(a, parse(S.groupCreate, b)));
  }

  @Patch(':id') @RequirePermission('org.group.update')
  async update(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.org.updateGroup(a, parseId(id), parseIfMatch(m), parse(S.groupUpdate, b), reasonOf(req)));
  }
}

@Controller('institutions')
export class InstitutionsController {
  constructor(private readonly org: OrgService) {}

  @Get() @RequirePermission('org.institution.view')
  list(@Access() a: AccessContext, @Query() q: Q) {
    return this.org.listInstitutions(a, { ...parse(S.institutionListQuery, q), ...parsePage(q) });
  }

  @Get(':id') @RequirePermission('org.institution.view')
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.org.getInstitution(a, parseId(id)));
  }

  @Post() @RequirePermission('org.institution.create')
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.org.createInstitution(a, parse(S.institutionCreate, b)));
  }

  @Patch(':id') @RequirePermission('org.institution.update')
  async update(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    const input = parse(S.institutionUpdate, b);
    return withEtag(res, await this.org.updateInstitution(a, parseId(id), parseIfMatch(m), input, reasonOf(req)));
  }
}

@Controller('campuses')
export class CampusesController {
  constructor(private readonly org: OrgService) {}

  @Get() @RequirePermission('org.campus.view')
  list(@Access() a: AccessContext, @Query() q: Q) {
    return this.org.listCampuses(a, { ...parse(S.childListQuery, q), ...parsePage(q) });
  }

  @Get(':id') @RequirePermission('org.campus.view')
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.org.getCampus(a, parseId(id)));
  }

  @Post() @RequirePermission('org.campus.manage')
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.org.createCampus(a, parse(S.campusCreate, b)));
  }

  @Patch(':id') @RequirePermission('org.campus.manage')
  async update(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.org.updateCampus(a, parseId(id), parseIfMatch(m), parse(S.campusUpdate, b), reasonOf(req)));
  }
}

@Controller('departments')
export class DepartmentsController {
  constructor(private readonly org: OrgService) {}

  @Get() @RequirePermission('org.department.view')
  list(@Access() a: AccessContext, @Query() q: Q) {
    return this.org.listDepartments(a, { ...parse(S.departmentListQuery, q), ...parsePage(q) });
  }

  @Get(':id') @RequirePermission('org.department.view')
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.org.getDepartment(a, parseId(id)));
  }

  @Post() @RequirePermission('org.department.manage')
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.org.createDepartment(a, parse(S.departmentCreate, b)));
  }

  @Patch(':id') @RequirePermission('org.department.manage')
  async update(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    const input = parse(S.departmentUpdate, b);
    return withEtag(res, await this.org.updateDepartment(a, parseId(id), parseIfMatch(m), input, reasonOf(req)));
  }
}

@Controller('universities')
export class AuthoritiesController {
  constructor(private readonly org: OrgService) {}

  @Get() @RequirePermission('org.authority.view')
  list(@Access() a: AccessContext, @Query() q: Q) {
    return this.org.listAuthorities(a, { ...parse(S.authorityListQuery, q), ...parsePage(q) });
  }

  @Get(':id') @RequirePermission('org.authority.view')
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.org.getAuthority(a, parseId(id)));
  }

  @Post() @RequirePermission('org.authority.manage')
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.org.createAuthority(a, parse(S.authorityCreate, b)));
  }

  @Patch(':id') @RequirePermission('org.authority.manage')
  async update(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    const input = parse(S.authorityUpdate, b);
    return withEtag(res, await this.org.updateAuthority(a, parseId(id), parseIfMatch(m), input, reasonOf(req)));
  }
}

@Controller('affiliations')
export class AffiliationsController {
  constructor(private readonly org: OrgService) {}

  @Get() @RequirePermission('org.affiliation.view')
  list(@Access() a: AccessContext, @Query() q: Q) {
    return this.org.listAffiliations(a, { ...parse(S.affiliationListQuery, q), ...parsePage(q) });
  }

  @Get(':id') @RequirePermission('org.affiliation.view')
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.org.getAffiliation(a, parseId(id)));
  }

  @Get(':id/history') @RequirePermission('org.affiliation.view')
  history(@Access() a: AccessContext, @Param('id') id: string) {
    return this.org.affiliationHistory(a, parseId(id));
  }

  @Post() @RequirePermission('org.affiliation.manage')
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.org.createAffiliation(a, parse(S.affiliationCreate, b)));
  }

  @Patch(':id') @RequirePermission('org.affiliation.manage')
  async update(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    const input = parse(S.affiliationUpdate, b);
    return withEtag(res, await this.org.updateAffiliation(a, parseId(id), parseIfMatch(m), input, reasonOf(req)));
  }
}
