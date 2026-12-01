import { Router } from 'express';

import { authenticate } from '../../middlewares/authenticate';
import * as notificationsController from './notifications.controller';

// Every operation role, always limited to the caller's own notifications
export const notificationsRouter = Router();

notificationsRouter.use(authenticate());

notificationsRouter.get('/', notificationsController.list);
notificationsRouter.post('/read-all', notificationsController.readAll);
notificationsRouter.post('/:id/read', notificationsController.read);
