import { and, asc, count, desc, eq, inArray, ne, or, sql } from 'drizzle-orm';
import type { z } from 'zod';

import { db } from '../../db';
import {
  branches,
  classes,
  enrollments,
  guardians,
  studentGuardians,
  students,
  vStudentFeeStatus,
} from '../../db/schema';
import { type Tx, withActor } from '../../db/tx';
import { AppError, notFoundError } from '../../lib/app-error';
import { branchScope, visibleStudents } from '../../lib/branch-scope';
import { todayVN } from '../../lib/dates';
import { type Pagination, offsetOf, paged } from '../../lib/pagination';
import { seesSensitiveData } from '../../lib/permissions';
import { buildSearchText, likeEscape, normalizeSearch } from '../../lib/search-text';
import type { AuthUser } from '../../middlewares/authenticate';
import type {
  GuardianInput,
  createStudentBody,
  listStudentsQuery,
  updateGuardianLinkBody,
  updateStudentBody,
} from './students.schemas';

type Db = Tx | typeof db;

export const studentNotFound = () => notFoundError('STUDENT_NOT_FOUND', 'Không tìm thấy học viên');

// ---------------------------------------------------------------------------------------------
// Shared building blocks (also used by enrollments and import)

/**
 * students.search_text = name + code + phone + live class names + guardian names/phones, without
 * diacritics. Call after any change to those sources.
 */
export async function refreshSearchText(tx: Db, studentIds: string[]) {
  const ids = [...new Set(studentIds)];
  if (!ids.length) return;

  const base = await tx
    .select({
      id: students.id,
      code: students.code,
      name: students.fullName,
      phone: students.phone,
    })
    .from(students)
    .where(inArray(students.id, ids));
  const classRows = await tx
    .select({ studentId: enrollments.studentId, name: classes.name })
    .from(enrollments)
    .innerJoin(classes, eq(classes.id, enrollments.classId))
    .where(and(inArray(enrollments.studentId, ids), ne(enrollments.status, 'ended')));
  const guardianRows = await tx
    .select({
      studentId: studentGuardians.studentId,
      name: guardians.fullName,
      phone: guardians.phone,
    })
    .from(studentGuardians)
    .innerJoin(guardians, eq(guardians.id, studentGuardians.guardianId))
    .where(inArray(studentGuardians.studentId, ids));

  const extra = new Map<string, string[]>();
  const add = (studentId: string, ...parts: string[]) =>
    extra.set(studentId, [...(extra.get(studentId) ?? []), ...parts]);
  for (const c of classRows) add(c.studentId, c.name);
  for (const g of guardianRows) add(g.studentId, g.name, g.phone);
  const values = base.map((s) => ({
    id: s.id,
    t: buildSearchText([s.name, s.code, s.phone, ...(extra.get(s.id) ?? [])]),
  }));
  await tx.execute(sql`
    update core.students s set search_text = v.t
      from jsonb_to_recordset(${JSON.stringify(values)}::jsonb) as v(id uuid, t text)
     where s.id = v.id`);
}

type NewStudent = {
  branchId: string;
  fullName: string;
  dob?: string | null;
  phone?: string | null;
};

// Code HV-NNNN comes from core.code_sequences; it rolls back with the transaction, so no gaps
export async function insertStudent(tx: Tx, s: NewStudent) {
  const [row] = await tx
    .insert(students)
    .values({
      branchId: s.branchId,
      fullName: s.fullName,
      dob: s.dob ?? null,
      phone: s.phone ?? null,
      code: sql`'HV-' || lpad(core.next_code_no('student')::text, 4, '0')`,
    })
    .returning({ id: students.id, code: students.code });
  if (!row) throw new Error('insert returned no row');
  return row;
}

/**
 * Links guardians (existing or new). If none is flagged primary and the student has no primary
 * guardian yet, the first one becomes primary.
 */
