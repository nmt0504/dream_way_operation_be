import { sql } from 'drizzle-orm';

import { db } from '../../db';
import { todayVN } from '../../lib/dates';
import { billingPeriod } from './invoices.generator';

type NextPeriod = { period_start: string; due_date: string; invoiced: boolean };

const addMonths = (date: string, n: number) => {
  const d = new Date(`${date.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
};

/**
 * Fee card of a student profile: status / outstanding (v_student_fee_status), total collected, and
 * the next fee period. The next period is the earliest of an invoice not yet due and, for monthly
 * classes, the first month that has no invoice yet (`invoiced: false`, created on its 1st).
 */
export async function studentFee(studentId: string, today = todayVN()) {
  const [summary] = (
    await db.execute<{
      status: 'overdue' | 'owing' | 'paid';
      outstanding: string;
      paid: string;
    }>(sql`
      select v.fee_status as status, v.outstanding,
             (select coalesce(sum(i.paid_amount), 0) from core.invoices i
               where i.student_id = v.student_id and i.cancelled_at is null) as paid
        from core.v_student_fee_status v where v.student_id = ${studentId}`)
  ).rows;

  const candidates: NextPeriod[] = [];
  const [upcoming] = (
    await db.execute<{ period_start: string; due_date: string }>(sql`
      select period_start::text, due_date::text from core.invoices
       where student_id = ${studentId} and cancelled_at is null
         and paid_amount < total_amount and due_date >= ${today}::date
       order by due_date, period_start limit 1`)
  ).rows;
  if (upcoming) candidates.push({ ...upcoming, invoiced: true });

  const monthly = await db.execute<{
    id: string;
    start_date: string;
    end_date: string | null;
    fee_amount: string;
    due_day: number;
    billed: string[];
  }>(sql`
    select e.id, e.start_date::text, e.end_date::text, c.fee_amount, c.due_day,
           coalesce((select array_agg(i.period_start::text) from core.invoices i
                      where i.enrollment_id = e.id), '{}') as billed
      from core.enrollments e join core.classes c on c.id = e.class_id
     where e.student_id = ${studentId} and e.status = 'active' and c.status = 'open'
       and c.fee_cycle = 'month' and c.fee_amount > 0`);
  for (const e of monthly.rows) {
    // the same months generate-invoices would bill: from this month (or the start month) on
    let month = e.start_date > today ? e.start_date : today;
    while (e.billed.includes(`${month.slice(0, 7)}-01`)) month = addMonths(month, 1);
    const periodStart = `${month.slice(0, 7)}-01`;
    if (e.end_date && e.end_date < periodStart) continue;
    const cls = {
      feeCycle: 'month' as const,
      feeAmount: Number(e.fee_amount),
      dueDay: e.due_day,
      startsOn: null,
      endsOn: null,
    };
    const { dueDate } = billingPeriod(cls, e.start_date, periodStart);
    candidates.push({ period_start: periodStart, due_date: dueDate, invoiced: false });
  }
  candidates.sort((a, b) => a.due_date.localeCompare(b.due_date));

  return {
    status: summary?.status ?? ('paid' as const),
    outstanding: Number(summary?.outstanding ?? 0),
    paid_total: Number(summary?.paid ?? 0),
    next_period: candidates[0] ?? null,
  };
}
