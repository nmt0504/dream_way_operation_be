import { z } from 'zod';

import { dateSchema } from '../../lib/dates';
import { paginationQuery } from '../../lib/pagination';
import { scheduleInput } from '../schedules/schedules.schemas';

const name = z.string().trim().min(1).max(100);
const subject = z.string().trim().max(100).nullable();
const color = z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'Màu dạng #RRGGBB');
const teacherIds = z.array(z.uuid()).max(10);

// Fee config is stored from phase 1 and used by invoices in phase 3
const feeFields = {
  fee_amount: z.number().int().min(0),
  fee_cycle: z.enum(['month', 'course']),
  due_day: z.number().int().min(1).max(28),
};

export const listClassesQuery = paginationQuery.extend({
  branch_id: z.uuid().optional(),
  teacher_id: z.uuid().optional(),
  status: z.enum(['open', 'closed']).optional(),
});

export const createClassBody = z.object({
  branch_id: z.uuid(),
  name,
  subject: subject.optional(),
  fee_amount: feeFields.fee_amount,
  fee_cycle: feeFields.fee_cycle.optional(),
  due_day: feeFields.due_day.optional(),
  color: color.optional(),
  starts_on: dateSchema.nullable().optional(),
  ends_on: dateSchema.nullable().optional(),
  teacher_ids: teacherIds.default([]),
  schedules: z.array(scheduleInput).max(14).default([]),
});

export const updateClassBody = z
  .object({
    branch_id: z.uuid().optional(),
    name: name.optional(),
    subject: subject.optional(),
    fee_amount: feeFields.fee_amount.optional(),
    fee_cycle: feeFields.fee_cycle.optional(),
    due_day: feeFields.due_day.optional(),
    color: color.optional(),
    status: z.enum(['open', 'closed']).optional(),
    starts_on: dateSchema.nullable().optional(),
    ends_on: dateSchema.nullable().optional(),
  })
  .refine(
    (b) => Object.values(b).some((v) => v !== undefined),
    'Cần ít nhất một trường để cập nhật',
  );

export const setTeachersBody = z.object({ teacher_ids: teacherIds });

export const classEnrollmentsQuery = paginationQuery.extend({
  status: z.enum(['active', 'paused', 'ended']).optional(),
});
