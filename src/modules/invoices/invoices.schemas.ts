import { z } from 'zod';

import { dateSchema } from '../../lib/dates';
import { paginationQuery } from '../../lib/pagination';

export const INVOICE_STATUSES = ['unpaid', 'partial', 'overdue', 'paid', 'cancelled'] as const;

const hasAnyField = (b: object) => Object.values(b).some((v) => v !== undefined);
const note = z.string().trim().max(500).nullable();
const reason = z.string().trim().min(1, 'Cần nhập lý do').max(500);

// ?status=overdue,partial
const statusList = z
  .string()
  .transform((v) => v.split(',').map((s) => s.trim()))
  .pipe(z.array(z.enum(INVOICE_STATUSES)).min(1));

export const invoiceFiltersQuery = z.object({
  branch_id: z.uuid().optional(),
  class_id: z.uuid().optional(),
});

export const listInvoicesQuery = paginationQuery.extend({
  ...invoiceFiltersQuery.shape,
  status: statusList.optional(),
});

export const createInvoiceBody = z.object({
  student_id: z.uuid(),
  class_id: z.uuid(),
  // optional: the student's enrollment in the class it is billed for
  enrollment_id: z.uuid().nullable().optional(),
  period_start: dateSchema,
  period_end: dateSchema,
  due_date: dateSchema,
  total_amount: z.number().int().positive(),
  note: note.optional(),
});

export const updateInvoiceBody = z
  .object({ due_date: dateSchema.optional(), note: note.optional() })
  .refine(hasAnyField, 'Cần ít nhất một trường để cập nhật');

export const reasonBody = z.object({ reason });

export const recordPaymentBody = z.object({
  amount: z.number().int().positive(),
  method: z.enum(['cash', 'transfer']),
  // defaults to today; cannot be in the future
  paid_on: dateSchema.optional(),
  note: note.optional(),
});

export const receiptQuery = z.object({ format: z.enum(['pdf', 'png']).default('pdf') });
