import { z } from 'zod';

import { dateSchema } from '../../lib/dates';
import { paginationQuery } from '../../lib/pagination';

export const listAuditLogsQuery = paginationQuery.extend({
  // e.g. payroll.approve, payment.void, attendance.update
  action: z.string().trim().min(1).max(100).optional(),
  actor_id: z.uuid().optional(),
  entity_type: z.string().trim().min(1).max(100).optional(),
  entity_id: z.uuid().optional(),
  // Vietnam dates, both inclusive
  from: dateSchema.optional(),
  to: dateSchema.optional(),
});
