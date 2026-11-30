import { logger } from '../config/logger';

// Next hh:mm Asia/Ho_Chi_Minh (UTC+7, no DST)
function msUntilNextRun(hourVN: number, minute: number, now = new Date()) {
  const next = new Date(now);
  next.setUTCHours((hourVN + 24 - 7) % 24, minute, 0, 0);
  if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
  return next.getTime() - now.getTime();
}

/**
 * Runs an idempotent job at startup and every day at hh:mm Vietnam time. Extra runs (several
 * instances, a sleeping free-tier instance waking up) must be harmless.
 */
export function scheduleDaily(
  name: string,
  hourVN: number,
  minute: number,
  job: () => Promise<unknown>,
) {
  const run = () => job().catch((err: unknown) => logger.error({ err, job: name }, 'job failed'));
  const scheduleNext = () => {
    setTimeout(
      () => {
        void run().finally(scheduleNext);
      },
      msUntilNextRun(hourVN, minute),
    ).unref();
  };
  void run();
  scheduleNext();
}
