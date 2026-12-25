import { Injectable } from '@nestjs/common';
import type { AccessContext, Target } from '../auth/access';
import { filter, getRow, insertRow, listRows, type TableDef, updateRow } from '../common/crud';
import { DbService, type Tx } from '../common/db.service';
import { forbidden, unprocessable } from '../common/problem';
import type * as S from './org.schemas';

export const GROUPS: TableDef = {
  table: 'org.groups',
  fields: { code: 'code', name: 'name', settings: 'settings', status: 'status' },
  jsonFields: ['settings'],
};
export const INSTITUTIONS: TableDef = {
  table: 'org.institutions',
  fields: {
    groupId: 'group_id', code: 'code', name: 'name', institutionType: 'institution_type',
    aisheCode: 'aishe_code', address: 'address', timezone: 'timezone', defaultLanguage: 'default_language', status: 'status',
  },
  jsonFields: ['address'],
};
export const CAMPUSES: TableDef = {
  table: 'org.campuses',
  fields: { groupId: 'group_id', institutionId: 'institution_id', code: 'code', name: 'name', address: 'address', status: 'status' },
  jsonFields: ['address'],
};
export const DEPARTMENTS: TableDef = {
  table: 'org.departments',
  fields: {
    groupId: 'group_id', institutionId: 'institution_id', campusId: 'campus_id', code: 'code', name: 'name', status: 'status',
  },
};
export const AUTHORITIES: TableDef = {
  table: 'org.awarding_authorities',
  fields: {
    groupId: 'group_id', authorityType: 'authority_type', code: 'code', name: 'name', state: 'state',
    website: 'website', status: 'status',
  },
};
export const AFFILIATIONS: TableDef = {
  table: 'org.affiliations',
  fields: {
    groupId: 'group_id', institutionId: 'institution_id', authorityId: 'authority_id', coverageCode: 'coverage_code',
    affiliationNo: 'affiliation_no', approvalRef: 'approval_ref', registrationNo: 'registration_no',
    validFrom: 'valid_from', validTo: 'valid_to', sanctionedIntake: 'sanctioned_intake', status: 'status', notes: 'notes',
  },
};

type Row = { id: string; version: number; [k: string]: unknown };
type ListQuery = { limit: number; cursor?: string };

@Injectable()
export class OrgService {
  constructor(private readonly db: DbService) {}

  // ---------------------------------------------------------------- groups

  listGroups(access: AccessContext, q: S.GroupListQuery & ListQuery) {
    return this.db.tx(access, (tx) => {
      const f = filter();
      f.add((p) => `status = ${p}::org.record_status`, q.status);
      f.add((p) => `name ilike '%' || ${p} || '%'`, q.q);
      return listRows<Row>(tx, GROUPS, f, q);
    });
  }

