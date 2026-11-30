import { z } from 'zod';

import { dateSchema } from '../../lib/dates';
import { paginationQuery } from '../../lib/pagination';
import { phoneSchema } from '../../lib/validation';

const fullName = z.string().trim().min(1).max(100);
const relation = z.string().trim().max(50).nullable();
const hasAnyField = (b: object) => Object.values(b).some((v) => v !== undefined);
const atLeastOne = 'Cần ít nhất một trường để cập nhật';

// Link an existing guardian (guardian_id) or create a new one (full_name + phone)
export const guardianInput = z
  .object({
    guardian_id: z.uuid().optional(),
    full_name: fullName.optional(),
    phone: phoneSchema.optional(),
    zalo_id: z.string().trim().max(100).nullable().optional(),
    relation: relation.optional(),
    is_primary: z.boolean().optional(),
  })
  .refine((g) => g.guardian_id !== undefined || (g.full_name && g.phone), {
    message: 'Cần guardian_id, hoặc họ tên và số điện thoại phụ huynh',
    path: ['guardian_id'],
  });
export type GuardianInput = z.infer<typeof guardianInput>;

export const guardiansInput = z
  .array(guardianInput)
  .max(5)
  .refine((gs) => gs.filter((g) => g.is_primary).length <= 1, 'Chỉ chọn một phụ huynh chính');

export const newStudentFields = z.object({
  full_name: fullName,
  dob: dateSchema.nullable().optional(),
  phone: phoneSchema.nullable().optional(),
});

export const createStudentBody = newStudentFields.extend({
  // managing branch
  branch_id: z.uuid(),
  guardians: guardiansInput.optional(),
});

export const updateStudentBody = z
  .object({
    full_name: fullName.optional(),
    dob: dateSchema.nullable().optional(),
    phone: phoneSchema.nullable().optional(),
    // left: every live enrollment is ended today
    status: z.enum(['active', 'left']).optional(),
    branch_id: z.uuid().optional(),
  })
  .refine(hasAnyField, atLeastOne);

export const listStudentsQuery = paginationQuery.extend({
  q: z.string().trim().max(100).optional(),
  branch_id: z.uuid().optional(),
  class_id: z.uuid().optional(),
  status: z.enum(['active', 'left']).optional(),
  // phase 3, not for teachers; comma list, e.g. owing,overdue for the "Còn nợ học phí" chip
  fee_status: z
    .string()
    .transform((v) => v.split(',').map((s) => s.trim()))
    .pipe(z.array(z.enum(['owing', 'overdue', 'paid'])).min(1))
    .optional(),
});

export const checkPhoneQuery = z.object({ phone: phoneSchema });

export const guardianParams = z.object({ id: z.uuid(), gid: z.uuid() });

export const updateGuardianLinkBody = z
  .object({ relation: relation.optional(), is_primary: z.boolean().optional() })
  .refine(hasAnyField, atLeastOne);

export const importQuery = z.object({
  branch_id: z.uuid(),
  dry_run: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});
