import { and, asc, count, desc, eq, inArray } from 'drizzle-orm';
import type { z } from 'zod';

import { db } from '../../db';
import { classTeachers, classes, teacherRates, teachers } from '../../db/schema';
import type { Tx } from '../../db/tx';
import { AppError, notFoundError } from '../../lib/app-error';
import { visibleClasses } from '../../lib/branch-scope';
import { type Pagination, offsetOf, paged } from '../../lib/pagination';
import type { AuthUser } from '../../middlewares/authenticate';
import { assertPayrollOpen } from '../payroll/payroll.lock';
import type { createRateBody, createTeacherBody, updateTeacherBody } from './teachers.schemas';

type TeacherRow = typeof teachers.$inferSelect;

export const teacherDto = (t: TeacherRow) => ({
  id: t.id,
  full_name: t.fullName,
  honorific: t.honorific,
  subject: t.subject,
  status: t.status,
  // null until an account is issued via POST /users with teacher_id
  user_id: t.userId,
  created_at: t.createdAt,
});

const teacherNotFound = () => notFoundError('TEACHER_NOT_FOUND', 'Không tìm thấy giáo viên');

async function getTeacher(id: string) {
  const [row] = await db.select().from(teachers).where(eq(teachers.id, id));
  if (!row) throw teacherNotFound();
  return row;
}

/** New class / schedule assignments: every teacher must exist and still be active. */
export async function assertActiveTeachers(tx: Tx | typeof db, ids: string[], field: string) {
  if (!ids.length) return;
  const rows = await tx
    .select({ id: teachers.id, status: teachers.status })
    .from(teachers)
    .where(inArray(teachers.id, ids));
  if (rows.length !== new Set(ids).size) {
    throw new AppError(422, 'TEACHER_NOT_FOUND', 'Không tìm thấy giáo viên', field);
  }
  if (rows.some((r) => r.status !== 'active')) {
    throw new AppError(422, 'TEACHER_INACTIVE', 'Giáo viên đã nghỉ, không gán được', field);
  }
}

export async function listTeachers(p: Pagination, status?: 'active' | 'inactive') {
  const where = status ? eq(teachers.status, status) : undefined;
  const [rows, [total]] = await Promise.all([
    db
      .select()
      .from(teachers)
      .where(where)
      .orderBy(asc(teachers.fullName), asc(teachers.id))
      .limit(p.page_size)
      .offset(offsetOf(p)),
    db.select({ value: count() }).from(teachers).where(where),
  ]);
  return paged(rows.map(teacherDto), total?.value ?? 0, p);
}

// Profile with the classes they teach, limited to the classes the viewer may see
export async function getTeacherDetail(user: AuthUser, id: string) {
  const teacher = await getTeacher(id);
  const teacherClasses = await db
    .select({
      id: classes.id,
      name: classes.name,
      branch_id: classes.branchId,
      status: classes.status,
    })
    .from(classTeachers)
    .innerJoin(classes, eq(classes.id, classTeachers.classId))
    .where(and(eq(classTeachers.teacherId, id), visibleClasses(user)))
    .orderBy(asc(classes.name));
  return { ...teacherDto(teacher), classes: teacherClasses };
}

export async function createTeacher(body: z.infer<typeof createTeacherBody>) {
  const [row] = await db
    .insert(teachers)
    .values({ fullName: body.full_name, honorific: body.honorific, subject: body.subject })
    .returning();
  if (!row) throw new Error('insert returned no row');
  return teacherDto(row);
}

export async function updateTeacher(id: string, body: z.infer<typeof updateTeacherBody>) {
  const [row] = await db
    .update(teachers)
    .set({
      fullName: body.full_name,
      honorific: body.honorific,
      subject: body.subject,
      status: body.status,
    })
    .where(eq(teachers.id, id))
    .returning();
  if (!row) throw teacherNotFound();
  return teacherDto(row);
}

const rateDto = (r: typeof teacherRates.$inferSelect) => ({
  id: r.id,
  teacher_id: r.teacherId,
  rate_type: r.rateType,
  rate: r.rate,
  effective_from: r.effectiveFrom,
});

export async function listRates(teacherId: string) {
  await getTeacher(teacherId);
  const rows = await db
    .select()
    .from(teacherRates)
    .where(eq(teacherRates.teacherId, teacherId))
    .orderBy(desc(teacherRates.effectiveFrom));
  return rows.map(rateDto);
}

// [ĐC-8] A rate whose effective date falls in an approved payroll period -> PAYROLL_LOCKED
export async function createRate(teacherId: string, body: z.infer<typeof createRateBody>) {
  await getTeacher(teacherId);
  const row = await db.transaction(async (tx) => {
    await assertPayrollOpen(tx, [body.effective_from.slice(0, 7)]);
    const [inserted] = await tx
      .insert(teacherRates)
      .values({
        teacherId,
        rateType: body.rate_type,
        rate: body.rate,
        effectiveFrom: body.effective_from,
      })
      .returning();
    return inserted;
  });
  if (!row) throw new Error('insert returned no row');
  return rateDto(row);
}