export async function linkGuardians(tx: Tx, studentId: string, inputs: GuardianInput[]) {
  if (!inputs.length) return;
  let needsPrimary = false;
  if (!inputs.some((g) => g.is_primary)) {
    const [current] = await tx
      .select({ id: studentGuardians.guardianId })
      .from(studentGuardians)
      .where(and(eq(studentGuardians.studentId, studentId), eq(studentGuardians.isPrimary, true)));
    needsPrimary = !current;
  }

  for (const [i, g] of inputs.entries()) {
    let guardianId = g.guardian_id;
    if (!guardianId) {
      const [created] = await tx
        .insert(guardians)
        .values({ fullName: g.full_name!, phone: g.phone!, zaloId: g.zalo_id ?? null })
        .returning({ id: guardians.id });
      guardianId = created!.id;
    }
    const isPrimary = g.is_primary ?? (needsPrimary && i === 0);
    if (isPrimary) await clearPrimary(tx, studentId);
    await tx
      .insert(studentGuardians)
      .values({ studentId, guardianId, relation: g.relation ?? null, isPrimary });
  }
}

const clearPrimary = (tx: Tx, studentId: string) =>
  tx
    .update(studentGuardians)
    .set({ isPrimary: false })
    .where(and(eq(studentGuardians.studentId, studentId), eq(studentGuardians.isPrimary, true)));

export async function assertStudentVisible(user: AuthUser, id: string, tx: Db = db) {
  const [row] = await tx
    .select({ id: students.id, status: students.status, branchId: students.branchId })
    .from(students)
    .where(and(eq(students.id, id), visibleStudents(user)));
  if (!row) throw studentNotFound();
  return row;
}

// ---------------------------------------------------------------------------------------------
// DTOs (teachers never get phone numbers)

type StudentRow = typeof students.$inferSelect;

export const studentDto = (s: StudentRow, sensitive: boolean) => ({
  id: s.id,
  code: s.code,
  full_name: s.fullName,
  dob: s.dob,
  ...(sensitive && { phone: s.phone }),
  status: s.status,
  branch_id: s.branchId,
  created_at: s.createdAt,
});

async function guardiansOf(tx: Db, studentId: string, sensitive: boolean) {
  const rows = await tx
    .select({
      guardian: guardians,
      relation: studentGuardians.relation,
      isPrimary: studentGuardians.isPrimary,
    })
    .from(studentGuardians)
    .innerJoin(guardians, eq(guardians.id, studentGuardians.guardianId))
    .where(eq(studentGuardians.studentId, studentId))
    .orderBy(desc(studentGuardians.isPrimary), asc(guardians.fullName));
  return rows.map((r) => ({
    id: r.guardian.id,
    full_name: r.guardian.fullName,
    ...(sensitive && { phone: r.guardian.phone, zalo_id: r.guardian.zaloId }),
    relation: r.relation,
    is_primary: r.isPrimary,
  }));
}

async function loadStudentDetail(id: string, sensitive: boolean) {
  const [row] = await db
    .select({ student: students, branchName: branches.name })
    .from(students)
    .innerJoin(branches, eq(branches.id, students.branchId))
    .where(eq(students.id, id));
  if (!row) throw studentNotFound();

  const studentEnrollments = await db
    .select({ enrollment: enrollments, className: classes.name })
    .from(enrollments)
    .innerJoin(classes, eq(classes.id, enrollments.classId))
    .where(eq(enrollments.studentId, id))
    .orderBy(desc(enrollments.startDate));

  // phase 3: fee status, hidden from teachers
  const [fee] = sensitive
    ? await db
        .select({ status: vStudentFeeStatus.feeStatus, outstanding: vStudentFeeStatus.outstanding })
        .from(vStudentFeeStatus)
        .where(eq(vStudentFeeStatus.studentId, id))
    : [];

  return {
    ...studentDto(row.student, sensitive),
    ...(sensitive && { fee: fee ?? { status: 'paid' as const, outstanding: 0 } }),
    branch: { id: row.student.branchId, name: row.branchName },
    guardians: await guardiansOf(db, id, sensitive),
    enrollments: studentEnrollments.map((e) => ({
      id: e.enrollment.id,
      class: { id: e.enrollment.classId, name: e.className },
      start_date: e.enrollment.startDate,
      end_date: e.enrollment.endDate,
      status: e.enrollment.status,
    })),
  };
}

