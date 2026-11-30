// Manual run: pnpm job:mark-overdue (prod: node dist/jobs/mark-overdue.cli.js)
import { pool } from '../db';
import { runMarkOverdue } from './mark-overdue';

runMarkOverdue()
  .catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
