// Manual run: pnpm job:generate-sessions (prod: node dist/jobs/generate-sessions.cli.js)
import { pool } from '../db';
import { runGenerateSessions } from './generate-sessions';

runGenerateSessions()
  .catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