// ---------------------------------------------------------------------------------------------
// Endpoints

// Student "belongs" to a branch: managing branch, or a live enrollment in a class of that branch
const inBranch = (branchId: string) =>
  or(
    eq(students.branchId, branchId),
    sql`exists (select 1 from core.enrollments e join core.classes c on c.id = e.class_id
      where e.student_id = ${students.id} and e.status <> 'ended' and c.branch_id = ${branchId})`,
  );

export async function listStudents(
  user: AuthUser,
  query: Omit<z.infer<typeof listStudentsQuery>, 'page' | 'page_size'>,
  p: Pagination,
) {
  if (query.branch_id) branchScope(user, query.branch_id);
  if (query.fee_status && !seesSensitiveData(user.role)) {
    throw new AppError(403, 'FORBIDDEN', 'Bạn không được xem thông tin học phí', 'fee_status');
  }
  const words = query.q ? normalizeSearch(query.q).split(' ').filter(Boolean) : [];

  const where = and(
    visibleStudents(user),
    query.branch_id ? inBranch(query.branch_id) : undefined,
    query.class_id
      ? sql`exists (select 1 from core.enrollments e where e.student_id = ${students.id}
          and e.class_id = ${query.class_id} and e.status <> 'ended')`
      : undefined,
    query.status ? eq(students.status, query.status) : undefined,
    query.fee_status
      ? inArray(
          sql`(select v.fee_status from core.v_student_fee_status v where v.student_id = ${students.id})`,
          query.fee_status,
        )
      : undefined,
    ...words.map((w) => sql`${students.searchText} like ${`%${likeEscape(w)}%`}`),
  );

  const [rows, [total]] = await Promise.all([
    db
      .select()
      .from(students)
      .where(where)
      .orderBy(asc(students.fullName), asc(students.code))
      .limit(p.page_size)
      .offset(offsetOf(p)),
    db.select({ value: count() }).from(students).where(where),
  ]);

  const ids = rows.map((r) => r.id);
  const liveClasses = ids.length
    ? await db
        .select({ studentId: enrollments.studentId, id: classes.id, name: classes.name })
        .from(enrollments)
        .innerJoin(classes, eq(classes.id, enrollments.classId))
        .where(and(inArray(enrollments.studentId, ids), ne(enrollments.status, 'ended')))
        .orderBy(asc(classes.name))
    : [];

  const sensitive = seesSensitiveData(user.role);
  const data = rows.map((s) => ({
    ...studentDto(s, sensitive),
    classes: liveClasses.filter((c) => c.studentId === s.id).map(({ id, name }) => ({ id, name })),
  }));
  return paged(data, total?.value ?? 0, p);
}

export async function getStudent(user: AuthUser, id: string) {
  await assertStudentVisible(user, id);
  return loadStudentDetail(id, seesSensitiveData(user.role));
}

export async function createStudent(user: AuthUser, body: z.infer<typeof createStudentBody>) {
  branchScope(user, body.branch_id);
  const created = await withActor(user.id, async (tx) => {
    const s = await insertStudent(tx, {
      branchId: body.branch_id,
      fullName: body.full_name,
      dob: body.dob,
      phone: body.phone,
    });
    await linkGuardians(tx, s.id, body.guardians ?? []);
    await refreshSearchText(tx, [s.id]);
    return s;
  });
  return loadStudentDetail(created.id, true);
}

