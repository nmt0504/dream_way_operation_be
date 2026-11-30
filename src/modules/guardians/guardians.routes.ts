import { Router } from 'express';

import { authenticate } from '../../middlewares/authenticate';
import { authorize } from '../../middlewares/authorize';
import * as guardiansController from './guardians.controller';

export const guardiansRouter = Router();

guardiansRouter.get('/', authenticate(), authorize('students.manage'), guardiansController.search);
