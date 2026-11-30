import { logger } from '../config/logger';
import { db } from '../db';
import { generateSessions } from '../modules/sessions/sessions.generator';

export async function runGenerateSessions() {
  const started = Date.now();
  const created = await generateSessions(db);
  logger.info({ job: 'generate-sessions', created, ms: Date.now() - started }, 'job finished');
  return created;
}

// 01:00 Asia/Ho_Chi_Minh = 18:00 UTC (Vietnam has no DST)
function msUntilNextRun(now = new Date()) {
  const next = new Date(now);
  next.setUTCHours(18, 0, 0, 0);
  if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
  return next.getTime() - now.getTime();
}

/**
 * Runs generate-sessions at startup and every day at 01:00. The job is idempotent, so extra runs
 * (several instances, a sleeping free-tier instance waking up) are harmless.
 */
export function startSessionJob() {
  const run = () =>
    runGenerateSessions().catch((err: unknown) =>
      logger.error({ err, job: 'generate-sessions' }, 'job failed'),
    );
  const scheduleNext = () => {
    setTimeout(() => {
      void run().finally(scheduleNext);
    }, msUntilNextRun()).unref();
  };
  void run();
  scheduleNext();
}
