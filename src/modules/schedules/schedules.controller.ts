import type { RequestHandler } from 'express';

import { idParams, parse } from '../../lib/validation';
import { currentUser } from '../../middlewares/authenticate';
import { scheduleInput, updateScheduleBody } from './schedules.schemas';
import * as schedulesService from './schedules.service';

// Mounted under /classes/:id/schedules
export const listForClass: RequestHandler = async (req, res) => {
  const { id } = parse(idParams, req.params);
  res.json({ data: await schedulesService.listSchedules(currentUser(req), id) });
};

export const createForClass: RequestHandler = async (req, res) => {
  const { id } = parse(idParams, req.params);
  const body = parse(scheduleInput, req.body);
  res.status(201).json({ data: await schedulesService.createSchedule(currentUser(req), id, body) });
};

// Mounted under /schedules/:id
export const update: RequestHandler = async (req, res) => {
  const { id } = parse(idParams, req.params);
  const body = parse(updateScheduleBody, req.body);
  res.json(await schedulesService.updateSchedule(currentUser(req), id, body));
};

export const end: RequestHandler = async (req, res) => {
  const { id } = parse(idParams, req.params);
  const warnings = await schedulesService.endSchedule(currentUser(req), id);
  res.json({ data: null, warnings });
};
