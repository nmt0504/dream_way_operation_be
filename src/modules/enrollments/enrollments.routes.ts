import { Router } from 'express';

import { authenticate } from '../../middlewares/authenticate';
import { authorize } from '../../middlewares/authorize';
import { idempotency } from '../../middlewares/idempotency';
import * as enrollmentsController from './enrollments.controller';

export const enrollmentsRouter = Router();

enrollmentsRouter.use(authenticate(), authorize('students.manage'));

enrollmentsRouter.post('/', idempotency, enrollmentsController.create);
enrollmentsRouter.patch('/:id', enrollmentsController.update);
