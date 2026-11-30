import { Router } from 'express';

import { authenticate } from '../../middlewares/authenticate';
import { authorize } from '../../middlewares/authorize';
import { idempotency } from '../../middlewares/idempotency';
import * as attendanceController from '../attendance/attendance.controller';
import * as schedulesController from '../schedules/schedules.controller';
import * as classesController from './classes.controller';

export const classesRouter = Router();

classesRouter.use(authenticate());

const read = authorize('classes.read');
const manage = authorize('classes.manage');

classesRouter.get('/', read, classesController.list);
classesRouter.post('/', manage, idempotency, classesController.create);
classesRouter.get('/:id', read, classesController.get);
classesRouter.patch('/:id', manage, classesController.update);
classesRouter.put('/:id/teachers', manage, classesController.setTeachers);
classesRouter.get('/:id/enrollments', read, classesController.listEnrollments);
classesRouter.get('/:id/schedules', read, schedulesController.listForClass);
classesRouter.get('/:id/attendance-summary', read, attendanceController.classSummary);
classesRouter.post('/:id/schedules', manage, idempotency, schedulesController.createForClass);
