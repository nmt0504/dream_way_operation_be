import { type SQL, and, asc, eq, gt, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';

import { db } from '../../db';
import { classes, sessions } from '../../db/schema';
import type { Tx } from '../../db/tx';
import { formatSlotVN } from '../../lib/dates';

type Db = Tx | typeof db;

// Sessions are generated this many days ahead (today included)
export const GENERATE_DAYS = 28;

const idList = (ids: string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

/**
 * Creates the future sessions of open classes from their fixed schedules, from today up to `until`
 * (default: GENERATE_DAYS ahead). Idempotent: one session per (schedule, occurrence date), so a date
 * whose session was moved, cancelled or kept by hand is never generated again.
 */
export async function generateSessions(
  tx: Db,
  target: { scheduleIds?: string[]; classIds?: string[]; until?: string } = {},
): Promise<number> {
  if (target.scheduleIds?.length === 0 || target.classIds?.length === 0) return 0;
  const until = target.until
    ? sql`${target.until}::date`
    : sql`core.today_vn() + ${GENERATE_DAYS - 1}::int`;

  const result = await tx.execute(sql`
    insert into core.sessions
      (class_id, schedule_id, teacher_id, room_id, starts_at, duration_min, occurrence_date)
    select cs.class_id, cs.id, cs.teacher_id, cs.room_id,
           (d.day + cs.start_time) at time zone 'Asia/Ho_Chi_Minh', cs.duration_min, d.day
      from core.class_schedules cs
      join core.classes c on c.id = cs.class_id and c.status = 'open'
      cross join lateral (
        select g::date as day
          from generate_series(
                 greatest(cs.valid_from, c.starts_on, core.today_vn())::timestamp,
                 least(cs.valid_to, c.ends_on, ${until})::timestamp,
                 interval '1 day') g
      ) d
     where extract(isodow from d.day) = cs.weekday
       and (d.day + cs.start_time) at time zone 'Asia/Ho_Chi_Minh' > now()
       ${target.scheduleIds ? sql`and cs.id in (${idList(target.scheduleIds)})` : sql``}
       ${target.classIds ? sql`and cs.class_id in (${idList(target.classIds)})` : sql``}
    on conflict (schedule_id, occurrence_date) do nothing`);
  return result.rowCount ?? 0;
}

export type Warning = { code: string; message: string; session_id?: string };

/**
 * [ĐC-1] Deletes generated sessions that have not happened yet (not attended, not edited by hand,
 * not cancelled) and returns warnings for future sessions kept because they were edited by hand or
 * already attended. `afterDate` limits it to occurrences after that local date (ending a schedule).
 */
export async function removeFutureGenerated(
  tx: Tx,
  scope: { scheduleIds?: string[]; classId?: string; afterDate?: string },
): Promise<Warning[]> {
  const owner: SQL | undefined = scope.classId
    ? eq(sessions.classId, scope.classId)
    : inArray(sessions.scheduleId, scope.scheduleIds ?? []);
  const future = scope.afterDate
    ? sql`(${sessions.startsAt} at time zone 'Asia/Ho_Chi_Minh')::date > ${scope.afterDate}::date`
    : gt(sessions.startsAt, sql`now()`);
  const live = and(owner, future, eq(sessions.status, 'scheduled'));

  await tx
    .delete(sessions)
    .where(and(live, isNull(sessions.attendanceTakenAt), eq(sessions.isManual, false)));

  const kept = await tx
    .select({
      id: sessions.id,
      startsAt: sessions.startsAt,
      durationMin: sessions.durationMin,
      className: classes.name,
    })
    .from(sessions)
    .innerJoin(classes, eq(classes.id, sessions.classId))
    .where(and(live, or(eq(sessions.isManual, true), isNotNull(sessions.attendanceTakenAt))))
    .orderBy(asc(sessions.startsAt));

  return kept.map((s) => ({
    code: 'SESSION_KEPT',
    message: `Buổi ${s.className} ${formatSlotVN(s.startsAt, s.durationMin)} đã sửa tay hoặc đã điểm danh nên giữ nguyên`,
    session_id: s.id,
  }));
}
