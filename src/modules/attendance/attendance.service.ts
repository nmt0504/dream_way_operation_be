import { and, asc, count, desc, eq, gte, inArray, isNull, lte, ne, or, sql } from 'drizzle-orm';
import type { z } from 'zod';

import { db } from '../../db';
import {
  attendanceRecords,
  classes,
  enrollments,
  sessions,
  students,
  vEnrollmentAttendance,
  vSessions,
  vStudentFeeStatus,
} from '../../db/schema';
import { type Tx, withActor } from '../../db/tx';
import { AppError, notFoundError } from '../../lib/app-error';
import { visibleClasses, visibleSessions } from '../../lib/branch-scope';
import { monthOfVN } from '../../lib/dates';
import { type Pagination, offsetOf } from '../../lib/pagination';
import { seesSensitiveData } from '../../lib/permissions';
import type { AuthUser } from '../../middlewares/authenticate';
import { getVisibleClass } from '../classes/classes.service';
import { assertPayrollOpen } from '../payroll/payroll.lock';
import { type SessionRow, getVisibleSession, sessionDto } from '../sessions/sessions.service';
import { assertStudentVisible } from '../students/students.service';
import type { saveAttendanceBody, updateRecordBody } from './attendance.schemas';

type Db = Tx | typeof db;
type AttendanceStatus = 'present' | 'absent' | 'late';

const EDIT_WINDOW_MS = 24 * 60 * 60 * 1000;

// Teachers may only change attendance within 24 hours after it was first saved
function assertCanEdit(user: AuthUser, takenAt: Date | null) {
  if (user.role === 'teacher' && takenAt && Date.now() - takenAt.getTime() > EDIT_WINDOW_MS) {
    throw new AppError(
      409,
      'ATTENDANCE_EDIT_EXPIRED',
      'Đã quá 24 giờ kể từ khi lưu điểm danh. Liên hệ nhân viên để sửa.',
    );
  }
}

// ATT-04: absent needs excused / unexcused; present and late never carry it
function excuseFor(status: AttendanceStatus, excused: boolean | null | undefined, field: string) {
  if (status !== 'absent') return null;
  if (excused === null || excused === undefined) {
    throw new AppError(
      422,
      'ATTENDANCE_EXCUSE_REQUIRED',
      'Học viên vắng: chọn có phép hoặc không phép',
      field,
    );
  }
  return excused;
}

/**
 * Students expected in the session: enrollments running on the session date (paused ones excluded),
 * plus anyone who already has a record.
 */
async function rosterOf(tx: Db, session: SessionRow) {
  const date = session.localDate;
  const expected = await tx
    .select({
      enrollmentId: enrollments.id,
      studentId: students.id,
      code: students.code,
      fullName: students.fullName,
    })
    .from(enrollments)
    .innerJoin(students, eq(students.id, enrollments.studentId))
    .where(
      and(
        eq(enrollments.classId, session.classId),
        lte(enrollments.startDate, date),
        or(isNull(enrollments.endDate), gte(enrollments.endDate, date)),
        ne(enrollments.status, 'paused'),
      ),
    );
  const records = await tx
    .select({
      record: attendanceRecords,
      code: students.code,
      fullName: students.fullName,
    })
    .from(attendanceRecords)
    .innerJoin(students, eq(students.id, attendanceRecords.studentId))
    .where(eq(attendanceRecords.sessionId, session.id));

  const byStudent = new Map(
    expected.map((e) => [
      e.studentId,
      { ...e, record: null as (typeof records)[number]['record'] | null },
    ]),
  );
  for (const r of records) {
    byStudent.set(r.record.studentId, {
      enrollmentId: r.record.enrollmentId,
      studentId: r.record.studentId,
      code: r.code,
      fullName: r.fullName,
      record: r.record,
    });
  }
  return [...byStudent.values()].sort((a, b) => a.fullName.localeCompare(b.fullName, 'vi'));
}

