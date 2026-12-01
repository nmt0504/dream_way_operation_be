import { app } from './app';
import { env } from './config/env';
import { logger } from './config/logger';
import { startInvoiceJob } from './jobs/generate-invoices';
import { startSessionJob } from './jobs/generate-sessions';
import { startMarkOverdueJob } from './jobs/mark-overdue';
import { startNotifyTodoJob } from './jobs/notify-todo';

app.listen(env.port, () => {
  logger.info(`Server listening on http://localhost:${env.port}`);
  startSessionJob();
  startMarkOverdueJob();
  startInvoiceJob();
  startNotifyTodoJob();
});
