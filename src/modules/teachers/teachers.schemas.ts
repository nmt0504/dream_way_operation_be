import { z } from 'zod';

import { dateSchema } from '../../lib/dates';
import { paginationQuery } from '../../lib/pagination';

const fullName = z.string().trim().min(1).max(100);
const subject = z.string().trim().max(100).nullable();

export const listTeachersQuery = paginationQuery.extend({
  status: z.enum(['active', 'inactive']).optional(),
});

export const createTeacherBody = z.object({
  full_name: fullName,
  honorific: z.enum(['co', 'thay']),
  subject: subject.optional(),
});

export const updateTeacherBody = z
  .object({
    full_name: fullName.optional(),
    honorific: z.enum(['co', 'thay']).optional(),
    subject: subject.optional(),
    // inactive = the teacher has left; existing class assignments are kept
    status: z.enum(['active', 'inactive']).optional(),
  })
  .refine(
    (b) => Object.values(b).some((v) => v !== undefined),
    'Cần ít nhất một trường để cập nhật',
  );

export const createRateBody = z.object({
  rate_type: z.enum(['hour', 'session']),
  rate: z.number().int().min(1),
  effective_from: dateSchema,
});