// ATT-05 context: attendance rate of the enrollment, absences in the session's month
async function contextOf(tx: Db, localDate: string, enrollmentIds: string[], studentIds: string[]) {
  if (!enrollmentIds.length)
    return { rates: new Map<string, number | null>(), absences: new Map<string, number>() };
  const rates = await tx
    .select({
      enrollmentId: vEnrollmentAttendance.enrollmentId,
      rate: vEnrollmentAttendance.attendanceRate,
    })
    .from(vEnrollmentAttendance)
    .where(inArray(vEnrollmentAttendance.enrollmentId, enrollmentIds));
  const absences = await tx
    .select({ studentId: attendanceRecords.studentId, value: count() })
    .from(attendanceRecords)
    .innerJoin(sessions, eq(sessions.id, attendanceRecords.sessionId))
    .where(
      and(
        inArray(attendanceRecords.studentId, studentIds),
        eq(attendanceRecords.status, 'absent'),
        eq(sessions.status, 'scheduled'),
        sql`${sessions.attendanceTakenAt} is not null`,
        sql`date_trunc('month', ${sessions.startsAt} at time zone 'Asia/Ho_Chi_Minh')
            = date_trunc('month', ${localDate}::date)`,
      ),
    )
    .groupBy(attendanceRecords.studentId);
  return {
    rates: new Map(rates.map((r) => [r.enrollmentId, r.rate])),
    absences: new Map(absences.map((a) => [a.studentId, a.value])),
  };
}

// Teachers never get fee data, so feeStatus is only loaded for staff / admin (phase 3)
async function buildAttendance(tx: Db, session: SessionRow, user: AuthUser) {
  const roster = await rosterOf(tx, session);
  const sensitive = seesSensitiveData(user.role);
  const fees =
    sensitive && roster.length
      ? await tx
          .select({ studentId: vStudentFeeStatus.studentId, status: vStudentFeeStatus.feeStatus })
          .from(vStudentFeeStatus)
          .where(
            inArray(
              vStudentFeeStatus.studentId,
              roster.map((r) => r.studentId),
            ),
          )
      : [];
  const feeStatus = new Map(fees.map((f) => [f.studentId, f.status]));
  const ctx = await contextOf(
    tx,
    session.localDate,
    roster.map((r) => r.enrollmentId),
    roster.map((r) => r.studentId),
  );
  return {
    session: sessionDto(session),
    taken: session.attendanceTakenAt !== null,
    records: roster.map((r) => ({
      // null until attendance is saved; the default status is present
      id: r.record?.id ?? null,
      enrollment_id: r.enrollmentId,
      student: { id: r.studentId, code: r.code, full_name: r.fullName },
      ...(sensitive && { fee_status: feeStatus.get(r.studentId) ?? 'paid' }),
      status: r.record?.status ?? 'present',
      absence_excused: r.record?.absenceExcused ?? null,
      note: r.record?.note ?? null,
      updated_at: r.record?.updatedAt ?? null,
      context: {
        attendance_rate: ctx.rates.get(r.enrollmentId) ?? null,
        absences_this_month: ctx.absences.get(r.studentId) ?? 0,
      },
    })),
  };
}

export async function getAttendance(user: AuthUser, sessionId: string) {
  return buildAttendance(db, await getVisibleSession(user, sessionId), user);
}

