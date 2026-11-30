import { and, asc, eq, getTableColumns } from 'drizzle-orm';
import type { z } from 'zod';

import { db } from '../../db';
import { classSchedules, classes, sessions } from '../../db/schema';
import { withActor } from '../../db/tx';
import { notFoundError } from '../../lib/app-error';
import { visibleClasses } from '../../lib/branch-scope';
import { todayVN } from '../../lib/dates';
import type { AuthUser } from '../../middlewares/authenticate';
import { getVisibleClass } from '../classes/classes.service';
import { generateSessions, removeFutureGenerated } from '../sessions/sessions.generator';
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
  return withActor(user.id, async (tx) => {
    const [row] = await tx
      .insert(classSchedules)
      .values(toScheduleValues(classId, body, todayVN()))
      .returning();
    if (!row) throw new Error('insert returned no row');
    await generateSessions(tx, { scheduleIds: [row.id] });
    return scheduleDto(row);
  });
}

/**
 * [ĐC-1] Future generated sessions follow the new schedule; sessions edited by hand or already
 * attended are kept and returned as warnings.
 */
export async function updateSchedule(
  user: AuthUser,
  id: string,
  body: z.infer<typeof updateScheduleBody>,
) {
  await getVisibleSchedule(user, id);
  if (body.teacher_id) await assertActiveTeachers(db, [body.teacher_id], 'teacher_id');
  return withActor(user.id, async (tx) => {
    const [row] = await tx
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
    const warnings = await removeFutureGenerated(tx, { scheduleIds: [id] });
    await generateSessions(tx, { scheduleIds: [id] });
    return { data: scheduleDto(row!), warnings };
  });
}

/**
 * Ends the schedule today and removes its future generated sessions [ĐC-1]. A schedule that has
 * not started yet is deleted; sessions kept by hand are detached from it.
 */
export async function endSchedule(user: AuthUser, id: string) {
  const schedule = await getVisibleSchedule(user, id);
  const today = todayVN();
  return withActor(user.id, async (tx) => {
    if (schedule.validFrom > today) {
      const warnings = await removeFutureGenerated(tx, { scheduleIds: [id] });
      await tx.update(sessions).set({ scheduleId: null }).where(eq(sessions.scheduleId, id));
      await tx.delete(classSchedules).where(eq(classSchedules.id, id));
      return warnings;
    }
    if (schedule.validTo && schedule.validTo <= today) return [];
    await tx.update(classSchedules).set({ validTo: today }).where(eq(classSchedules.id, id));
    return removeFutureGenerated(tx, { scheduleIds: [id], afterDate: today });
  });
}
