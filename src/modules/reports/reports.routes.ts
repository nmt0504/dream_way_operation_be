import { Router } from 'express';

import { authenticate } from '../../middlewares/authenticate';
import { authorize } from '../../middlewares/authorize';
import * as reportsController from './reports.controller';

export const reportsRouter = Router();

reportsRouter.use(authenticate(), authorize('reports.read'));

reportsRouter.get('/monthly', reportsController.monthly);
reportsRouter.get('/monthly/classes', reportsController.monthlyClasses);
