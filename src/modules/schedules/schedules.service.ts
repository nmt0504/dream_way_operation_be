import { and, asc, eq, getTableColumns } from 'drizzle-orm';
import type { z } from 'zod';

import { db } from '../../db';
import { classSchedules, classes } from '../../db/schema';
import { notFoundError } from '../../lib/app-error';
import { visibleClasses } from '../../lib/branch-scope';
import { todayVN } from '../../lib/dates';
import type { AuthUser } from '../../middlewares/authenticate';
import { getVisibleClass } from '../classes/classes.service';
import { assertActiveTeachers } from '../teachers/teachers.service';
import { type ScheduleInput, toScheduleValues, type updateScheduleBody } from './schedules.schemas';

type ScheduleRow = typeof classSchedules.$inferSelect;

const scheduleDto = (s: ScheduleRow) => ({
  id: s.id,
  class_id: s.classId,
  weekday: s.weekday,
  // DB returns HH:MM:SS
  start_time: s.startTime.slice(0, 5),
  duration_min: s.durationMin,
  room_id: s.roomId,
  teacher_id: s.teacherId,
  valid_from: s.validFrom,
  valid_to: s.validTo,
});

async function getVisibleSchedule(user: AuthUser, id: string) {
  const [row] = await db
    .select(getTableColumns(classSchedules))
    .from(classSchedules)
    .innerJoin(classes, eq(classes.id, classSchedules.classId))
    .where(and(eq(classSchedules.id, id), visibleClasses(user)));
  if (!row) throw notFoundError('SCHEDULE_NOT_FOUND', 'Không tìm thấy ca học');
  return row;
}

export async function listSchedules(user: AuthUser, classId: string) {
  await getVisibleClass(user, classId);
  const rows = await db
    .select()
    .from(classSchedules)
    .where(eq(classSchedules.classId, classId))
    .orderBy(asc(classSchedules.weekday), asc(classSchedules.startTime));
  return rows.map(scheduleDto);
}

export async function createSchedule(user: AuthUser, classId: string, body: ScheduleInput) {
  await getVisibleClass(user, classId);
  await assertActiveTeachers(db, [body.teacher_id], 'teacher_id');
  const [row] = await db
    .insert(classSchedules)
    .values(toScheduleValues(classId, body, todayVN()))
    .returning();
  if (!row) throw new Error('insert returned no row');
  return scheduleDto(row);
}

// Phase 2 [ĐC-1]: also regenerate future sessions that are not attended / not edited by hand
export async function updateSchedule(
  user: AuthUser,
  id: string,
  body: z.infer<typeof updateScheduleBody>,
) {
  await getVisibleSchedule(user, id);
  if (body.teacher_id) await assertActiveTeachers(db, [body.teacher_id], 'teacher_id');
  const [row] = await db
    .update(classSchedules)
    .set({
      weekday: body.weekday,
      startTime: body.start_time,
      durationMin: body.duration_min,
      roomId: body.room_id,
      teacherId: body.teacher_id,
      validFrom: body.valid_from,
      validTo: body.valid_to,
    })
    .where(eq(classSchedules.id, id))
    .returning();
  return scheduleDto(row!);
}

/**
 * Ends the schedule today. A schedule that has not started yet is deleted.
 * Phase 2 [ĐC-1]: also cancel its future sessions that are not attended.
 */
export async function endSchedule(user: AuthUser, id: string) {
  const schedule = await getVisibleSchedule(user, id);
  const today = todayVN();
  if (schedule.validFrom > today) {
    await db.delete(classSchedules).where(eq(classSchedules.id, id));
  } else if (!schedule.validTo || schedule.validTo > today) {
    await db.update(classSchedules).set({ validTo: today }).where(eq(classSchedules.id, id));
  }
}
