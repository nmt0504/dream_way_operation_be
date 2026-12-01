import { and, asc, between, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import type { z } from 'zod';

import { db } from '../../db';
import { classes, rooms, sessions, teachers, vSessions } from '../../db/schema';
import { type Tx, withActor } from '../../db/tx';
import { AppError, notFoundError } from '../../lib/app-error';
import { branchScope, visibleClasses, visibleSessions } from '../../lib/branch-scope';
import { daysBetween, formatSlotVN, monthOfVN, todayVN } from '../../lib/dates';
import type { AuthUser } from '../../middlewares/authenticate';
import { classNotFound } from '../classes/classes.service';
import { assertPayrollOpen, monthsBetween } from '../payroll/payroll.lock';
import { assertActiveTeachers } from '../teachers/teachers.service';
import { type Warning, generateSessions } from './sessions.generator';
import {
  MAX_RANGE_DAYS,
  type bulkCancelBody,
  type checkConflictsBody,
  type createSessionBody,
  type listSessionsQuery,
  type updateSessionBody,
} from './sessions.schemas';

type Db = Tx | typeof db;

export const sessionNotFound = () => notFoundError('SESSION_NOT_FOUND', 'Không tìm thấy buổi học');

const selectSessions = (tx: Db) =>
  tx
    .select({
      id: vSessions.id,
      classId: vSessions.classId,
      className: classes.name,
      classColor: classes.color,
      branchId: classes.branchId,
      scheduleId: vSessions.scheduleId,
      teacherId: vSessions.teacherId,
      teacherName: teachers.fullName,
      honorific: teachers.honorific,
      roomId: vSessions.roomId,
      roomName: rooms.name,
      startsAt: vSessions.startsAt,
      endsAt: vSessions.endsAt,
      localDate: vSessions.localDate,
      durationMin: vSessions.durationMin,
      kind: vSessions.kind,
      status: vSessions.status,
      cancelReason: vSessions.cancelReason,
      isManual: vSessions.isManual,
      attendanceTakenAt: vSessions.attendanceTakenAt,
      displayStatus: vSessions.displayStatus,
      needsAttendance: vSessions.needsAttendance,
      attendanceOpen: vSessions.attendanceOpen,
    })
    .from(vSessions)
    .innerJoin(classes, eq(classes.id, vSessions.classId))
    .innerJoin(teachers, eq(teachers.id, vSessions.teacherId))
    .leftJoin(rooms, eq(rooms.id, vSessions.roomId));

export type SessionRow = Awaited<ReturnType<typeof selectSessions>>[number];

export const sessionDto = (s: SessionRow) => ({
  id: s.id,
  class: { id: s.classId, name: s.className, color: s.classColor, branch_id: s.branchId },
  schedule_id: s.scheduleId,
  teacher: { id: s.teacherId, full_name: s.teacherName, honorific: s.honorific },
  room: s.roomId ? { id: s.roomId, name: s.roomName } : null,
  starts_at: s.startsAt,
  ends_at: s.endsAt,
  local_date: s.localDate,
  duration_min: s.durationMin,
  kind: s.kind,
  status: s.status,
  cancel_reason: s.cancelReason,
  is_manual: s.isManual,
  attendance_taken_at: s.attendanceTakenAt,
  // cancelled | attended | in_progress | not_attended
  display_status: s.displayStatus,
  needs_attendance: s.needsAttendance,
  attendance_open: s.attendanceOpen,
});

const visible = (user: AuthUser) =>
  visibleSessions(user, { classId: vSessions.classId, teacherId: vSessions.teacherId });

// 404 when the session does not exist or the user may not see it (GV**)
export async function getVisibleSession(user: AuthUser, id: string, tx: Db = db) {
  const [row] = await selectSessions(tx).where(and(eq(vSessions.id, id), visible(user)));
  if (!row) throw sessionNotFound();
  return row;
}

const loadSession = async (tx: Db, id: string) => {
  const [row] = await selectSessions(tx).where(eq(vSessions.id, id));
  return sessionDto(row!);
};

export async function listSessions(
  user: AuthUser,
  q: z.infer<typeof listSessionsQuery>,
): Promise<ReturnType<typeof sessionDto>[]> {
  const days = daysBetween(q.from, q.to);
  if (days < 0)
    throw new AppError(400, 'VALIDATION_ERROR', 'Ngày kết thúc phải sau ngày bắt đầu', 'to');
  if (days >= MAX_RANGE_DAYS) {
    throw new AppError(400, 'VALIDATION_ERROR', `Tối đa ${MAX_RANGE_DAYS} ngày mỗi lần xem`, 'to');
  }
  if (q.branch_id) branchScope(user, q.branch_id);

  const rows = await selectSessions(db)
    .where(
      and(
        visible(user),
        between(vSessions.localDate, q.from, q.to),
        q.class_id ? eq(vSessions.classId, q.class_id) : undefined,
        q.teacher_id ? eq(vSessions.teacherId, q.teacher_id) : undefined,
        q.room_id ? eq(vSessions.roomId, q.room_id) : undefined,
        q.branch_id ? eq(classes.branchId, q.branch_id) : undefined,
      ),
    )
    .orderBy(asc(vSessions.startsAt), asc(classes.name));
  return rows.map(sessionDto);
}

export async function listToday(user: AuthUser) {
  const rows = await selectSessions(db)
    .where(and(visible(user), eq(vSessions.localDate, todayVN())))
    .orderBy(asc(vSessions.startsAt), asc(classes.name));
  return rows.map(sessionDto);
}

/** SCH-06: scheduled sessions overlapping the slot in the same room or with the same teacher. */
export async function findConflicts(
  tx: Db,
  slot: {
    startsAt: Date;
    durationMin: number;
    roomId?: string | null;
    teacherId?: string;
    excludeId?: string;
  },
): Promise<Warning[]> {
  if (!slot.roomId && !slot.teacherId) return [];
  const end = new Date(slot.startsAt.getTime() + slot.durationMin * 60_000);
  const rows = await tx
    .select({
      id: sessions.id,
      startsAt: sessions.startsAt,
      durationMin: sessions.durationMin,
      roomId: sessions.roomId,
      teacherId: sessions.teacherId,
      className: classes.name,
      roomName: rooms.name,
      teacherName: teachers.fullName,
    })
    .from(sessions)
    .innerJoin(classes, eq(classes.id, sessions.classId))
    .innerJoin(teachers, eq(teachers.id, sessions.teacherId))
    .leftJoin(rooms, eq(rooms.id, sessions.roomId))
    .where(
      and(
        eq(sessions.status, 'scheduled'),
        sql`${sessions.startsAt} < ${end.toISOString()}::timestamptz`,
        sql`${sessions.startsAt} + make_interval(mins => ${sessions.durationMin}) > ${slot.startsAt.toISOString()}::timestamptz`,
        or(
          slot.roomId ? eq(sessions.roomId, slot.roomId) : undefined,
          slot.teacherId ? eq(sessions.teacherId, slot.teacherId) : undefined,
        ),
        slot.excludeId ? ne(sessions.id, slot.excludeId) : undefined,
      ),
    )
    .orderBy(asc(sessions.startsAt));

  const warnings: Warning[] = [];
  for (const r of rows) {
    const when = formatSlotVN(r.startsAt, r.durationMin);
    if (slot.roomId && r.roomId === slot.roomId) {
      warnings.push({
        code: 'ROOM_CONFLICT',
        message: `Trùng phòng ${r.roomName} với ${r.className} ${when}`,
        session_id: r.id,
      });
    }
    if (slot.teacherId && r.teacherId === slot.teacherId) {
      warnings.push({
        code: 'TEACHER_CONFLICT',
        message: `${r.teacherName} đang dạy ${r.className} ${when}`,
        session_id: r.id,
      });
    }
  }
  return warnings;
}

export const checkConflicts = (body: z.infer<typeof checkConflictsBody>) =>
  findConflicts(db, {
    startsAt: new Date(body.starts_at),
    durationMin: body.duration_min,
    roomId: body.room_id,
    teacherId: body.teacher_id,
    excludeId: body.exclude_session_id,
  });

async function getManagedClass(user: AuthUser, classId: string) {
  const [row] = await db
    .select()
    .from(classes)
    .where(and(eq(classes.id, classId), visibleClasses(user)));
  if (!row) throw classNotFound();
  return row;
}

const sessionCancelled = () =>
  new AppError(409, 'SESSION_CANCELLED', 'Buổi học đã bị hủy', 'status');

// Makeup / one-off session. Overlaps are warnings, the session is still saved.
export async function createSession(user: AuthUser, body: z.infer<typeof createSessionBody>) {
  const cls = await getManagedClass(user, body.class_id);
  if (cls.status === 'closed') {
    throw new AppError(409, 'CLASS_CLOSED', 'Lớp đã đóng, không thêm buổi được', 'class_id');
  }
  await assertActiveTeachers(db, [body.teacher_id], 'teacher_id');

  return withActor(user.id, async (tx) => {
    await assertPayrollOpen(tx, [monthOfVN(new Date(body.starts_at))]);
    const [row] = await tx
      .insert(sessions)
      .values({
        classId: cls.id,
        kind: body.kind,
        startsAt: new Date(body.starts_at),
        durationMin: body.duration_min,
        roomId: body.room_id ?? null,
        teacherId: body.teacher_id,
        isManual: true,
      })
      .returning({ id: sessions.id, startsAt: sessions.startsAt });
    const warnings = await findConflicts(tx, {
      startsAt: row!.startsAt,
      durationMin: body.duration_min,
      roomId: body.room_id,
      teacherId: body.teacher_id,
      excludeId: row!.id,
    });
    return { data: await loadSession(tx, row!.id), warnings };
  });
}

// Reschedule / change room / substitute teacher; marks the session as edited by hand
export async function updateSession(
  user: AuthUser,
  id: string,
  body: z.infer<typeof updateSessionBody>,
) {
  const current = await getVisibleSession(user, id);
  if (current.status === 'cancelled') throw sessionCancelled();
  if (body.teacher_id && body.teacher_id !== current.teacherId) {
    await assertActiveTeachers(db, [body.teacher_id], 'teacher_id');
  }

  return withActor(user.id, async (tx) => {
    await assertPayrollOpen(tx, [
      monthOfVN(current.startsAt),
      ...(body.starts_at ? [monthOfVN(new Date(body.starts_at))] : []),
    ]);
    const [row] = await tx
      .update(sessions)
      .set({
        startsAt: body.starts_at ? new Date(body.starts_at) : undefined,
        durationMin: body.duration_min,
        roomId: body.room_id,
        teacherId: body.teacher_id,
        isManual: true,
      })
      .where(eq(sessions.id, id))
      .returning();
    const warnings = await findConflicts(tx, {
      startsAt: row!.startsAt,
      durationMin: row!.durationMin,
      roomId: row!.roomId,
      teacherId: row!.teacherId,
      excludeId: id,
    });
    return { data: await loadSession(tx, id), warnings };
  });
}

export async function cancelSession(user: AuthUser, id: string, reason: string) {
  const current = await getVisibleSession(user, id);
  if (current.status === 'cancelled') throw sessionCancelled();
  if (current.attendanceTakenAt) {
    throw new AppError(409, 'SESSION_ATTENDED', 'Buổi học đã điểm danh, không hủy được');
  }
  await withActor(user.id, async (tx) => {
    await assertPayrollOpen(tx, [monthOfVN(current.startsAt)]);
    await tx
      .update(sessions)
      .set({ status: 'cancelled', cancelReason: reason })
      .where(eq(sessions.id, id));
  });
  return loadSession(db, id);
}

/**
 * [ĐC-2] Cancels every not-attended session in a date range for a branch or a list of classes
 * (e.g. Tết). Sessions not generated yet are generated first, so the cancellation also covers
 * dates beyond the 4-week window and the job never recreates them.
 */
export async function bulkCancel(user: AuthUser, body: z.infer<typeof bulkCancelBody>) {
  const days = daysBetween(body.from, body.to);
  if (days < 0)
    throw new AppError(400, 'VALIDATION_ERROR', 'Ngày kết thúc phải sau ngày bắt đầu', 'to');
  if (days >= MAX_RANGE_DAYS) {
    throw new AppError(400, 'VALIDATION_ERROR', `Tối đa ${MAX_RANGE_DAYS} ngày mỗi lần hủy`, 'to');
  }

  let classIds: string[];
  if (body.branch_id) {
    branchScope(user, body.branch_id);
    const rows = await db
      .select({ id: classes.id })
      .from(classes)
      .where(eq(classes.branchId, body.branch_id));
    classIds = rows.map((r) => r.id);
  } else {
    classIds = [...new Set(body.class_ids!)];
    const rows = await db
      .select({ id: classes.id })
      .from(classes)
      .where(and(inArray(classes.id, classIds), visibleClasses(user)));
    if (rows.length !== classIds.length) throw classNotFound();
  }
  if (!classIds.length) return { cancelled: 0, skipped_attended: 0 };

  return withActor(user.id, async (tx) => {
    await assertPayrollOpen(tx, monthsBetween(body.from, body.to));
    await generateSessions(tx, { classIds, until: body.to });
    const inRange = and(
      inArray(sessions.classId, classIds),
      eq(sessions.status, 'scheduled'),
      sql`(${sessions.startsAt} at time zone 'Asia/Ho_Chi_Minh')::date between ${body.from}::date and ${body.to}::date`,
    );
    const cancelled = await tx
      .update(sessions)
      .set({ status: 'cancelled', cancelReason: body.reason })
      .where(and(inRange, isNull(sessions.attendanceTakenAt)))
      .returning({ id: sessions.id });
    const attended = await tx
      .select({ id: sessions.id })
      .from(sessions)
      .where(and(inRange, isNotNull(sessions.attendanceTakenAt)));
    return { cancelled: cancelled.length, skipped_attended: attended.length };
  });
}
