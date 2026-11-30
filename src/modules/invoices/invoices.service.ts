import { type SQL, and, asc, count, desc, eq, inArray, sql, sum } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { z } from 'zod';

import { db } from '../../db';
import {
  type Invoice,
  classes,
  enrollments,
  guardians,
  invoices,
  payments,
  studentGuardians,
  students,
  users,
} from '../../db/schema';
import { type Tx, withActor } from '../../db/tx';
import { AppError, notFoundError } from '../../lib/app-error';
import { branchScope, visibleClasses } from '../../lib/branch-scope';
import { formatVND } from '../../lib/money';
import { type Pagination, offsetOf, paged } from '../../lib/pagination';
import { likeEscape, normalizeSearch } from '../../lib/search-text';
import type { AuthUser } from '../../middlewares/authenticate';
import { getVisibleClass } from '../classes/classes.service';
import { assertStudentVisible } from '../students/students.service';
import { generateInvoices, insertInvoice } from './invoices.generator';
import {
  INVOICE_STATUSES,
  type createInvoiceBody,
  type invoiceFiltersQuery,
  type listInvoicesQuery,
  type updateInvoiceBody,
} from './invoices.schemas';
import { studentFee } from './student-fee';

type Db = Tx | typeof db;

export const invoiceNotFound = () => notFoundError('INVOICE_NOT_FOUND', 'Không tìm thấy hóa đơn');

export const invoiceCancelled = (code: string) =>
  new AppError(409, 'INVOICE_CANCELLED', `Hóa đơn ${code} đã hủy`);

// ---------------------------------------------------------------------------------------------
// Queries and DTOs

const listColumns = {
  invoice: invoices,
  student: { id: students.id, code: students.code, full_name: students.fullName },
  class: { id: classes.id, name: classes.name, branch_id: classes.branchId },
};

const selectInvoices = (tx: Db) =>
  tx
    .select(listColumns)
    .from(invoices)
    .innerJoin(students, eq(students.id, invoices.studentId))
    .innerJoin(classes, eq(classes.id, invoices.classId));

type InvoiceListRow = {
  invoice: Invoice;
  student: { id: string; code: string; full_name: string };
  class: { id: string; name: string; branch_id: string };
};

export const invoiceDto = (r: InvoiceListRow) => ({
  id: r.invoice.id,
  code: r.invoice.code,
  student: r.student,
  class: r.class,
  enrollment_id: r.invoice.enrollmentId,
  period_start: r.invoice.periodStart,
  period_end: r.invoice.periodEnd,
  due_date: r.invoice.dueDate,
  total_amount: r.invoice.totalAmount,
  paid_amount: r.invoice.paidAmount,
  balance: r.invoice.cancelledAt ? 0 : r.invoice.totalAmount - r.invoice.paidAmount,
  status: r.invoice.status,
  source: r.invoice.source,
  note: r.invoice.note,
  created_at: r.invoice.createdAt,
  cancelled_at: r.invoice.cancelledAt,
  cancel_reason: r.invoice.cancelReason,
});

// FEE-03 "needs action" order: overdue, partially paid, unpaid, then settled; earliest due first
const actionOrder = sql`case ${invoices.status} when 'overdue' then 0 when 'partial' then 1
  when 'unpaid' then 2 when 'paid' then 3 else 4 end`;

/** Invoice of a class the user can see; `lock` takes a row lock for the rest of the transaction. */
export async function getVisibleInvoice(user: AuthUser, id: string, tx: Db = db, lock = false) {
  const query = selectInvoices(tx).where(and(eq(invoices.id, id), visibleClasses(user)));
  const [row] = await (lock ? query.for('update', { of: invoices }) : query);
  if (!row) throw invoiceNotFound();
  return row;
}

export async function loadInvoiceDto(id: string, tx: Db = db) {
  const [row] = await selectInvoices(tx).where(eq(invoices.id, id));
  if (!row) throw invoiceNotFound();
  return invoiceDto(row);
}

const collector = alias(users, 'collector');
const voider = alias(users, 'voider');

export type PaymentRow = typeof payments.$inferSelect;

