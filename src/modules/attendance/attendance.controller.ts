import type { RequestHandler } from 'express';

import { idParams, parse } from '../../lib/validation';
import { currentUser } from '../../middlewares/authenticate';
import { saveAttendanceBody, studentAttendanceQuery, updateRecordBody } from './attendance.schemas';
import * as attendanceService from './attendance.service';

// Mounted under /sessions/:id/attendance
export const get: RequestHandler = async (req, res) => {
  const { id } = parse(idParams, req.params);
  res.json({ data: await attendanceService.getAttendance(currentUser(req), id) });
};

export const save: RequestHandler = async (req, res) => {
  const { id } = parse(idParams, req.params);
  const body = parse(saveAttendanceBody, req.body);
  res.json({ data: await attendanceService.saveAttendance(currentUser(req), id, body) });
};

// Mounted under /attendance-records/:id
export const updateRecord: RequestHandler = async (req, res) => {
  const { id } = parse(idParams, req.params);
  const body = parse(updateRecordBody, req.body);
  res.json({ data: await attendanceService.updateRecord(currentUser(req), id, body) });
};

// Mounted under /students/:id/attendance
export const forStudent: RequestHandler = async (req, res) => {
  const { id } = parse(idParams, req.params);
  const p = parse(studentAttendanceQuery, req.query);
  res.json(await attendanceService.studentAttendance(currentUser(req), id, p));
};

// Mounted under /classes/:id/attendance-summary
export const classSummary: RequestHandler = async (req, res) => {
  const { id } = parse(idParams, req.params);
  res.json({ data: await attendanceService.classSummary(currentUser(req), id) });
};
