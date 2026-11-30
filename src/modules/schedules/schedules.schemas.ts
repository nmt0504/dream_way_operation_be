import { z } from 'zod';

import { dateSchema } from '../../lib/dates';

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Giờ dạng HH:MM, ví dụ 18:30');

export const scheduleInput = z.object({
  // ISO weekday: 1 = Monday ... 7 = Sunday
  weekday: z.number().int().min(1).max(7),
  start_time: time,
  duration_min: z.number().int().min(15).max(600),
  room_id: z.uuid().nullable().optional(),
  // must be one of the class teachers
  teacher_id: z.uuid(),
  // defaults to today
  valid_from: dateSchema.optional(),
  valid_to: dateSchema.nullable().optional(),
});
export type ScheduleInput = z.infer<typeof scheduleInput>;

export const updateScheduleBody = scheduleInput
  .partial()
  .refine(
    (b) => Object.values(b).some((v) => v !== undefined),
    'Cần ít nhất một trường để cập nhật',
  );

export const toScheduleValues = (classId: string, s: ScheduleInput, today: string) => ({
  classId,
  weekday: s.weekday,
  startTime: s.start_time,
  durationMin: s.duration_min,
  roomId: s.room_id ?? null,
  teacherId: s.teacher_id,
  validFrom: s.valid_from ?? today,
  validTo: s.valid_to ?? null,
});
