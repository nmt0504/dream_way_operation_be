import { type SQL, type SQLWrapper, inArray, sql } from 'drizzle-orm';

import { classes, students } from '../db/schema';
import type { AuthUser } from '../middlewares/authenticate';
import { AppError } from './app-error';

/**
 * Branch ids a list query must be limited to, or null for "every branch" (admin without ?branch_id=).
 * Passing a branch the user is not assigned to -> 403.
 */
export function branchScope(user: AuthUser, branchId?: string): string[] | null {
  if (branchId) {
    if (user.role !== 'admin' && !user.branchIds.includes(branchId)) {
      throw new AppError(
        403,
        'BRANCH_NOT_ASSIGNED',
        'Bạn không được gán vào cơ sở này',
        'branch_id',
      );
    }
    return [branchId];
  }
  return user.role === 'admin' ? null : user.branchIds;
}

// Classes the user may see: admin all, staff by assigned branch, teacher only the classes they teach.
export function visibleClasses(user: AuthUser): SQL | undefined {
  if (user.role === 'admin') return undefined;
  if (user.role === 'teacher') {
    return sql`exists (select 1 from core.class_teachers ct join core.teachers t on t.id = ct.teacher_id
      where ct.class_id = ${classes.id} and t.user_id = ${user.id})`;
  }
  return user.branchIds.length ? inArray(classes.branchId, user.branchIds) : sql`false`;
}

// Students the user may see; the rule lives in core.can_see_student() so core and lms share it.
export const visibleStudents = (user: AuthUser): SQL | undefined =>
  user.role === 'admin' ? undefined : sql`core.can_see_student(${user.id}, ${students.id})`;

/**
 * Sessions the user may see (GV**): staff by class branch, teachers for the classes they teach plus
 * the sessions they teach as a substitute. The query must join core.classes.
 */
export function visibleSessions(
  user: AuthUser,
  cols: { classId: SQLWrapper; teacherId: SQLWrapper },
) {
  if (user.role === 'admin') return undefined;
  if (user.role === 'teacher') {
    return sql`(exists (select 1 from core.class_teachers ct join core.teachers t on t.id = ct.teacher_id
        where ct.class_id = ${cols.classId} and t.user_id = ${user.id})
      or exists (select 1 from core.teachers t where t.id = ${cols.teacherId} and t.user_id = ${user.id}))`;
  }
  return user.branchIds.length ? inArray(classes.branchId, user.branchIds) : sql`false`;
}
