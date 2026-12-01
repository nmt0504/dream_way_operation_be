import { Router } from 'express';

import { authenticate } from '../../middlewares/authenticate';
import { authorize } from '../../middlewares/authorize';
import * as dashboardController from './dashboard.controller';

export const dashboardRouter = Router();

dashboardRouter.use(authenticate());

dashboardRouter.get('/', authorize('dashboard.read'), dashboardController.overview);
// every operation role; the service limits what each role gets
dashboardRouter.get('/todo', dashboardController.todo);
