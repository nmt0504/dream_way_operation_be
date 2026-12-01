import { type SQL, sql } from 'drizzle-orm';

import { db } from '../../db';
import { branchScope } from '../../lib/branch-scope';
import type { AuthUser } from '../../middlewares/authenticate';

// Classes in the user's branch scope (alias c); null scope = every branch
function classFilter(scope: string[] | null): SQL {
  if (scope === null) return sql`true`;
  if (!scope.length) return sql`false`;
  return sql`c.branch_id in (${sql.join(
    scope.map((id) => sql`${id}::uuid`),
    sql`, `,
  )})`;
}

const MONTH = sql`date_trunc('month', core.today_vn())::date`;
const PREV_MONTH = sql`(date_trunc('month', core.today_vn()) - interval '1 month')::date`;

/**
 * DB-01: four overview tiles for the current month / week (Vietnam time). Staff never receive
 * revenue (conventions: hide fields by role).
 */
export async function overview(user: AuthUser, branchId?: string) {
  const inScope = classFilter(branchScope(user, branchId));
  const res = await db.execute<{
    revenue: string;
    revenue_prev: string;
    debt: string;
    debt_students: number;
    overdue_invoices: number;
    active_students: number;
    new_enrollments: number;
    week_checkins: number;
    week_rate: string | null;
  }>(sql`
    with c as (select c.id from core.classes c where ${inScope}),
    inv as (select i.* from core.invoices i join c on c.id = i.class_id),
    owing as (select * from inv where status in ('unpaid', 'partial', 'overdue')),
    wk as (
      select ar.status from core.attendance_records ar
        join core.sessions s on s.id = ar.session_id
        join c on c.id = s.class_id
       where s.status = 'scheduled' and s.attendance_taken_at is not null
         and (s.starts_at at time zone 'Asia/Ho_Chi_Minh')::date
             between date_trunc('week', core.today_vn())::date
                 and date_trunc('week', core.today_vn())::date + 6)
    select
      (select coalesce(sum(total_amount), 0) from inv
        where cancelled_at is null and date_trunc('month', period_start)::date = ${MONTH}) as revenue,
      (select coalesce(sum(total_amount), 0) from inv
        where cancelled_at is null and date_trunc('month', period_start)::date = ${PREV_MONTH}) as revenue_prev,
      (select coalesce(sum(total_amount - paid_amount), 0) from owing) as debt,
      (select count(distinct student_id)::int from owing) as debt_students,
      (select count(*)::int from owing where status = 'overdue') as overdue_invoices,
      (select count(distinct e.student_id)::int from core.enrollments e join c on c.id = e.class_id
        where e.status = 'active') as active_students,
      (select count(*)::int from core.enrollments e join c on c.id = e.class_id
        where date_trunc('month', e.start_date)::date = ${MONTH}) as new_enrollments,
      (select count(*)::int from wk) as week_checkins,
      (select round(100.0 * count(*) filter (where status in ('present', 'late')) / nullif(count(*), 0), 1)
         from wk) as week_rate`);
  const r = res.rows[0]!;
  const revenue = Number(r.revenue);
  const prev = Number(r.revenue_prev);

  return {
    ...(user.role === 'admin' && {
      // invoices whose fee period starts this month (same definition as the monthly report)
      revenue: {
        amount: revenue,
        previous_month: prev,
        change_pct: prev ? Math.round(((revenue - prev) / prev) * 1000) / 10 : null,
      },
    }),
    debt: {
      amount: Number(r.debt),
      students: r.debt_students,
      overdue_invoices: r.overdue_invoices,
    },
    students: { active: r.active_students, new_enrollments_this_month: r.new_enrollments },
    attendance_this_week: {
      rate: r.week_rate === null ? null : Number(r.week_rate),
      checkins: r.week_checkins,
    },
  };
}

export type TodoItem =
  | { type: 'overdue_invoices'; count: number; amount: number }
  | {
      type: 'unattended_sessions';
      count: number;
      sessions: { id: string; starts_at: Date; class: { id: string; name: string } }[];
    }
  | { type: 'payroll_pending'; count: 1; month: string; amount: number; teachers: number }
  | {
      type: 'missing_rates';
      count: number;
      teachers: { id: string; full_name: string }[];
    };

const UNATTENDED_LIST_LIMIT = 10;

/**
 * DB-02: open work for the user. Unattended sessions are looked up from the 1st of last month
 * (the payroll periods that can still be approved). Teachers only get their own sessions (GV**);
 * invoices are for admin / staff; payroll items are admin only.
 */
export async function todo(user: AuthUser, branchId?: string): Promise<TodoItem[]> {
  const scope = branchScope(user, branchId);
  const inScope = classFilter(scope);
  const items: TodoItem[] = [];

  if (user.role !== 'teacher') {
    const res = await db.execute<{ n: number; amount: string }>(sql`
      select count(*)::int as n, coalesce(sum(i.total_amount - i.paid_amount), 0) as amount
        from core.invoices i join core.classes c on c.id = i.class_id
       where i.status = 'overdue' and ${inScope}`);
    const r = res.rows[0]!;
    if (r.n) items.push({ type: 'overdue_invoices', count: r.n, amount: Number(r.amount) });
  }

  const sessionScope =
    user.role === 'teacher'
      ? sql`(exists (select 1 from core.class_teachers ct join core.teachers t on t.id = ct.teacher_id
               where ct.class_id = s.class_id and t.user_id = ${user.id})
             or exists (select 1 from core.teachers t where t.id = s.teacher_id and t.user_id = ${user.id}))`
      : inScope;
  const unattended = await db.execute<{
    id: string;
    starts_at: Date;
    class_id: string;
    class_name: string;
    total: number;
  }>(sql`
    select s.id, s.starts_at, c.id as class_id, c.name as class_name, count(*) over ()::int as total
      from core.v_sessions s join core.classes c on c.id = s.class_id
     where s.needs_attendance and s.local_date >= ${PREV_MONTH} and ${sessionScope}
     order by s.starts_at desc
     limit ${UNATTENDED_LIST_LIMIT}`);
  if (unattended.rows.length) {
    items.push({
      type: 'unattended_sessions',
      count: unattended.rows[0]!.total,
      sessions: unattended.rows.map((s) => ({
        id: s.id,
        starts_at: new Date(s.starts_at),
        class: { id: s.class_id, name: s.class_name },
      })),
    });
  }

  if (user.role === 'admin') {
    const pending = await db.execute<{ month: string; amount: string; teachers: number }>(sql`
      select to_char(v.period, 'YYYY-MM') as month, coalesce(sum(v.amount), 0) as amount,
             count(*)::int as teachers
        from core.v_payroll_preview v
       where v.period = ${PREV_MONTH}
         and not exists (select 1 from core.payroll_periods pp
                          where pp.period = v.period and pp.status = 'approved')
       group by v.period`);
    const p = pending.rows[0];
    if (p) {
      items.push({
        type: 'payroll_pending',
        count: 1,
        month: p.month,
        amount: Number(p.amount),
        teachers: p.teachers,
      });
    }

    const missing = await db.execute<{ id: string; full_name: string }>(sql`
      select distinct t.id, t.full_name
        from core.v_payroll_preview v join core.teachers t on t.id = v.teacher_id
       where v.rate is null and v.period >= ${PREV_MONTH}
         and not exists (select 1 from core.payroll_periods pp
                          where pp.period = v.period and pp.status = 'approved')
       order by t.full_name`);
    if (missing.rows.length) {
      items.push({ type: 'missing_rates', count: missing.rows.length, teachers: missing.rows });
    }
  }
  return items;
}
