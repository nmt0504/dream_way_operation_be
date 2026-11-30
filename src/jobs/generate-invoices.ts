import { logger } from '../config/logger';
import { db } from '../db';
import { generateInvoices } from '../modules/invoices/invoices.generator';
import { scheduleDaily } from './daily';

export async function runGenerateInvoices() {
  const started = Date.now();
  const created = await generateInvoices(db);
  logger.info({ job: 'generate-invoices', created, ms: Date.now() - started }, 'job finished');
  return created;
}

export const startInvoiceJob = () => scheduleDaily('generate-invoices', 2, 0, runGenerateInvoices);
