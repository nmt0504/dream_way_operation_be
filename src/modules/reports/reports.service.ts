import { sql } from 'drizzle-orm';

import { db } from '../../db';

const num = (v: string | number | null) => (v === null ? null : Number(v));

/** RPT-02: six figures for the whole center (branchId undefined) or one branch. */
export async function monthlyReport(month: string, branchId?: string) {
  const res = await db.execute<{
    revenue_recognized: string;
    collected: string;
    carried_debt: string;
    payroll_total: string;
    avg_class_size: string | null;
    attendance_rate: string | null;
  }>(sql`select * from core.monthly_report(${`${month}-01`}::date, ${branchId ?? null}::uuid)`);
  const r = res.rows[0]!;
  return {
    month,
    branch_id: branchId ?? null,
    // invoices whose fee period starts in the month
    revenue_recognized: Number(r.revenue_recognized),
    // payments dated in the month, including old debt paid this month
    collected: Number(r.collected),
    // unpaid at 23:59 on the last day of the month
    carried_debt: Number(r.carried_debt),
    // approved payroll periods only; 0 while the month is pending
    payroll_total: Number(r.payroll_total),
    avg_class_size: num(r.avg_class_size),
    attendance_rate: num(r.attendance_rate),
  };
}

/** RPT-03: enrolment and attendance per class, with teachers and recognized revenue. */
export async function monthlyClassReport(month: string, branchId?: string) {
  const res = await db.execute<{
    class_id: string;
    class_name: string;
    branch_id: string;
    enrolled: string;
    sessions_held: string;
    attendance_rate: string | null;
    revenue_recognized: string;
    teachers: { id: string; full_name: string; honorific: string }[];
  }>(sql`
    select r.*,
           (select coalesce(sum(i.total_amount), 0) from core.invoices i
             where i.class_id = r.class_id and i.cancelled_at is null
               and date_trunc('month', i.period_start)::date = ${`${month}-01`}::date) as revenue_recognized,
           coalesce((select json_agg(json_build_object('id', t.id, 'full_name', t.full_name,
                                                       'honorific', t.honorific) order by t.full_name)
                       from core.class_teachers ct join core.teachers t on t.id = ct.teacher_id
                      where ct.class_id = r.class_id), '[]') as teachers
      from core.monthly_class_report(${`${month}-01`}::date, ${branchId ?? null}::uuid) r`);
  return res.rows.map((r) => ({
    class: { id: r.class_id, name: r.class_name, branch_id: r.branch_id },
    teachers: r.teachers,
    // enrolments still running on the last day of the month
    enrolled: Number(r.enrolled),
    sessions_held: Number(r.sessions_held),
    attendance_rate: num(r.attendance_rate),
    revenue_recognized: Number(r.revenue_recognized),
  }));
}
