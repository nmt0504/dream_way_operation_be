import { Router } from 'express';

import { authenticate } from '../../middlewares/authenticate';
import { authorize } from '../../middlewares/authorize';
import * as payrollController from './payroll.controller';

export const payrollRouter = Router();

payrollRouter.use(authenticate(), authorize('payroll.manage'));

payrollRouter.get('/periods', payrollController.list);
payrollRouter.get('/periods/:month', payrollController.get);
payrollRouter.get('/periods/:month/teachers/:id', payrollController.teacher);
payrollRouter.post('/periods/:month/approve', payrollController.approve);
payrollRouter.post('/periods/:month/reopen', payrollController.reopen);
