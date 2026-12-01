import { and, asc, eq, isNull, sql } from 'drizzle-orm';

import { db } from '../../db';
import {
  classes,
  payrollItems,
  payrollPeriods,
  teachers,
  users,
  vPayrollPreview,
  vSessions,
} from '../../db/schema';
import { type Tx, withActor } from '../../db/tx';
import { AppError, notFoundError } from '../../lib/app-error';
import { formatMonthVN, todayVN } from '../../lib/dates';
import { type Pagination, paged } from '../../lib/pagination';

type Db = Tx | typeof db;
type RateType = 'hour' | 'session';

const periodDate = (month: string) => `${month}-01`;
const monthOf = (period: string) => period.slice(0, 7);

// A period can only be approved once the month is over (Vietnam time)
const monthEnded = (month: string) => month < todayVN().slice(0, 7);

function nextMonthStartVN(month: string) {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return m === 12 ? `01/01/${y + 1}` : `01/${String(m + 1).padStart(2, '0')}/${y}`;
}

async function findPeriod(tx: Db, month: string) {
  const [row] = await tx
    .select({
      id: payrollPeriods.id,
      status: payrollPeriods.status,
      approvedAt: payrollPeriods.approvedAt,
      approvedById: payrollPeriods.approvedBy,
      approvedByName: users.fullName,
    })
    .from(payrollPeriods)
    .leftJoin(users, eq(users.id, payrollPeriods.approvedBy))
    .where(eq(payrollPeriods.period, periodDate(month)));
  return row;
}

/**
 * Sessions paid in the month: once approved, the sessions locked to the period; before that,
 * every attended session of the month (same rule as v_payroll_preview).
 */
const paidSessionsWhere = (month: string, periodId: string | null) =>
  periodId
    ? sql`s.payroll_period_id = ${periodId}`
    : sql`s.status = 'scheduled' and s.attendance_taken_at is not null
          and date_trunc('month', s.starts_at at time zone 'Asia/Ho_Chi_Minh')::date = ${periodDate(month)}::date`;

/**
 * A session is taught as a substitute when its teacher is not the one of the fixed schedule it
 * came from, or does not teach the class at all.
 */
const IS_SUBSTITUTE = sql`(cs.teacher_id is not null and cs.teacher_id <> s.teacher_id)
  or not core.is_class_teacher(s.class_id, s.teacher_id)`;

async function substituteCounts(tx: Db, month: string, periodId: string | null) {
  const res = await tx.execute<{ teacher_id: string; n: number }>(sql`
    select s.teacher_id, count(*)::int as n
      from core.sessions s
      left join core.class_schedules cs on cs.id = s.schedule_id
     where ${paidSessionsWhere(month, periodId)} and (${IS_SUBSTITUTE})
     group by s.teacher_id`);
  return new Map(res.rows.map((r) => [r.teacher_id, r.n]));
}

type Item = {
  teacherId: string;
  fullName: string;
  honorific: string;
  subject: string | null;
  sessionsCount: number;
  hours: number;
  rateType: RateType | null;
  rate: number | null;
  amount: number | null;
};

// Approved: the snapshot in payroll_items. Pending: the live preview (rate null = missing rate).
async function itemsOf(tx: Db, month: string, periodId: string | null): Promise<Item[]> {
  const teacherCols = {
    teacherId: teachers.id,
    fullName: teachers.fullName,
    honorific: teachers.honorific,
    subject: teachers.subject,
  };
  if (periodId) {
    return tx
      .select({
        ...teacherCols,
        sessionsCount: payrollItems.sessionsCount,
        hours: payrollItems.hours,
        rateType: payrollItems.rateType,
        rate: payrollItems.rate,
        amount: payrollItems.amount,
      })
      .from(payrollItems)
      .innerJoin(teachers, eq(teachers.id, payrollItems.teacherId))
      .where(eq(payrollItems.periodId, periodId))
      .orderBy(asc(teachers.fullName));
  }
  return tx
    .select({
      ...teacherCols,
      sessionsCount: vPayrollPreview.sessionsCount,
      hours: vPayrollPreview.hours,
      rateType: vPayrollPreview.rateType,
      rate: vPayrollPreview.rate,
      amount: vPayrollPreview.amount,
    })
    .from(vPayrollPreview)
    .innerJoin(teachers, eq(teachers.id, vPayrollPreview.teacherId))
    .where(eq(vPayrollPreview.period, periodDate(month)))
    .orderBy(asc(teachers.fullName));
}

