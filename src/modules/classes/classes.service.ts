import { and, asc, count, eq, inArray, ne, sql } from 'drizzle-orm';
import type { z } from 'zod';

import { db } from '../../db';
import {
  classSchedules,
  classTeachers,
  classes,
  enrollments,
  students,
  teachers,
} from '../../db/schema';
import { type Tx, withActor } from '../../db/tx';
import { notFoundError } from '../../lib/app-error';
import { branchScope, visibleClasses } from '../../lib/branch-scope';
import { todayVN } from '../../lib/dates';
import { type Pagination, offsetOf, paged } from '../../lib/pagination';
import { seesSensitiveData } from '../../lib/permissions';
import type { AuthUser } from '../../middlewares/authenticate';
import { toScheduleValues } from '../schedules/schedules.schemas';
import {
  type Warning,
  generateSessions,
  removeFutureGenerated,
} from '../sessions/sessions.generator';
import { refreshSearchText, studentDto } from '../students/students.service';
import { assertActiveTeachers } from '../teachers/teachers.service';
import type { createClassBody, listClassesQuery, updateClassBody } from './classes.schemas';

type Db = Tx | typeof db;
type ClassRow = typeof classes.$inferSelect;

export const classNotFound = () => notFoundError('CLASS_NOT_FOUND', 'Không tìm thấy lớp');

// Teachers never receive fee data
const classDto = (c: ClassRow, sensitive: boolean) => ({
  id: c.id,
  branch_id: c.branchId,
  name: c.name,
  subject: c.subject,
  ...(sensitive && { fee_amount: c.feeAmount, fee_cycle: c.feeCycle, due_day: c.dueDay }),
  color: c.color,
  status: c.status,
  starts_on: c.startsOn,
  ends_on: c.endsOn,
  created_at: c.createdAt,
});

async function teachersOf(tx: Db, classIds: string[]) {
  if (!classIds.length)
    return new Map<string, { id: string; full_name: string; honorific: string }[]>();
  const rows = await tx
    .select({
      classId: classTeachers.classId,
      id: teachers.id,
      full_name: teachers.fullName,
      honorific: teachers.honorific,
    })
    .from(classTeachers)
    .innerJoin(teachers, eq(teachers.id, classTeachers.teacherId))
    .where(inArray(classTeachers.classId, classIds))
    .orderBy(asc(teachers.fullName));
  const byClass = new Map<string, { id: string; full_name: string; honorific: string }[]>();
  for (const { classId, ...t } of rows) byClass.set(classId, [...(byClass.get(classId) ?? []), t]);
  return byClass;
}

// 404 when the class does not exist or the user may not see it
export async function getVisibleClass(user: AuthUser, id: string, tx: Db = db) {
  const [row] = await tx
    .select()
    .from(classes)
    .where(and(eq(classes.id, id), visibleClasses(user)));
  if (!row) throw classNotFound();
  return row;
}

async function loadClass(tx: Db, id: string, sensitive: boolean) {
  const [row] = await tx.select().from(classes).where(eq(classes.id, id));
  if (!row) throw classNotFound();
  return { ...classDto(row, sensitive), teachers: (await teachersOf(tx, [id])).get(id) ?? [] };
}

export async function listClasses(
  user: AuthUser,
  filters: Omit<z.infer<typeof listClassesQuery>, 'page' | 'page_size'>,
  p: Pagination,
) {
  if (filters.branch_id) branchScope(user, filters.branch_id);
  const where = and(
    visibleClasses(user),
    filters.branch_id ? eq(classes.branchId, filters.branch_id) : undefined,
    filters.teacher_id
      ? sql`exists (select 1 from core.class_teachers ct
          where ct.class_id = ${classes.id} and ct.teacher_id = ${filters.teacher_id})`
      : undefined,
    filters.status ? eq(classes.status, filters.status) : undefined,
  );
  const [rows, [total]] = await Promise.all([
    db
      .select()
      .from(classes)
      .where(where)
      .orderBy(asc(classes.name), asc(classes.id))
      .limit(p.page_size)
      .offset(offsetOf(p)),
    db.select({ value: count() }).from(classes).where(where),
  ]);
  const byClass = await teachersOf(
    db,
    rows.map((r) => r.id),
  );
  const sensitive = seesSensitiveData(user.role);
  const data = rows.map((c) => ({ ...classDto(c, sensitive), teachers: byClass.get(c.id) ?? [] }));
  return paged(data, total?.value ?? 0, p);
}

export async function getClass(user: AuthUser, id: string) {
  await getVisibleClass(user, id);
  return loadClass(db, id, seesSensitiveData(user.role));
}