/** Saves the whole class at once (idempotent with Idempotency-Key). Re-saving is an edit. */
export async function saveAttendance(
  user: AuthUser,
  sessionId: string,
  body: z.infer<typeof saveAttendanceBody>,
) {
  const session = await getVisibleSession(user, sessionId);
  if (session.status === 'cancelled') {
    throw new AppError(409, 'SESSION_CANCELLED', 'Buổi học đã bị hủy', 'status');
  }
  if (!session.attendanceOpen) {
    const opensAt = new Date(session.startsAt.getTime() - 15 * 60_000);
    throw new AppError(
      409,
      'ATTENDANCE_NOT_OPEN',
      'Chỉ điểm danh được từ 15 phút trước giờ học',
      undefined,
      { opens_at: opensAt.toISOString() },
    );
  }
  assertCanEdit(user, session.attendanceTakenAt);

  return withActor(user.id, async (tx) => {
    // [ĐC-8] covers first-time attendance too: it would change an approved payroll
    await assertPayrollOpen(tx, [monthOfVN(session.startsAt)]);
    const roster = await rosterOf(tx, session);
    const byEnrollment = new Map(roster.map((r) => [r.enrollmentId, r]));
    const sent = new Map(body.records.map((r, i) => [r.enrollment_id, { ...r, index: i }]));

    for (const r of body.records) {
      if (!byEnrollment.has(r.enrollment_id)) {
        throw new AppError(
          422,
          'ENROLLMENT_NOT_IN_SESSION',
          'Học viên không thuộc danh sách điểm danh của buổi này',
          `records.${sent.get(r.enrollment_id)!.index}.enrollment_id`,
        );
      }
    }

    const values = roster.map((member) => {
      const input = sent.get(member.enrollmentId);
      const status = input?.status ?? 'present';
      return {
        sessionId,
        enrollmentId: member.enrollmentId,
        studentId: member.studentId,
        status,
        absenceExcused: excuseFor(
          status,
          input?.absence_excused,
          `records.${input?.index ?? 0}.absence_excused`,
        ),
        note: input?.note ?? null,
        updatedBy: user.id,
      };
    });

    if (values.length) {
      await tx
        .insert(attendanceRecords)
        .values(values)
        .onConflictDoUpdate({
          target: [attendanceRecords.sessionId, attendanceRecords.studentId],
          set: {
            enrollmentId: sql`excluded.enrollment_id`,
            status: sql`excluded.status`,
            absenceExcused: sql`excluded.absence_excused`,
            note: sql`excluded.note`,
            updatedBy: sql`excluded.updated_by`,
          },
        });
    }
    await tx
      .update(sessions)
      .set({
        attendanceTakenAt: sql`coalesce(${sessions.attendanceTakenAt}, now())`,
        attendanceTakenBy: sql`coalesce(${sessions.attendanceTakenBy}, ${user.id}::uuid)`,
      })
      .where(eq(sessions.id, sessionId));

    return buildAttendance(tx, await getVisibleSession(user, sessionId, tx), user);
  });
}

const recordDto = (r: typeof attendanceRecords.$inferSelect) => ({
  id: r.id,
  session_id: r.sessionId,
  enrollment_id: r.enrollmentId,
  student_id: r.studentId,
  status: r.status,
  absence_excused: r.absenceExcused,
  note: r.note,
  updated_at: r.updatedAt,
});

// Edit one row after saving; the DB trigger writes the audit log
export async function updateRecord(
  user: AuthUser,
  id: string,
  body: z.infer<typeof updateRecordBody>,
) {
  const [current] = await db
    .select({
      record: attendanceRecords,
      takenAt: vSessions.attendanceTakenAt,
      startsAt: vSessions.startsAt,
    })
    .from(attendanceRecords)
    .innerJoin(vSessions, eq(vSessions.id, attendanceRecords.sessionId))
    .innerJoin(classes, eq(classes.id, vSessions.classId))
    .where(
      and(
        eq(attendanceRecords.id, id),
        visibleSessions(user, { classId: vSessions.classId, teacherId: vSessions.teacherId }),
      ),
    );
  if (!current) throw notFoundError('ATTENDANCE_RECORD_NOT_FOUND', 'Không tìm thấy dòng điểm danh');
  assertCanEdit(user, current.takenAt);

  const status = body.status ?? current.record.status;
  // keep the stored excuse when only the note changes on an absent row
  const excused =
    body.absence_excused !== undefined ? body.absence_excused : current.record.absenceExcused;

  return withActor(user.id, async (tx) => {
    await assertPayrollOpen(tx, [monthOfVN(current.startsAt)]);
    const [row] = await tx
      .update(attendanceRecords)
      .set({
        status,
        absenceExcused: excuseFor(status, excused, 'absence_excused'),
        note: body.note,
        updatedBy: user.id,
      })
      .where(eq(attendanceRecords.id, id))
      .returning();
    return recordDto(row!);
  });
}