// Sessions of the month whose start time has passed but attendance was never saved: not paid
async function unattendedSessions(tx: Db, month: string) {
  return tx
    .select({
      id: vSessions.id,
      startsAt: vSessions.startsAt,
      localDate: vSessions.localDate,
      classId: classes.id,
      className: classes.name,
      teacherId: teachers.id,
      teacherName: teachers.fullName,
    })
    .from(vSessions)
    .innerJoin(classes, eq(classes.id, vSessions.classId))
    .innerJoin(teachers, eq(teachers.id, vSessions.teacherId))
    .where(
      and(
        eq(vSessions.needsAttendance, true),
        sql`date_trunc('month', ${vSessions.localDate})::date = ${periodDate(month)}::date`,
      ),
    )
    .orderBy(asc(vSessions.startsAt));
}

const teacherRef = (i: Pick<Item, 'teacherId' | 'fullName' | 'honorific'>) => ({
  id: i.teacherId,
  full_name: i.fullName,
  honorific: i.honorific,
});

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const round2 = (n: number) => Math.round(n * 100) / 100;

export async function getPeriod(month: string, tx: Db = db) {
  const period = await findPeriod(tx, month);
  const approved = period?.status === 'approved';
  const periodId = approved ? period.id : null;
  // sequential: `tx` may be a transaction, whose single client cannot run queries in parallel
  const items = await itemsOf(tx, month, periodId);
  const subs = await substituteCounts(tx, month, periodId);
  const unattended = await unattendedSessions(tx, month);
  const missingRate = approved ? [] : items.filter((i) => i.rate === null);

  return {
    month,
    status: period?.status ?? 'pending',
    approved_at: period?.approvedAt ?? null,
    approved_by: period?.approvedById
      ? { id: period.approvedById, full_name: period.approvedByName }
      : null,
    can_approve: !approved && missingRate.length === 0 && monthEnded(month),
    totals: {
      teachers: items.length,
      sessions: sum(items.map((i) => i.sessionsCount)),
      hours: round2(sum(items.map((i) => i.hours))),
      // pending: teachers without a rate count as 0 until a rate is added
      amount: sum(items.map((i) => i.amount ?? 0)),
      substitute_sessions: sum([...subs.values()]),
    },
    items: items.map((i) => ({
      teacher: { ...teacherRef(i), subject: i.subject },
      sessions_count: i.sessionsCount,
      hours: i.hours,
      substitute_sessions: subs.get(i.teacherId) ?? 0,
      rate_type: i.rateType,
      rate: i.rate,
      amount: i.amount,
    })),
    alerts: {
      missing_rate_teachers: missingRate.map(teacherRef),
      unattended_sessions: unattended.map((s) => ({
        id: s.id,
        starts_at: s.startsAt,
        local_date: s.localDate,
        class: { id: s.classId, name: s.className },
        teacher: { id: s.teacherId, full_name: s.teacherName },
      })),
    },
  };
}

