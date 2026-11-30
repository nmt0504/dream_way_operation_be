import { z } from 'zod';

import { dateSchema } from '../../lib/dates';
import { guardiansInput, newStudentFields } from '../students/students.schemas';

// Either an existing student (student_id) or a new one (student + guardians) [ĐC-5]
export const createEnrollmentBody = z
  .object({
    class_id: z.uuid(),
    // defaults to today
    start_date: dateSchema.optional(),
    student_id: z.uuid().optional(),
    student: newStudentFields.optional(),
    guardians: guardiansInput.optional(),
  })
  .refine((b) => (b.student_id === undefined) !== (b.student === undefined), {
    message: 'Cần đúng một trong hai: student_id (học viên đã có) hoặc student (học viên mới)',
    path: ['student_id'],
  })
  .refine((b) => !(b.student_id && b.guardians), {
    message: 'guardians chỉ dùng khi tạo học viên mới',
    path: ['guardians'],
  });

export const updateEnrollmentBody = z
  .object({
    // paused = bảo lưu; ended is final
    status: z.enum(['active', 'paused', 'ended']),
    // only with status = ended; defaults to today
    end_date: dateSchema.optional(),
  })
  .refine((b) => b.end_date === undefined || b.status === 'ended', {
    message: 'Chỉ nhập end_date khi kết thúc ghi danh',
    path: ['end_date'],
  });