const summaryColumns = {
  sessions_taken: sql<number>`coalesce(${vEnrollmentAttendance.sessionsTaken}, 0)`.mapWith(Number),
  present_count: sql<number>`coalesce(${vEnrollmentAttendance.presentCount}, 0)`.mapWith(Number),
  late_count: sql<number>`coalesce(${vEnrollmentAttendance.lateCount}, 0)`.mapWith(Number),
  absent_excused: sql<number>`coalesce(${vEnrollmentAttendance.absentExcused}, 0)`.mapWith(Number),
  absent_unexcused: sql<number>`coalesce(${vEnrollmentAttendance.absentUnexcused}, 0)`.mapWith(
    Number,
  ),
  // (present + late) / attended sessions, in %; null before any attendance
  attendance_rate: vEnrollmentAttendance.attendanceRate,
};

// History of one student, limited to the classes a teacher teaches
export async function studentAttendance(user: AuthUser, studentId: string, p: Pagination) {
  await assertStudentVisible(user, studentId);
  const classScope = user.role === 'teacher' ? visibleClasses(user) : undefined;

  const summary = await db
    .select({
      enrollment_id: enrollments.id,
      class_id: classes.id,
      class_name: classes.name,
      enrollment_status: enrollments.status,
      ...summaryColumns,
    })
    .from(enrollments)
    .innerJoin(classes, eq(classes.id, enrollments.classId))
    .leftJoin(vEnrollmentAttendance, eq(vEnrollmentAttendance.enrollmentId, enrollments.id))
    .where(and(eq(enrollments.studentId, studentId), classScope))
    .orderBy(desc(enrollments.startDate));

  const where = and(
    eq(attendanceRecords.studentId, studentId),
    sql`${vSessions.attendanceTakenAt} is not null`,
    eq(vSessions.status, 'scheduled'),
    classScope,
  );
  const [rows, [total]] = await Promise.all([
    db
      .select({
        record: attendanceRecords,
        startsAt: vSessions.startsAt,
        localDate: vSessions.localDate,
        classId: classes.id,
        className: classes.name,
      })
      .from(attendanceRecords)
      .innerJoin(vSessions, eq(vSessions.id, attendanceRecords.sessionId))
      .innerJoin(classes, eq(classes.id, vSessions.classId))
      .where(where)
      .orderBy(desc(vSessions.startsAt))
      .limit(p.page_size)
      .offset(offsetOf(p)),
    db
      .select({ value: count() })
      .from(attendanceRecords)
      .innerJoin(vSessions, eq(vSessions.id, attendanceRecords.sessionId))
      .innerJoin(classes, eq(classes.id, vSessions.classId))
      .where(where),
  ]);

  return {
    data: {
      summary,
      records: rows.map((r) => ({
        id: r.record.id,
        session: {
          id: r.record.sessionId,
          starts_at: r.startsAt,
          local_date: r.localDate,
          class: { id: r.classId, name: r.className },
        },
        status: r.record.status,
        absence_excused: r.record.absenceExcused,
        note: r.record.note,
      })),
    },
    meta: { page: p.page, page_size: p.page_size, total: total?.value ?? 0 },
  };
}

// ATT-08: attendance of every student of the class
export async function classSummary(user: AuthUser, classId: string) {
  await getVisibleClass(user, classId);
  const [held] = await db
    .select({ value: count() })
    .from(sessions)
    .where(
      and(
        eq(sessions.classId, classId),
        eq(sessions.status, 'scheduled'),
        sql`${sessions.attendanceTakenAt} is not null`,
      ),
    );
  const rows = await db
    .select({
      enrollment_id: enrollments.id,
      enrollment_status: enrollments.status,
      student_id: students.id,
      code: students.code,
      full_name: students.fullName,
      ...summaryColumns,
    })
    .from(enrollments)
    .innerJoin(students, eq(students.id, enrollments.studentId))
    .leftJoin(vEnrollmentAttendance, eq(vEnrollmentAttendance.enrollmentId, enrollments.id))
    .where(eq(enrollments.classId, classId))
    .orderBy(asc(students.fullName), asc(students.code));

  return {
    class_id: classId,
    sessions_held: held?.value ?? 0,
    students: rows.map(({ student_id, code, full_name, ...r }) => ({
      ...r,
      student: { id: student_id, code, full_name },
    })),
  };
}
