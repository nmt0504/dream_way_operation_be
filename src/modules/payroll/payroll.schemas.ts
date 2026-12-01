import { z } from 'zod';

import { monthSchema } from '../../lib/dates';

export const monthParams = z.object({ month: monthSchema });
export const teacherPayrollParams = z.object({ month: monthSchema, id: z.uuid() });

// empty / missing reason is reported as PAYROLL_REOPEN_REASON_REQUIRED by the service
export const reopenBody = z.object({ reason: z.string().max(500).optional() });
