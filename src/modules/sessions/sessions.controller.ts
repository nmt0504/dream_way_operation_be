import type { RequestHandler } from 'express';

import { idParams, parse } from '../../lib/validation';
import { currentUser } from '../../middlewares/authenticate';
import {
  bulkCancelBody,
  cancelSessionBody,
  checkConflictsBody,
  createSessionBody,
  listSessionsQuery,
  updateSessionBody,
} from './sessions.schemas';
import * as sessionsService from './sessions.service';

export const list: RequestHandler = async (req, res) => {
  const q = parse(listSessionsQuery, req.query);
  res.json({ data: await sessionsService.listSessions(currentUser(req), q) });
};

export const today: RequestHandler = async (req, res) => {
  res.json({ data: await sessionsService.listToday(currentUser(req)) });
};

export const checkConflicts: RequestHandler = async (req, res) => {
  const body = parse(checkConflictsBody, req.body);
  res.json({ data: { conflicts: await sessionsService.checkConflicts(body) } });
};

export const create: RequestHandler = async (req, res) => {
  const body = parse(createSessionBody, req.body);
  res.status(201).json(await sessionsService.createSession(currentUser(req), body));
};

export const update: RequestHandler = async (req, res) => {
  const { id } = parse(idParams, req.params);
  const body = parse(updateSessionBody, req.body);
  res.json(await sessionsService.updateSession(currentUser(req), id, body));
};

export const cancel: RequestHandler = async (req, res) => {
  const { id } = parse(idParams, req.params);
  const { reason } = parse(cancelSessionBody, req.body);
  res.json({ data: await sessionsService.cancelSession(currentUser(req), id, reason) });
};

export const bulkCancel: RequestHandler = async (req, res) => {
  const body = parse(bulkCancelBody, req.body);
  res.json({ data: await sessionsService.bulkCancel(currentUser(req), body) });
};