export async function listPeriods(p: Pagination) {
  const [periods, preview, approvedItems] = await Promise.all([
    db
      .select({
        period: payrollPeriods.period,
        status: payrollPeriods.status,
        approvedAt: payrollPeriods.approvedAt,
        approvedById: payrollPeriods.approvedBy,
        approvedByName: users.fullName,
      })
      .from(payrollPeriods)
      .leftJoin(users, eq(users.id, payrollPeriods.approvedBy)),
    db
      .select({
        period: vPayrollPreview.period,
        teachers: sql<number>`count(*)::int`,
        sessions: sql<number>`sum(${vPayrollPreview.sessionsCount})::int`,
        hours: sql<number>`sum(${vPayrollPreview.hours})`.mapWith(Number),
        amount: sql<number>`coalesce(sum(${vPayrollPreview.amount}), 0)`.mapWith(Number),
        missingRate: sql<number>`count(*) filter (where ${vPayrollPreview.rate} is null)::int`,
      })
      .from(vPayrollPreview)
      .groupBy(vPayrollPreview.period),
    db
      .select({
        period: payrollPeriods.period,
        teachers: sql<number>`count(*)::int`,
        sessions: sql<number>`sum(${payrollItems.sessionsCount})::int`,
        hours: sql<number>`sum(${payrollItems.hours})`.mapWith(Number),
        amount: sql<number>`sum(${payrollItems.amount})`.mapWith(Number),
      })
      .from(payrollItems)
      .innerJoin(payrollPeriods, eq(payrollPeriods.id, payrollItems.periodId))
      .where(eq(payrollPeriods.status, 'approved'))
      .groupBy(payrollPeriods.period),
  ]);

  const byPeriod = new Map(periods.map((r) => [r.period, r]));
  const previewBy = new Map(preview.map((r) => [r.period, r]));
  const approvedBy = new Map(approvedItems.map((r) => [r.period, r]));
  // a month is listed once it has a period row or at least one attended session
  const all = [...new Set([...byPeriod.keys(), ...previewBy.keys()])].sort().reverse();

  const rows = all.map((period) => {
    const row = byPeriod.get(period);
    const approved = row?.status === 'approved';
    const agg = approved ? approvedBy.get(period) : previewBy.get(period);
    return {
      month: monthOf(period),
      status: row?.status ?? 'pending',
      approved_at: row?.approvedAt ?? null,
      approved_by: row?.approvedById
        ? { id: row.approvedById, full_name: row.approvedByName }
        : null,
      teachers: agg?.teachers ?? 0,
      sessions: agg?.sessions ?? 0,
      hours: round2(agg?.hours ?? 0),
      amount: agg?.amount ?? 0,
      missing_rate_teachers: approved ? 0 : (previewBy.get(period)?.missingRate ?? 0),
    };
  });
  const start = (p.page - 1) * p.page_size;
  return paged(rows.slice(start, start + p.page_size), rows.length, p);
}

export async function getTeacherPayroll(month: string, teacherId: string) {
  const [teacher] = await db.select().from(teachers).where(eq(teachers.id, teacherId));
  if (!teacher) throw notFoundError('TEACHER_NOT_FOUND', 'Không tìm thấy giáo viên');

  const period = await findPeriod(db, month);
  const periodId = period?.status === 'approved' ? period.id : null;
  const [item] = (await itemsOf(db, month, periodId)).filter((i) => i.teacherId === teacherId);

  const res = await db.execute<{
    id: string;
    starts_at: Date;
    local_date: string;
    duration_min: number;
    kind: string;
    class_id: string;
    class_name: string;
    is_substitute: boolean;
    sub_for_id: string | null;
    sub_for_name: string | null;
    sub_for_honorific: string | null;
  }>(sql`
    select s.id, s.starts_at, (s.starts_at at time zone 'Asia/Ho_Chi_Minh')::date::text as local_date,
           s.duration_min, s.kind, c.id as class_id, c.name as class_name,
           coalesce(${IS_SUBSTITUTE}, false) as is_substitute,
           st.id as sub_for_id, st.full_name as sub_for_name, st.honorific as sub_for_honorific
      from core.sessions s
      join core.classes c on c.id = s.class_id
      left join core.class_schedules cs on cs.id = s.schedule_id
      left join core.teachers st on st.id = cs.teacher_id and cs.teacher_id <> s.teacher_id
     where s.teacher_id = ${teacherId} and ${paidSessionsWhere(month, periodId)}
     order by s.starts_at`);

  const rateType = item?.rateType ?? null;
  const rate = item?.rate ?? null;
  // per-session amount for display; the period total (item amount) is rounded once, so the sum
  // of these can differ from it by a few đồng for hourly rates
  const amountOf = (durationMin: number) =>
    rate === null ? null : rateType === 'hour' ? Math.round((durationMin / 60) * rate) : rate;

  const sessions = res.rows.map((s) => ({
    id: s.id,
    starts_at: new Date(s.starts_at),
    local_date: s.local_date,
    duration_min: s.duration_min,
    kind: s.kind,
    class: { id: s.class_id, name: s.class_name },
    is_substitute: s.is_substitute,
    // the scheduled teacher this session replaced, when known
    substitute_for: s.sub_for_id
      ? { id: s.sub_for_id, full_name: s.sub_for_name, honorific: s.sub_for_honorific }
      : null,
    amount: amountOf(s.duration_min),
  }));

  return {
    month,
    status: period?.status ?? 'pending',
    teacher: {
      id: teacher.id,
      full_name: teacher.fullName,
      honorific: teacher.honorific,
      subject: teacher.subject,
    },
    summary: {
      sessions_count: item?.sessionsCount ?? 0,
      hours: item?.hours ?? 0,
      substitute_sessions: sessions.filter((s) => s.is_substitute).length,
      rate_type: rateType,
      rate,
      amount: item?.amount ?? (item ? null : 0),
    },
    sessions,
  };
}

