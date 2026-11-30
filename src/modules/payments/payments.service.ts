import { and, eq, sql } from 'drizzle-orm';
import type { z } from 'zod';

import { db } from '../../db';
import { classes, invoices, payments } from '../../db/schema';
import { type Tx, withActor } from '../../db/tx';
import { AppError, notFoundError } from '../../lib/app-error';
import { visibleClasses } from '../../lib/branch-scope';
import { todayVN } from '../../lib/dates';
import { formatVND } from '../../lib/money';
import type { AuthUser } from '../../middlewares/authenticate';
import type { recordPaymentBody } from '../invoices/invoices.schemas';
import {
  getVisibleInvoice,
  invoiceCancelled,
  listPayments,
  loadInvoiceDto,
} from '../invoices/invoices.service';

export const paymentNotFound = () => notFoundError('PAYMENT_NOT_FOUND', 'Không tìm thấy phiếu thu');

// Payment with the updated invoice, re-read after the triggers recomputed paid_amount / status
async function paymentResult(paymentId: string) {
  const [payment] = await listPayments(db, eq(payments.id, paymentId));
  if (!payment) throw paymentNotFound();
  return { ...payment, invoice: await loadInvoiceDto(payment.invoice_id) };
}

/** Payment of a class the user can see, locked for the rest of the transaction. */
export async function getVisiblePayment(
  user: AuthUser,
  id: string,
  tx: Tx | typeof db = db,
  lock = false,
) {
  const query = tx
    .select({ payment: payments })
    .from(payments)
    .innerJoin(invoices, eq(invoices.id, payments.invoiceId))
    .innerJoin(classes, eq(classes.id, invoices.classId))
    .where(and(eq(payments.id, id), visibleClasses(user)));
  const [row] = await (lock ? query.for('update', { of: payments }) : query);
  if (!row) throw paymentNotFound();
  return row.payment;
}

/**
 * Records a (partial) payment. The invoice row is locked so two counters cannot both collect the
 * last balance; paid_amount and status are then updated by the payments_after trigger.
 */
export async function recordPayment(
  user: AuthUser,
  invoiceId: string,
  body: z.infer<typeof recordPaymentBody>,
) {
  const today = todayVN();
  const paidOn = body.paid_on ?? today;
  if (paidOn > today) {
    throw new AppError(422, 'VALIDATION_ERROR', 'Ngày thu không được sau hôm nay', 'paid_on');
  }

  const paymentId = await withActor(user.id, async (tx) => {
    const { invoice } = await getVisibleInvoice(user, invoiceId, tx, true);
    if (invoice.cancelledAt) throw invoiceCancelled(invoice.code);
    const balance = invoice.totalAmount - invoice.paidAmount;
    if (body.amount > balance) {
      throw new AppError(
        409,
        'PAYMENT_EXCEEDS_BALANCE',
        balance === 0
          ? `Hóa đơn ${invoice.code} đã đóng đủ, không cần thu thêm.`
          : `Vượt số còn thiếu ${formatVND(balance)}. Nhập tối đa ${formatVND(balance)}.`,
        'amount',
        { balance },
      );
    }

    // receipt number PT-YYMM-NNNN, YYMM = month of the payment date
    const yymm = `${paidOn.slice(2, 4)}${paidOn.slice(5, 7)}`;
    const [row] = await tx
      .insert(payments)
      .values({
        invoiceId,
        amount: body.amount,
        method: body.method,
        paidOn,
        payerName: body.payer_name || null,
        note: body.note ?? null,
        collectedBy: user.id,
        receiptNo: sql`'PT-' || ${yymm} || '-' || lpad(core.next_code_no('receipt', ${yymm})::text, 4, '0')`,
      })
      .returning({ id: payments.id });
    return row!.id;
  });
  return paymentResult(paymentId);
}

/** Payments are never edited or deleted, only voided once with a reason (audit log by trigger). */
export async function voidPayment(user: AuthUser, id: string, reason: string) {
  await withActor(user.id, async (tx) => {
    const payment = await getVisiblePayment(user, id, tx, true);
    if (payment.voidedAt) {
      throw new AppError(
        409,
        'PAYMENT_IMMUTABLE',
        `Phiếu thu ${payment.receiptNo} đã hủy, không thay đổi được nữa`,
      );
    }
    await tx
      .update(payments)
      .set({ voidedAt: new Date(), voidedBy: user.id, voidReason: reason })
      .where(eq(payments.id, id));
  });
  return paymentResult(id);
}
