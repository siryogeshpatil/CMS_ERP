import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { filter } from '../common/crud';
import { DbService } from '../common/db.service';
import { parsePage, toPage } from '../common/pagination';
import { forbidden } from '../common/problem';
import { parse, uuid } from '../common/validation';

const query = z.object({
  entityType: z.string().max(100).optional(),
  entityId: uuid.optional(),
  actorId: uuid.optional(),
  institutionId: uuid.optional(),
  action: z.string().max(100).optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
});

@Controller('audit-logs')
export class AuditController {
  constructor(private readonly db: DbService) {}

  /** Audit entries within the caller's scope (row-level security), newest first. */
  @Get()
  @RequirePermission('ops.audit.view')
  list(@Access() access: AccessContext, @Query() q: Record<string, unknown>) {
    const input = parse(query, q);
    const page = parsePage(q);
    access.assert('ops.audit.view');
    return this.db.tx(access, async (tx) => {
      const f = filter();
      f.add((p) => `entity_type = ${p}`, input.entityType);
      f.add((p) => `entity_id = ${p}`, input.entityId);
      f.add((p) => `actor_id = ${p}`, input.actorId);
      f.add((p) => `institution_id = ${p}`, input.institutionId);
      f.add((p) => `action = ${p}`, input.action);
      f.add((p) => `at >= ${p}`, input.from);
      f.add((p) => `at < ${p}`, input.to);
      if (page.cursor) f.add((p) => `id < ${p}`, page.cursor);
      f.params.push(page.limit + 1);
      const { rows } = await tx.query(
        `select id, at, actor_id as "actorId", group_id as "groupId", institution_id as "institutionId", action,
                entity_type as "entityType", entity_id as "entityId", before, after, reason, request_id as "requestId"
           from ops.audit_logs ${f.where.length ? `where ${f.where.join(' and ')}` : ''}
          order by id desc limit $${f.params.length}`,
        f.params,
      );
      return toPage(rows, page.limit);
    });
  }

  /** Recomputes the hash chain over the whole log. Platform administrators only. */
  @Get('verify')
  @RequirePermission('ops.audit.view')
  verify(@Access() access: AccessContext) {
    if (!access.isPlatform) throw forbidden('Only platform administrators can verify the full audit chain');
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(
        'select broken_id as "brokenId", broken_at as "brokenAt", problem from ops.verify_audit_chain()',
      );
      return rows[0] ? { intact: false, ...rows[0] } : { intact: true };
    });
  }
}
