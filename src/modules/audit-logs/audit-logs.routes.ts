import { Router } from 'express';

import { authenticate } from '../../middlewares/authenticate';
import { authorize } from '../../middlewares/authorize';
import * as auditLogsController from './audit-logs.controller';

export const auditLogsRouter = Router();

auditLogsRouter.use(authenticate(), authorize('audit_logs.read'));

auditLogsRouter.get('/', auditLogsController.list);
