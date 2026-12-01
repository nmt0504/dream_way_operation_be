import { and, count, desc, eq, sql } from 'drizzle-orm';
import type { z } from 'zod';

import { db } from '../../db';
import { auditLogs, users } from '../../db/schema';
import type { listAuditLogsQuery } from './audit-logs.schemas';

type Query = z.infer<typeof listAuditLogsQuery>;

// Rows are written by DB triggers / functions only; this is a read-only view for admins
export async function listAuditLogs(q: Query) {
  const where = and(
    q.action ? eq(auditLogs.action, q.action) : undefined,
    q.actor_id ? eq(auditLogs.actorId, q.actor_id) : undefined,
    q.entity_type ? eq(auditLogs.entityType, q.entity_type) : undefined,
    q.entity_id ? eq(auditLogs.entityId, q.entity_id) : undefined,
    q.from
      ? sql`${auditLogs.createdAt} >= (${q.from}::date::timestamp at time zone 'Asia/Ho_Chi_Minh')`
      : undefined,
    q.to
      ? sql`${auditLogs.createdAt} < ((${q.to}::date + 1)::timestamp at time zone 'Asia/Ho_Chi_Minh')`
      : undefined,
  );
  const [rows, [total]] = await Promise.all([
    db
      .select({ log: auditLogs, actorName: users.fullName, actorRole: users.role })
      .from(auditLogs)
      .leftJoin(users, eq(users.id, auditLogs.actorId))
      .where(where)
      .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
      .limit(q.page_size)
      .offset((q.page - 1) * q.page_size),
    db.select({ value: count() }).from(auditLogs).where(where),
  ]);
  return {
    data: rows.map(({ log, actorName, actorRole }) => ({
      id: log.id,
      created_at: log.createdAt,
      // null for system actions (jobs)
      actor: log.actorId ? { id: log.actorId, full_name: actorName, role: actorRole } : null,
      action: log.action,
      entity_type: log.entityType,
      entity_id: log.entityId,
      old_value: log.oldValue,
      new_value: log.newValue,
    })),
    meta: { page: q.page, page_size: q.page_size, total: total?.value ?? 0 },
  };
}