export const paymentDto = (
  p: PaymentRow,
  collectedBy: { id: string; full_name: string } | null,
  voidedBy: { id: string; full_name: string } | null,
) => ({
  id: p.id,
  invoice_id: p.invoiceId,
  receipt_no: p.receiptNo,
  amount: p.amount,
  payer_name: p.payerName,
  method: p.method,
  paid_on: p.paidOn,
  note: p.note,
  collected_by: collectedBy,
  created_at: p.createdAt,
  voided_at: p.voidedAt,
  voided_by: voidedBy,
  void_reason: p.voidReason,
});

export async function listPayments(tx: Db, where: SQL) {
  const rows = await tx
    .select({
      payment: payments,
      collector: { id: collector.id, full_name: collector.fullName },
      voider: { id: voider.id, full_name: voider.fullName },
    })
    .from(payments)
    .leftJoin(collector, eq(collector.id, payments.collectedBy))
    .leftJoin(voider, eq(voider.id, payments.voidedBy))
    .where(where)
    .orderBy(asc(payments.createdAt));
  return rows.map((r) => paymentDto(r.payment, r.collector, r.voider));
}

// ---------------------------------------------------------------------------------------------
// Endpoints

function filterWhere(user: AuthUser, f: z.infer<typeof invoiceFiltersQuery>) {
  if (f.branch_id) branchScope(user, f.branch_id);
  return and(
    visibleClasses(user),
    f.branch_id ? eq(classes.branchId, f.branch_id) : undefined,
    f.class_id ? eq(invoices.classId, f.class_id) : undefined,
    f.period
      ? sql`${invoices.periodStart} >= ${`${f.period}-01`}::date
          and ${invoices.periodStart} < ${`${f.period}-01`}::date + interval '1 month'`
      : undefined,
  );
}

export async function listInvoices(
  user: AuthUser,
  query: Omit<z.infer<typeof listInvoicesQuery>, 'page' | 'page_size'>,
  p: Pagination,
) {
  const words = query.q ? normalizeSearch(query.q).split(' ').filter(Boolean) : [];
  const where = and(
    filterWhere(user, query),
    query.status ? inArray(invoices.status, query.status) : undefined,
    ...words.map((w) => {
      const pattern = `%${likeEscape(w)}%`;
      return sql`(${students.searchText} like ${pattern} or lower(${invoices.code}) like ${pattern})`;
    }),
  );
  const [rows, [total]] = await Promise.all([
    selectInvoices(db)
      .where(where)
      .orderBy(actionOrder, asc(invoices.dueDate), asc(invoices.code))
      .limit(p.page_size)
      .offset(offsetOf(p)),
    db
      .select({ value: count() })
      .from(invoices)
      .innerJoin(students, eq(students.id, invoices.studentId))
      .innerJoin(classes, eq(classes.id, invoices.classId))
      .where(where),
  ]);
  return paged(rows.map(invoiceDto), total?.value ?? 0, p);
}

/**
 * Count and amounts per status (every status present, zeros when empty), plus totals over the
 * invoices that are not cancelled and the number of students who still owe.
 */
export async function summarizeInvoices(
  user: AuthUser,
  query: z.infer<typeof invoiceFiltersQuery>,
) {
  const where = filterWhere(user, query);
  const [owing] = await db
    .select({ value: sql<number>`count(distinct ${invoices.studentId})::int` })
    .from(invoices)
    .innerJoin(classes, eq(classes.id, invoices.classId))
    .where(and(where, inArray(invoices.status, ['unpaid', 'partial', 'overdue'])));
  const rows = await db
    .select({
      status: invoices.status,
      count: count(),
      total_amount: sum(invoices.totalAmount).mapWith(Number),
      paid_amount: sum(invoices.paidAmount).mapWith(Number),
    })
    .from(invoices)
    .innerJoin(classes, eq(classes.id, invoices.classId))
    .where(where)
    .groupBy(invoices.status);

  const data = INVOICE_STATUSES.map((status) => {
    const r = rows.find((x) => x.status === status);
    const total = r?.total_amount ?? 0;
    const paid = r?.paid_amount ?? 0;
    return {
      status,
      count: r?.count ?? 0,
      total_amount: total,
      paid_amount: paid,
      balance: status === 'cancelled' ? 0 : total - paid,
    };
  });
  const live = data.filter((d) => d.status !== 'cancelled');
  const owingRows = live.filter((d) => d.status !== 'paid');
  const add = (xs: typeof data, k: 'count' | 'total_amount' | 'paid_amount' | 'balance') =>
    xs.reduce((acc, x) => acc + x[k], 0);
  return {
    data,
    totals: {
      count: add(live, 'count'),
      total_amount: add(live, 'total_amount'),
      paid_amount: add(live, 'paid_amount'),
      balance: add(live, 'balance'),
      owing_count: add(owingRows, 'count'),
      owing_students: owing?.value ?? 0,
    },
  };
}

