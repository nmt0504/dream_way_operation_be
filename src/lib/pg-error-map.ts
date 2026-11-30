import { DatabaseError } from 'pg';

import { AppError } from './app-error';

type Mapped = { status: number; code: string; message: string; field?: string };

// Constraint name -> API error. Names must match the DB (drizzle names FKs <table>_<col>_<ref>_<col>_fkey).
const byConstraint: Record<string, Mapped> = {
  users_phone_key: {
    status: 409,
    code: 'PHONE_TAKEN',
    message: 'Số điện thoại đã được dùng cho tài khoản khác',
    field: 'phone',
  },
  users_username_key: {
    status: 409,
    code: 'USERNAME_TAKEN',
    message: 'Tên đăng nhập đã được dùng cho tài khoản khác',
    field: 'username',
  },
  teachers_user_id_key: {
    status: 409,
    code: 'TEACHER_HAS_ACCOUNT',
    message: 'Giáo viên này đã có tài khoản',
    field: 'teacher_id',
  },
  rooms_branch_id_name_key: {
    status: 409,
    code: 'ROOM_NAME_TAKEN',
    message: 'Cơ sở này đã có phòng cùng tên',
    field: 'name',
  },
  rooms_branch_id_branches_id_fkey: {
    status: 422,
    code: 'BRANCH_NOT_FOUND',
    message: 'Cơ sở không tồn tại',
    field: 'branch_id',
  },
  user_branches_branch_id_branches_id_fkey: {
    status: 422,
    code: 'BRANCH_NOT_FOUND',
    message: 'Có cơ sở không tồn tại',
    field: 'branch_ids',
  },
  classes_branch_id_branches_id_fkey: {
    status: 422,
    code: 'BRANCH_NOT_FOUND',
    message: 'Cơ sở không tồn tại',
    field: 'branch_id',
  },
  students_branch_id_branches_id_fkey: {
    status: 422,
    code: 'BRANCH_NOT_FOUND',
    message: 'Cơ sở không tồn tại',
    field: 'branch_id',
  },
  class_teachers_teacher_id_teachers_id_fkey: {
    status: 422,
    code: 'TEACHER_NOT_FOUND',
    message: 'Có giáo viên không tồn tại',
    field: 'teacher_ids',
  },
  class_schedules_teacher_id_teachers_id_fkey: {
    status: 422,
    code: 'TEACHER_NOT_FOUND',
    message: 'Không tìm thấy giáo viên',
    field: 'teacher_id',
  },
  class_schedules_room_id_rooms_id_fkey: {
    status: 422,
    code: 'ROOM_NOT_FOUND',
    message: 'Không tìm thấy phòng',
    field: 'room_id',
  },
  classes_dates_chk: {
    status: 422,
    code: 'VALIDATION_ERROR',
    message: 'Ngày kết thúc phải sau ngày bắt đầu',
    field: 'ends_on',
  },
  class_schedules_valid_dates_chk: {
    status: 422,
    code: 'VALIDATION_ERROR',
    message: 'Ngày hết hiệu lực phải sau ngày bắt đầu hiệu lực',
    field: 'valid_to',
  },
  enrollments_dates_chk: {
    status: 422,
    code: 'VALIDATION_ERROR',
    message: 'Ngày kết thúc phải sau ngày bắt đầu học',
    field: 'end_date',
  },
  teacher_rates_teacher_id_effective_from_key: {
    status: 409,
    code: 'RATE_EXISTS',
    message: 'Giáo viên đã có đơn giá hiệu lực từ ngày này',
    field: 'effective_from',
  },
  student_guardians_pkey: {
    status: 409,
    code: 'GUARDIAN_ALREADY_LINKED',
    message: 'Phụ huynh này đã được gắn với học viên',
    field: 'guardian_id',
  },
  student_guardians_guardian_id_guardians_id_fkey: {
    status: 422,
    code: 'GUARDIAN_NOT_FOUND',
    message: 'Không tìm thấy phụ huynh',
    field: 'guardian_id',
  },
  enrollments_one_live: {
    status: 409,
    code: 'ENROLLMENT_EXISTS',
    message: 'Học viên đang có ghi danh còn hiệu lực trong lớp này',
    field: 'class_id',
  },
  invoices_one_per_period: {
    status: 409,
    code: 'INVOICE_PERIOD_EXISTS',
    message: 'Ghi danh này đã có hóa đơn cho kỳ này',
    field: 'period_start',
  },
  invoices_period_chk: {
    status: 422,
    code: 'VALIDATION_ERROR',
    message: 'Ngày kết thúc kỳ phải sau ngày bắt đầu kỳ',
    field: 'period_end',
  },
  // race safety net: the service checks paid_amount before cancelling
  invoices_cancel_requires_no_payment_chk: {
    status: 409,
    code: 'INVOICE_HAS_PAYMENTS',
    message: 'Hóa đơn đã có tiền thu. Hủy các phiếu thu trước khi hủy hóa đơn.',
  },
  // Named RAISEs in trigger functions (RAISE ... USING CONSTRAINT = '<name>')
  schedule_teacher_not_in_class: {
    status: 409,
    code: 'SCHEDULE_TEACHER_NOT_IN_CLASS',
    message: 'Giáo viên của ca học phải là giáo viên phụ trách lớp',
    field: 'teacher_id',
  },
  room_not_in_branch: {
    status: 409,
    code: 'ROOM_NOT_IN_BRANCH',
    message: 'Phòng học phải thuộc cùng cơ sở với lớp',
    field: 'room_id',
  },
  class_branch_has_rooms: {
    status: 409,
    code: 'CLASS_BRANCH_HAS_ROOMS',
    message: 'Không thể đổi cơ sở: lớp còn ca học dùng phòng của cơ sở cũ',
    field: 'branch_id',
  },
  room_branch_in_use: {
    status: 409,
    code: 'ROOM_BRANCH_IN_USE',
    message: 'Không thể đổi cơ sở: phòng đang được lớp của cơ sở cũ sử dụng',
    field: 'branch_id',
  },
};

// Fallback by SQLSTATE when the constraint is not in the table above
const byCode: Record<string, Mapped> = {
  '23505': { status: 409, code: 'CONFLICT', message: 'Dữ liệu đã tồn tại' },
  '23503': { status: 422, code: 'REFERENCE_NOT_FOUND', message: 'Dữ liệu liên quan không tồn tại' },
  '23514': { status: 400, code: 'VALIDATION_ERROR', message: 'Dữ liệu không hợp lệ' },
  '23502': { status: 400, code: 'VALIDATION_ERROR', message: 'Thiếu dữ liệu bắt buộc' },
  '22P02': { status: 400, code: 'VALIDATION_ERROR', message: 'Dữ liệu sai định dạng' },
};

// Drizzle wraps driver errors (DrizzleQueryError.cause), so walk the cause chain.
function findPgError(err: unknown): DatabaseError | undefined {
  for (let e = err, depth = 0; e && depth < 5; e = (e as { cause?: unknown }).cause, depth++) {
    if (e instanceof DatabaseError) return e;
  }
  return undefined;
}

export function mapPgError(err: unknown): AppError | undefined {
  const pg = findPgError(err);
  if (!pg) return undefined;

  const known = (pg.constraint && byConstraint[pg.constraint]) || (pg.code && byCode[pg.code]);
  if (known) return new AppError(known.status, known.code, known.message, known.field);

  // RAISE EXCEPTION in our triggers: the message is already Vietnamese and user-facing
  if (pg.code === 'P0001') return new AppError(409, 'BUSINESS_RULE_VIOLATION', pg.message);
  return undefined;
}
