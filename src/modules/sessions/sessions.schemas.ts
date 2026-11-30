import { z } from 'zod';

import { dateSchema, dateTimeSchema } from '../../lib/dates';

export const MAX_RANGE_DAYS = 62;

const reason = z.string().trim().min(1).max(500);
const durationMin = z.number().int().min(15).max(600);

export const listSessionsQuery = z.object({
  // local dates (Asia/Ho_Chi_Minh), inclusive
  from: dateSchema,
  to: dateSchema,
  class_id: z.uuid().optional(),
  teacher_id: z.uuid().optional(),
  room_id: z.uuid().optional(),
  branch_id: z.uuid().optional(),
});

export const checkConflictsBody = z.object({
  starts_at: dateTimeSchema,
  duration_min: durationMin,
  room_id: z.uuid().nullable().optional(),
  teacher_id: z.uuid().optional(),
  // when editing an existing session
  exclude_session_id: z.uuid().optional(),
});

export const createSessionBody = z.object({
  class_id: z.uuid(),
  // makeup = buổi bù, extra = buổi lẻ / tăng cường
  kind: z.enum(['makeup', 'extra']),
  starts_at: dateTimeSchema,
  duration_min: durationMin,
  room_id: z.uuid().nullable().optional(),
  teacher_id: z.uuid(),
});

export const updateSessionBody = z
  .object({
    starts_at: dateTimeSchema.optional(),
    duration_min: durationMin.optional(),
    room_id: z.uuid().nullable().optional(),
    // substitute teacher: any active teacher, not only the class teachers
    teacher_id: z.uuid().optional(),
  })
  .refine(
    (b) => Object.values(b).some((v) => v !== undefined),
    'Cần ít nhất một trường để cập nhật',
  );

export const cancelSessionBody = z.object({ reason });

export const bulkCancelBody = z
  .object({
    from: dateSchema,
    to: dateSchema,
    branch_id: z.uuid().optional(),
    class_ids: z.array(z.uuid()).min(1).max(200).optional(),
    reason,
  })
  .refine((b) => (b.branch_id === undefined) !== (b.class_ids === undefined), {
    message: 'Cần đúng một trong hai: branch_id hoặc class_ids',
    path: ['branch_id'],
  });