/** PAY-06: snapshot pay lines and lock the month's sessions (core.approve_payroll). */
export async function approvePeriod(actorId: string, month: string) {
  // approving early would lock the rest of the month: its sessions could no longer be marked
  if (!monthEnded(month)) {
    throw new AppError(
      409,
      'PAYROLL_PERIOD_NOT_ENDED',
      `Tháng ${formatMonthVN(month)} chưa kết thúc. Chỉ duyệt được từ ngày ${nextMonthStartVN(month)}.`,
    );
  }
  return withActor(actorId, async (tx) => {
    await tx
      .insert(payrollPeriods)
      .values({ period: periodDate(month) })
      .onConflictDoNothing({ target: payrollPeriods.period });
    const [period] = await tx
      .select()
      .from(payrollPeriods)
      .where(eq(payrollPeriods.period, periodDate(month)))
      .for('update');
    if (period!.status === 'approved') {
      throw new AppError(
        409,
        'PAYROLL_ALREADY_APPROVED',
        `Kỳ lương tháng ${formatMonthVN(month)} đã được duyệt`,
      );
    }
    const missing = await tx
      .select({ id: teachers.id, full_name: teachers.fullName, honorific: teachers.honorific })
      .from(vPayrollPreview)
      .innerJoin(teachers, eq(teachers.id, vPayrollPreview.teacherId))
      .where(and(eq(vPayrollPreview.period, periodDate(month)), isNull(vPayrollPreview.rate)))
      .orderBy(asc(teachers.fullName));
    if (missing.length) {
      throw new AppError(
        409,
        'PAYROLL_MISSING_RATE',
        `Chưa duyệt được: ${missing.map((t) => t.full_name).join(', ')} chưa có đơn giá trong kỳ. Thêm đơn giá ở trang Giáo viên rồi duyệt lại.`,
        undefined,
        { teachers: missing },
      );
    }
    await tx.execute(sql`select core.approve_payroll(${period!.id}, ${actorId})`);
    return getPeriod(month, tx);
  });
}

/** Unlocks an approved period; pay lines are recomputed from scratch on the next approval. */
export async function reopenPeriod(actorId: string, month: string, reason: string | undefined) {
  const trimmed = reason?.trim() ?? '';
  if (!trimmed) {
    throw new AppError(
      422,
      'PAYROLL_REOPEN_REASON_REQUIRED',
      'Nhập lý do mở lại kỳ lương',
      'reason',
    );
  }
  return withActor(actorId, async (tx) => {
    const [period] = await tx
      .select()
      .from(payrollPeriods)
      .where(eq(payrollPeriods.period, periodDate(month)))
      .for('update');
    if (period?.status !== 'approved') {
      throw new AppError(
        409,
        'PAYROLL_NOT_APPROVED',
        `Kỳ lương tháng ${formatMonthVN(month)} chưa được duyệt, không cần mở lại`,
      );
    }
    await tx.execute(sql`select core.reopen_payroll(${period.id}, ${actorId}, ${trimmed})`);
    return getPeriod(month, tx);
  });
}
