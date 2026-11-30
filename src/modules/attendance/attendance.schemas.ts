import { z } from 'zod';

import { paginationQuery } from '../../lib/pagination';

const status = z.enum(['present', 'absent', 'late']);
// required when absent (ATTENDANCE_EXCUSE_REQUIRED), ignored otherwise
const absenceExcused = z.boolean().nullable().optional();
const note = z.string().trim().max(500).nullable().optional();

export const saveAttendanceBody = z.object({
  // students left out are saved as present
  records: z
    .array(z.object({ enrollment_id: z.uuid(), status, absence_excused: absenceExcused, note }))
    .max(200)
    .refine(
      (rs) => new Set(rs.map((r) => r.enrollment_id)).size === rs.length,
      'Mỗi học viên chỉ xuất hiện một lần',
    ),
});

export const updateRecordBody = z
  .object({ status: status.optional(), absence_excused: absenceExcused, note })
  .refine(
    (b) => Object.values(b).some((v) => v !== undefined),
    'Cần ít nhất một trường để cập nhật',
  );

export const studentAttendanceQuery = paginationQuery;
