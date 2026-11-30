// Manual run: pnpm job:generate-invoices (prod: node dist/jobs/generate-invoices.cli.js)
import { pool } from '../db';
import { runGenerateInvoices } from './generate-invoices';

runGenerateInvoices()
  .catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
