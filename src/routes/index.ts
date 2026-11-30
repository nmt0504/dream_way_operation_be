import { Router } from 'express';

import { attendanceRecordsRouter } from '../modules/attendance/attendance.routes';
import { authRouter } from '../modules/auth/auth.routes';
import { branchesRouter } from '../modules/branches/branches.routes';
import { classesRouter } from '../modules/classes/classes.routes';
import { enrollmentsRouter } from '../modules/enrollments/enrollments.routes';
import { guardiansRouter } from '../modules/guardians/guardians.routes';
import { meRouter } from '../modules/me/me.routes';
import { rolesRouter } from '../modules/roles/roles.routes';
import { roomsRouter } from '../modules/rooms/rooms.routes';
import { schedulesRouter } from '../modules/schedules/schedules.routes';
import { sessionsRouter } from '../modules/sessions/sessions.routes';
import { settingsRouter } from '../modules/settings/settings.routes';
import { studentsRouter } from '../modules/students/students.routes';
import { teachersRouter } from '../modules/teachers/teachers.routes';
import { usersRouter } from '../modules/users/users.routes';
import { healthRouter } from './health.route';

export const router = Router();

router.use('/health', healthRouter);
router.use('/auth', authRouter);
router.use('/me', meRouter);
router.use('/roles', rolesRouter);
router.use('/users', usersRouter);
router.use('/settings', settingsRouter);
router.use('/branches', branchesRouter);
router.use('/rooms', roomsRouter);
router.use('/teachers', teachersRouter);
router.use('/classes', classesRouter);
router.use('/schedules', schedulesRouter);
router.use('/students', studentsRouter);
router.use('/guardians', guardiansRouter);
router.use('/enrollments', enrollmentsRouter);
router.use('/sessions', sessionsRouter);
router.use('/attendance-records', attendanceRecordsRouter);
