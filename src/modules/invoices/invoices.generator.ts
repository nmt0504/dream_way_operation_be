import { sql } from 'drizzle-orm';

import type { db } from '../../db';
import { type Invoice, invoices } from '../../db/schema';
import type { Tx } from '../../db/tx';
import { todayVN } from '../../lib/dates';

type Db = Tx | typeof db;

export type FeeClass = {
  feeCycle: 'month' | 'course';
  feeAmount: number;
  dueDay: number;
  startsOn: string | null;
  endsOn: string | null;
};

export type BillingPeriod = { periodStart: string; periodEnd: string; dueDate: string };

const monthStart = (date: string) => `${date.slice(0, 7)}-01`;
const monthEnd = (date: string) => {
  const [y, m] = date.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};
const dayInMonth = (date: string, day: number) =>
  `${date.slice(0, 7)}-${String(day).padStart(2, '0')}`;
const maxDate = (a: string, b: string) => (a > b ? a : b);

/**
 * Fee period an enrollment is billed for (business decision, phase 3):
 * - month: calendar month containing `date`; due on the class due_day of that month.
 * - course: one invoice from the later of class start / enrollment start to the class end.
 * The due date is never before the enrollment start (no fee proration).
 */
export function billingPeriod(cls: FeeClass, enrollmentStart: string, date: string): BillingPeriod {
  if (cls.feeCycle === 'course') {
    const periodStart = maxDate(cls.startsOn ?? enrollmentStart, enrollmentStart);
    return {
      periodStart,
      periodEnd: maxDate(cls.endsOn ?? periodStart, periodStart),
      dueDate: maxDate(dayInMonth(periodStart, cls.dueDay), enrollmentStart),
    };
  }
  return {
    periodStart: monthStart(date),
    periodEnd: monthEnd(date),
    dueDate: maxDate(dayInMonth(date, cls.dueDay), enrollmentStart),
  };
}

export type NewInvoiceInput = BillingPeriod & {
  studentId: string;
  classId: string;
  enrollmentId: string | null;
  totalAmount: number;
  source: Invoice['source'];
  note?: string | null;
  createdBy?: string | null;
};

// Code HD-YYMM-NNNN, YYMM = month of the period start; it rolls back with the transaction
const invoiceValues = (v: NewInvoiceInput) => {
  const yymm = `${v.periodStart.slice(2, 4)}${v.periodStart.slice(5, 7)}`;
  return {
    code: sql<string>`'HD-' || ${yymm} || '-' || lpad(core.next_code_no('invoice', ${yymm})::text, 4, '0')`,
    studentId: v.studentId,
    classId: v.classId,
    enrollmentId: v.enrollmentId,
    periodStart: v.periodStart,
    periodEnd: v.periodEnd,
    dueDate: v.dueDate,
    totalAmount: v.totalAmount,
    source: v.source,
    note: v.note ?? null,
    createdBy: v.createdBy ?? null,
  };
};

export async function insertInvoice(tx: Db, v: NewInvoiceInput) {
  const [row] = await tx.insert(invoices).values(invoiceValues(v)).returning();
  if (!row) throw new Error('insert returned no row');
  return row;
}

type EnrollmentRef = { id: string; studentId: string; classId: string; startDate: string };

/** First invoice of a new enrollment (POST /enrollments with settings.auto_invoice_on_enroll). */
export async function createFirstInvoice(
  tx: Tx,
  enrollment: EnrollmentRef,
  cls: FeeClass,
  actorId: string,
) {
  if (cls.feeAmount <= 0) return null;
  return insertInvoice(tx, {
    ...billingPeriod(cls, enrollment.startDate, enrollment.startDate),
    studentId: enrollment.studentId,
    classId: enrollment.classId,
    enrollmentId: enrollment.id,
    totalAmount: cls.feeAmount,
    source: 'auto',
    createdBy: actorId,
  });
}

/**
 * Creates the invoice of the current period for every active enrollment (open class, fee > 0) that
 * has none yet. Paused / ended enrollments get no new invoices. An invoice cancelled by staff also
 * counts as "has one", so cancelling is not undone by the next run. Safe to re-run.
 */
export async function generateInvoices(tx: Db, today = todayVN()) {
  const mStart = monthStart(today);
  const mEnd = monthEnd(today);
  const due = await tx.execute<{
    enrollment_id: string;
    student_id: string;
    class_id: string;
    start_date: string;
    fee_cycle: 'month' | 'course';
    fee_amount: string;
    due_day: number;
    starts_on: string | null;
    ends_on: string | null;
  }>(sql`
    select e.id as enrollment_id, e.student_id, e.class_id, e.start_date::text as start_date,
           c.fee_cycle, c.fee_amount, c.due_day,
           c.starts_on::text as starts_on, c.ends_on::text as ends_on
      from core.enrollments e
      join core.classes c on c.id = e.class_id
     where e.status = 'active' and c.status = 'open' and c.fee_amount > 0
       and e.start_date <= ${mEnd}::date
       and (e.end_date is null or e.end_date >= ${mStart}::date)
       and not exists (
         select 1 from core.invoices i
          where i.enrollment_id = e.id
            and (c.fee_cycle = 'course' or i.period_start = ${mStart}::date))`);

  let created = 0;
  for (const r of due.rows) {
    const cls: FeeClass = {
      feeCycle: r.fee_cycle,
      feeAmount: Number(r.fee_amount),
      dueDay: r.due_day,
      startsOn: r.starts_on,
      endsOn: r.ends_on,
    };
    // a concurrent run may have created it already (invoices_one_per_period)
    const inserted = await tx
      .insert(invoices)
      .values(
        invoiceValues({
          ...billingPeriod(cls, r.start_date, maxDate(today, r.start_date)),
          studentId: r.student_id,
          classId: r.class_id,
          enrollmentId: r.enrollment_id,
          totalAmount: cls.feeAmount,
          source: 'auto',
        }),
      )
      .onConflictDoNothing()
      .returning({ id: invoices.id });
    created += inserted.length;
  }
  return created;
}