  getGroup(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const row = await getRow<Row>(tx, GROUPS, id, 'Group');
      access.assert('org.group.view', { groupId: id });
      return row;
    });
  }

  createGroup(access: AccessContext, input: S.GroupCreate) {
    access.assert('org.group.create');
    if (!access.isPlatform) throw forbidden('Only platform administrators create groups');
    return this.db.tx(access, (tx) => insertRow<Row>(tx, GROUPS, input, access.user.id));
  }

  updateGroup(access: AccessContext, id: string, version: number, input: S.GroupUpdate, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        await getRow(tx, GROUPS, id, 'Group', true);
        access.assert('org.group.update', { groupId: id });
        return updateRow<Row>(tx, GROUPS, id, version, input, 'Group');
      },
      { reason },
    );
  }

  // ---------------------------------------------------------- institutions

  listInstitutions(access: AccessContext, q: S.InstitutionListQuery & ListQuery) {
    return this.db.tx(access, (tx) => {
      const f = filter();
      f.add((p) => `group_id = ${p}`, q.groupId);
      f.add((p) => `status = ${p}::org.record_status`, q.status);
      f.add((p) => `name ilike '%' || ${p} || '%'`, q.q);
      return listRows<Row>(tx, INSTITUTIONS, f, q);
    });
  }

  getInstitution(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const row = await getRow<Row>(tx, INSTITUTIONS, id, 'Institution');
      access.assert('org.institution.view', { groupId: row.groupId as string, institutionId: id });
      return row;
    });
  }

  createInstitution(access: AccessContext, input: S.InstitutionCreate) {
    return this.db.tx(access, async (tx) => {
      access.assert('org.institution.create', { groupId: input.groupId });
      return insertRow<Row>(tx, INSTITUTIONS, input, access.user.id);
    });
  }

  updateInstitution(access: AccessContext, id: string, version: number, input: S.InstitutionUpdate, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const row = await getRow<Row>(tx, INSTITUTIONS, id, 'Institution', true);
        access.assert('org.institution.update', { groupId: row.groupId as string, institutionId: id });
        return updateRow<Row>(tx, INSTITUTIONS, id, version, input, 'Institution');
      },
      { reason },
    );
  }

  // -------------------------------------------------------------- campuses

  listCampuses(access: AccessContext, q: S.ChildListQuery & ListQuery) {
    return this.db.tx(access, (tx) => {
      const f = filter();
      f.add((p) => `institution_id = ${p}`, q.institutionId);
      f.add((p) => `status = ${p}::org.record_status`, q.status);
      f.add((p) => `name ilike '%' || ${p} || '%'`, q.q);
      return listRows<Row>(tx, CAMPUSES, f, q);
    });
  }

  getCampus(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const row = await getRow<Row>(tx, CAMPUSES, id, 'Campus');
      access.assert('org.campus.view', targetOf(row, { campusId: id }));
      return row;
    });
  }

  createCampus(access: AccessContext, input: S.CampusCreate) {
    return this.db.tx(access, async (tx) => {
      const inst = await this.institutionTarget(tx, input.institutionId);
      access.assert('org.campus.manage', inst);
      return insertRow<Row>(tx, CAMPUSES, { ...input, groupId: inst.groupId }, access.user.id);
    });
  }

  updateCampus(access: AccessContext, id: string, version: number, input: S.CampusUpdate, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const row = await getRow<Row>(tx, CAMPUSES, id, 'Campus', true);
        access.assert('org.campus.manage', targetOf(row, { campusId: id }));
        return updateRow<Row>(tx, CAMPUSES, id, version, input, 'Campus');
      },
      { reason },
    );
  }

  // ----------------------------------------------------------- departments

  listDepartments(access: AccessContext, q: S.DepartmentListQuery & ListQuery) {
    return this.db.tx(access, (tx) => {
      const f = filter();
      f.add((p) => `institution_id = ${p}`, q.institutionId);
      f.add((p) => `campus_id = ${p}`, q.campusId);
      f.add((p) => `status = ${p}::org.record_status`, q.status);
      f.add((p) => `name ilike '%' || ${p} || '%'`, q.q);
      return listRows<Row>(tx, DEPARTMENTS, f, q);
    });
  }

  getDepartment(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const row = await getRow<Row>(tx, DEPARTMENTS, id, 'Department');
      access.assert('org.department.view', targetOf(row, { departmentId: id }));
      return row;
    });
  }

  createDepartment(access: AccessContext, input: S.DepartmentCreate) {
    return this.db.tx(access, async (tx) => {
      const inst = await this.institutionTarget(tx, input.institutionId);
      const target: Target = { ...inst, campusId: input.campusId ?? null };
      if (input.campusId) await getRow(tx, CAMPUSES, input.campusId, 'Campus');
      access.assert('org.department.manage', target);
      return insertRow<Row>(tx, DEPARTMENTS, { ...input, groupId: inst.groupId }, access.user.id);
    });
  }

  updateDepartment(access: AccessContext, id: string, version: number, input: S.DepartmentUpdate, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const row = await getRow<Row>(tx, DEPARTMENTS, id, 'Department', true);
        access.assert('org.department.manage', targetOf(row, { departmentId: id }));
        return updateRow<Row>(tx, DEPARTMENTS, id, version, input, 'Department');
      },
      { reason },
    );
  }

  // ----------------------------------------------------------- authorities

  listAuthorities(access: AccessContext, q: S.AuthorityListQuery & ListQuery) {
    return this.db.tx(access, (tx) => {
      const f = filter();
      f.add((p) => `authority_type = ${p}::org.authority_type`, q.authorityType);
      f.add((p) => `status = ${p}::org.record_status`, q.status);
      f.add((p) => `(name ilike '%' || ${p} || '%' or code ilike ${p} || '%')`, q.q);
      return listRows<Row>(tx, AUTHORITIES, f, q);
    });
  }

  getAuthority(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      access.assert('org.authority.view');
      return getRow<Row>(tx, AUTHORITIES, id, 'Awarding authority');
    });
  }

  createAuthority(access: AccessContext, input: S.AuthorityCreate) {
    return this.db.tx(access, async (tx) => {
      if (input.groupId) access.assert('org.authority.manage', { groupId: input.groupId });
      else if (!access.isPlatform) throw forbidden('Only platform administrators create platform-wide authorities');
      return insertRow<Row>(tx, AUTHORITIES, input, access.user.id);
    });
  }

  updateAuthority(access: AccessContext, id: string, version: number, input: S.AuthorityUpdate, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const row = await getRow<Row>(tx, AUTHORITIES, id, 'Awarding authority', true);
        if (row.groupId) access.assert('org.authority.manage', { groupId: row.groupId as string });
        else if (!access.isPlatform) throw forbidden('Only platform administrators edit platform-wide authorities');
        return updateRow<Row>(tx, AUTHORITIES, id, version, input, 'Awarding authority');
      },
      { reason },
    );
  }

  // ---------------------------------------------------------- affiliations

  listAffiliations(access: AccessContext, q: S.AffiliationListQuery & ListQuery) {
    return this.db.tx(access, (tx) => {
      const f = filter();
      f.add((p) => `institution_id = ${p}`, q.institutionId);
      f.add((p) => `authority_id = ${p}`, q.authorityId);
      f.add((p) => `status = ${p}::org.affiliation_status`, q.status);
      f.add((p) => `valid_to is not null and valid_to <= app.today(institution_id) + ${p}::int and status = 'active'`, q.expiringWithinDays);
      return listRows<Row>(tx, AFFILIATIONS, f, q);
    });
  }

  getAffiliation(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const row = await getRow<Row>(tx, AFFILIATIONS, id, 'Affiliation');
      access.assert('org.affiliation.view', targetOf(row));
      return row;
    });
  }

  createAffiliation(access: AccessContext, input: S.AffiliationCreate) {
    return this.db.tx(access, async (tx) => {
      const inst = await this.institutionTarget(tx, input.institutionId);
      access.assert('org.affiliation.manage', inst);
      await getRow(tx, AUTHORITIES, input.authorityId, 'Awarding authority');
      return insertRow<Row>(tx, AFFILIATIONS, { ...input, groupId: inst.groupId }, access.user.id);
    });
  }

  updateAffiliation(access: AccessContext, id: string, version: number, input: S.AffiliationUpdate, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const row = await getRow<Row>(tx, AFFILIATIONS, id, 'Affiliation', true);
        access.assert('org.affiliation.manage', targetOf(row));
        const from = input.validFrom ?? (row.validFrom as string);
        const to = input.validTo === undefined ? (row.validTo as string | null) : input.validTo;
        if (to && to < from) throw unprocessable('validTo must be on or after validFrom');
        return updateRow<Row>(tx, AFFILIATIONS, id, version, input, 'Affiliation');
      },
      { reason },
    );
  }

  /** Every recorded change to an affiliation, oldest first, from the audit log. */
  affiliationHistory(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const row = await getRow<Row>(tx, AFFILIATIONS, id, 'Affiliation');
      access.assert('org.affiliation.view', targetOf(row));
      const { rows } = await tx.query(
        `select at, actor_id as "actorId", action, before, after, reason
           from ops.audit_logs where entity_type = 'org.affiliations' and entity_id = $1 order by at, id`,
        [id],
      );
      return { data: rows };
    });
  }

  // ---------------------------------------------------------------- helpers

  private async institutionTarget(tx: Tx, institutionId: string): Promise<Target & { groupId: string }> {
    const { rows } = await tx.query('select group_id from org.institutions where id = $1', [institutionId]);
    if (!rows[0]) throw unprocessable('Institution does not exist or is not in your scope');
    return { groupId: rows[0].group_id, institutionId };
  }
}

function targetOf(row: Row, extra: Target = {}): Target {
  return {
    groupId: row.groupId as string,
    institutionId: (row.institutionId as string) ?? null,
    campusId: (row.campusId as string) ?? null,
    ...extra,
  };
}
