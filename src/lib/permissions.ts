// Roles allowed to log in to the operations app. parent/student never log in here.
export const OPERATION_ROLES = ['admin', 'staff', 'teacher'] as const;
export type OperationRole = (typeof OPERATION_ROLES)[number];

export const isOperationRole = (role: string): role is OperationRole =>
  (OPERATION_ROLES as readonly string[]).includes(role);

export const PERMISSIONS = [
  'users.manage',
  'settings.manage',
  'branches.read',
  'branches.manage',
  'rooms.read',
  'rooms.manage',
  'teachers.read',
  'teachers.manage',
  // teacher pay rates (admin only)
  'teacher_rates.manage',
  // teachers only see the classes they teach (GV*)
  'classes.read',
  'classes.manage',
  // teachers only see students of their classes, without phone / fee data
  'students.read',
  // students, guardians, enrollments, import
  'students.manage',
  // teachers see sessions of their classes and sessions they teach as a substitute (GV**)
  'sessions.read',
  'sessions.manage',
  'attendance.take',
  // invoices list / detail / receipts
  'invoices.read',
  // create and edit invoices, collect payments
  'invoices.manage',
  // cancel invoices, void payments, run invoice generation (admin only)
  'invoices.admin',
  // payroll periods: view, approve, reopen (admin only until business decides on staff access)
  'payroll.manage',
  // GET /dashboard; revenue is only returned to admins
  'dashboard.read',
  // monthly reports (admin only)
  'reports.read',
  // audit log (admin only)
  'audit_logs.read',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

// Static map; later phases append their permission codes here.
export const ROLE_PERMISSIONS: Record<OperationRole, readonly Permission[]> = {
  admin: PERMISSIONS,
  staff: [
    'branches.read',
    'rooms.read',
    'teachers.read',
    'classes.read',
    'classes.manage',
    'students.read',
    'students.manage',
    'sessions.read',
    'sessions.manage',
    'attendance.take',
    'invoices.read',
    'invoices.manage',
    'dashboard.read',
  ],
  teacher: [
    'branches.read',
    'rooms.read',
    'classes.read',
    'students.read',
    'sessions.read',
    'attendance.take',
  ],
};

export const ROLE_NAMES: Record<OperationRole, string> = {
  admin: 'Admin',
  staff: 'Nhân viên',
  teacher: 'Giáo viên',
};

export const hasPermission = (role: OperationRole, permission: Permission) =>
  ROLE_PERMISSIONS[role].includes(permission);

// Teachers never receive phone numbers or fee data (conventions: hide fields by role)
export const seesSensitiveData = (role: OperationRole) => role !== 'teacher';