// Class + teachers + fixed schedules in one transaction
export async function createClass(user: AuthUser, body: z.infer<typeof createClassBody>) {
  branchScope(user, body.branch_id);
  const teacherIds = [...new Set(body.teacher_ids)];
  await assertActiveTeachers(db, teacherIds, 'teacher_ids');
  await assertActiveTeachers(
    db,
    body.schedules.map((s) => s.teacher_id),
    'schedules',
  );

  return withActor(user.id, async (tx) => {
    const [created] = await tx
      .insert(classes)
      .values({
        branchId: body.branch_id,
        name: body.name,
        subject: body.subject,
        feeAmount: body.fee_amount,
        feeCycle: body.fee_cycle,
        dueDay: body.due_day,
        color: body.color,
        startsOn: body.starts_on,
        endsOn: body.ends_on,
      })
      .returning({ id: classes.id });
    if (!created) throw new Error('insert returned no row');

    if (teacherIds.length) {
      await tx
        .insert(classTeachers)
        .values(teacherIds.map((teacherId) => ({ classId: created.id, teacherId })));
    }
    if (body.schedules.length) {
      const validFrom = body.starts_on ?? todayVN();
      await tx
        .insert(classSchedules)
        .values(body.schedules.map((s) => toScheduleValues(created.id, s, validFrom)));
    }
    await generateSessions(tx, { classIds: [created.id] });
    return loadClass(tx, created.id, true);
  });
}

export async function updateClass(
  user: AuthUser,
  id: string,
  body: z.infer<typeof updateClassBody>,
) {
  const current = await getVisibleClass(user, id);
  if (body.branch_id && body.branch_id !== current.branchId) branchScope(user, body.branch_id);

  return withActor(user.id, async (tx) => {
    await tx
      .update(classes)
      .set({
        branchId: body.branch_id,
        name: body.name,
        subject: body.subject,
        feeAmount: body.fee_amount,
        feeCycle: body.fee_cycle,
        dueDay: body.due_day,
        color: body.color,
        status: body.status,
        startsOn: body.starts_on,
        endsOn: body.ends_on,
      })
      .where(eq(classes.id, id));

    // class names are part of students.search_text
    if (body.name !== undefined && body.name !== current.name) {
      const enrolled = await tx
        .select({ id: enrollments.studentId })
        .from(enrollments)
        .where(and(eq(enrollments.classId, id), ne(enrollments.status, 'ended')));
      await refreshSearchText(
        tx,
        enrolled.map((e) => e.id),
      );
    }
    // closing removes future generated sessions; reopening generates them again
    let warnings: Warning[] = [];
    if (body.status === 'closed' && current.status === 'open') {
      warnings = await removeFutureGenerated(tx, { classId: id });
    } else if (body.status === 'open' && current.status === 'closed') {
      await generateSessions(tx, { classIds: [id] });
    }
    return { data: await loadClass(tx, id, true), warnings };
  });
}

/**
 * Replaces the class teachers. Newly added teachers must be active. Removing a teacher who still
 * teaches a fixed schedule is allowed (business: the schedule is reassigned afterwards).
 */
export async function setClassTeachers(user: AuthUser, id: string, teacherIds: string[]) {
  await getVisibleClass(user, id);
  const wanted = new Set(teacherIds);

  return withActor(user.id, async (tx) => {
    const current = await tx
      .select({ teacherId: classTeachers.teacherId })
      .from(classTeachers)
      .where(eq(classTeachers.classId, id));
    const currentIds = new Set(current.map((r) => r.teacherId));
    const toRemove = [...currentIds].filter((t) => !wanted.has(t));
    const toAdd = [...wanted].filter((t) => !currentIds.has(t));

    await assertActiveTeachers(tx, toAdd, 'teacher_ids');
    if (toRemove.length) {
      await tx
        .delete(classTeachers)
        .where(and(eq(classTeachers.classId, id), inArray(classTeachers.teacherId, toRemove)));
    }
    if (toAdd.length) {
      await tx.insert(classTeachers).values(toAdd.map((teacherId) => ({ classId: id, teacherId })));
    }
    return (await teachersOf(tx, [id])).get(id) ?? [];
  });
}

export async function listClassEnrollments(
  user: AuthUser,
  classId: string,
  status: 'active' | 'paused' | 'ended' | undefined,
  p: Pagination,
) {
  await getVisibleClass(user, classId);
  const where = and(
    eq(enrollments.classId, classId),
    status ? eq(enrollments.status, status) : undefined,
  );
  const [rows, [total]] = await Promise.all([
    db
      .select({ enrollment: enrollments, student: students })
      .from(enrollments)
      .innerJoin(students, eq(students.id, enrollments.studentId))
      .where(where)
      .orderBy(asc(students.fullName), asc(students.code))
      .limit(p.page_size)
      .offset(offsetOf(p)),
    db.select({ value: count() }).from(enrollments).where(where),
  ]);
  const sensitive = seesSensitiveData(user.role);
  const data = rows.map(({ enrollment: e, student }) => ({
    id: e.id,
    class_id: e.classId,
    start_date: e.startDate,
    end_date: e.endDate,
    status: e.status,
    created_at: e.createdAt,
    student: studentDto(student, sensitive),
  }));
  return paged(data, total?.value ?? 0, p);
}