export async function updateStudent(
  user: AuthUser,
  id: string,
  body: z.infer<typeof updateStudentBody>,
) {
  const current = await assertStudentVisible(user, id);
  if (body.branch_id && body.branch_id !== current.branchId) branchScope(user, body.branch_id);

  await withActor(user.id, async (tx) => {
    await tx
      .update(students)
      .set({
        fullName: body.full_name,
        dob: body.dob,
        phone: body.phone,
        status: body.status,
        branchId: body.branch_id,
      })
      .where(eq(students.id, id));

    if (body.status === 'left' && current.status !== 'left') {
      // end_date can't precede start_date (enrollment that starts in the future)
      await tx
        .update(enrollments)
        .set({
          status: 'ended',
          endDate: sql`greatest(${enrollments.startDate}, ${todayVN()}::date)`,
        })
        .where(and(eq(enrollments.studentId, id), ne(enrollments.status, 'ended')));
    }
    await refreshSearchText(tx, [id]);
  });
  return loadStudentDetail(id, true);
}

// Duplicate warning before creating a student: same phone on a student or a guardian (all branches)
export async function checkPhone(phone: string) {
  const [studentRows, guardianRows] = await Promise.all([
    db
      .select({
        id: students.id,
        code: students.code,
        full_name: students.fullName,
        branch_id: students.branchId,
      })
      .from(students)
      .where(eq(students.phone, phone))
      .orderBy(asc(students.code)),
    db.select().from(guardians).where(eq(guardians.phone, phone)).orderBy(asc(guardians.createdAt)),
  ]);
  return {
    exists: studentRows.length > 0 || guardianRows.length > 0,
    students: studentRows,
    guardians: await withChildren(guardianRows),
  };
}

// Guardians with the students they are linked to (code + name only)
export async function withChildren(rows: (typeof guardians.$inferSelect)[]) {
  const ids = rows.map((g) => g.id);
  const children = ids.length
    ? await db
        .select({
          guardianId: studentGuardians.guardianId,
          id: students.id,
          code: students.code,
          full_name: students.fullName,
        })
        .from(studentGuardians)
        .innerJoin(students, eq(students.id, studentGuardians.studentId))
        .where(inArray(studentGuardians.guardianId, ids))
        .orderBy(asc(students.code))
    : [];
  return rows.map((g) => ({
    id: g.id,
    full_name: g.fullName,
    phone: g.phone,
    zalo_id: g.zaloId,
    students: children.filter((c) => c.guardianId === g.id).map(({ guardianId: _, ...c }) => c),
  }));
}

export async function addGuardian(user: AuthUser, studentId: string, input: GuardianInput) {
  await assertStudentVisible(user, studentId);
  return withActor(user.id, async (tx) => {
    await linkGuardians(tx, studentId, [input]);
    await refreshSearchText(tx, [studentId]);
    return guardiansOf(tx, studentId, true);
  });
}

const guardianNotLinked = () =>
  notFoundError('GUARDIAN_NOT_LINKED', 'Phụ huynh này không gắn với học viên');

export async function updateGuardianLink(
  user: AuthUser,
  studentId: string,
  guardianId: string,
  body: z.infer<typeof updateGuardianLinkBody>,
) {
  await assertStudentVisible(user, studentId);
  return withActor(user.id, async (tx) => {
    const link = and(
      eq(studentGuardians.studentId, studentId),
      eq(studentGuardians.guardianId, guardianId),
    );
    const [exists] = await tx
      .select({ id: studentGuardians.guardianId })
      .from(studentGuardians)
      .where(link);
    if (!exists) throw guardianNotLinked();
    if (body.is_primary) await clearPrimary(tx, studentId);
    await tx
      .update(studentGuardians)
      .set({ relation: body.relation, isPrimary: body.is_primary })
      .where(link);
    return guardiansOf(tx, studentId, true);
  });
}

export async function removeGuardian(user: AuthUser, studentId: string, guardianId: string) {
  await assertStudentVisible(user, studentId);
  await withActor(user.id, async (tx) => {
    const removed = await tx
      .delete(studentGuardians)
      .where(
        and(eq(studentGuardians.studentId, studentId), eq(studentGuardians.guardianId, guardianId)),
      )
      .returning({ id: studentGuardians.guardianId });
    if (!removed.length) throw guardianNotLinked();
    await refreshSearchText(tx, [studentId]);
  });
}
