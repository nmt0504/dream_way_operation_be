import { Router } from 'express';

import { authenticate } from '../../middlewares/authenticate';
import { authorize } from '../../middlewares/authorize';
import { idempotency } from '../../middlewares/idempotency';
import * as attendanceController from '../attendance/attendance.controller';
import * as sessionsController from './sessions.controller';

export const sessionsRouter = Router();

sessionsRouter.use(authenticate());

const read = authorize('sessions.read');
const manage = authorize('sessions.manage');
const take = authorize('attendance.take');

// static paths before /:id
sessionsRouter.get('/', read, sessionsController.list);
sessionsRouter.get('/today', read, sessionsController.today);
sessionsRouter.post('/check-conflicts', manage, sessionsController.checkConflicts);
sessionsRouter.post('/bulk-cancel', manage, sessionsController.bulkCancel);
sessionsRouter.post('/', manage, idempotency, sessionsController.create);
sessionsRouter.patch('/:id', manage, sessionsController.update);
sessionsRouter.post('/:id/cancel', manage, sessionsController.cancel);
sessionsRouter.get('/:id/attendance', take, attendanceController.get);
sessionsRouter.put('/:id/attendance', take, idempotency, attendanceController.save);