// Primary guardian (else the first linked one), shown on the invoice detail panel
async function guardianOf(studentId: string) {
  const [g] = await db
    .select({
      id: guardians.id,
      full_name: guardians.fullName,
      phone: guardians.phone,
      relation: studentGuardians.relation,
    })
    .from(studentGuardians)
    .innerJoin(guardians, eq(guardians.id, studentGuardians.guardianId))
    .where(eq(studentGuardians.studentId, studentId))
    .orderBy(desc(studentGuardians.isPrimary), asc(guardians.fullName))
    .limit(1);
  return g ?? null;
}

export async function getInvoice(user: AuthUser, id: string) {
  const row = await getVisibleInvoice(user, id);
  return {
    ...invoiceDto(row),
    guardian: await guardianOf(row.invoice.studentId),
    payments: await listPayments(db, eq(payments.invoiceId, id)),
  };
}

export async function createInvoice(user: AuthUser, body: z.infer<typeof createInvoiceBody>) {
  await assertStudentVisible(user, body.student_id);
  await getVisibleClass(user, body.class_id);

  const studentEnrollments = await db
    .select({ id: enrollments.id })
    .from(enrollments)
    .where(and(eq(enrollments.studentId, body.student_id), eq(enrollments.classId, body.class_id)));
  if (body.enrollment_id && !studentEnrollments.some((e) => e.id === body.enrollment_id)) {
    throw new AppError(
      422,
      'ENROLLMENT_NOT_FOUND',
      'Ghi danh không thuộc học viên và lớp này',
      'enrollment_id',
    );
  }
  if (!studentEnrollments.length) {
    throw new AppError(
      422,
      'STUDENT_NOT_IN_CLASS',
      'Học viên chưa từng ghi danh vào lớp này',
      'class_id',
    );
  }

  const created = await withActor(user.id, (tx) =>
    insertInvoice(tx, {
      studentId: body.student_id,
      classId: body.class_id,
      enrollmentId: body.enrollment_id ?? null,
      periodStart: body.period_start,
      periodEnd: body.period_end,
      dueDate: body.due_date,
      totalAmount: body.total_amount,
      source: 'manual',
      note: body.note,
      createdBy: user.id,
    }),
  );
  return getInvoice(user, created.id);
}

export async function updateInvoice(
  user: AuthUser,
  id: string,
  body: z.infer<typeof updateInvoiceBody>,
) {
  await withActor(user.id, async (tx) => {
    const { invoice } = await getVisibleInvoice(user, id, tx, true);
    if (invoice.cancelledAt) throw invoiceCancelled(invoice.code);
    // the status trigger re-evaluates overdue from the new due date
    await tx
      .update(invoices)
      .set({ dueDate: body.due_date, note: body.note })
      .where(eq(invoices.id, id));
  });
  return getInvoice(user, id);
}

export async function cancelInvoice(user: AuthUser, id: string, reason: string) {
  await withActor(user.id, async (tx) => {
    const { invoice } = await getVisibleInvoice(user, id, tx, true);
    if (invoice.cancelledAt) throw invoiceCancelled(invoice.code);
    if (invoice.paidAmount > 0) {
      throw new AppError(
        409,
        'INVOICE_HAS_PAYMENTS',
        `Hóa đơn đã thu ${formatVND(invoice.paidAmount)}. Hủy các phiếu thu trước khi hủy hóa đơn.`,
      );
    }
    await tx
      .update(invoices)
      .set({ cancelledAt: new Date(), cancelledBy: user.id, cancelReason: reason })
      .where(eq(invoices.id, id));
  });
  return getInvoice(user, id);
}

export async function listStudentInvoices(user: AuthUser, studentId: string) {
  await assertStudentVisible(user, studentId);
  const [rows, fee] = await Promise.all([
    selectInvoices(db)
      .where(eq(invoices.studentId, studentId))
      .orderBy(desc(invoices.periodStart), desc(invoices.code)),
    studentFee(studentId),
  ]);
  return { data: rows.map(invoiceDto), fee };
}

export async function runGeneration() {
  return { created: await generateInvoices(db) };
}
