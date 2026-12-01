import type { RequestHandler } from 'express';

import { idParams, parse } from '../../lib/validation';
import { currentUser } from '../../middlewares/authenticate';
import { listNotificationsQuery } from './notifications.schemas';
import * as notificationsService from './notifications.service';

export const list: RequestHandler = async (req, res) => {
  const { unread, ...p } = parse(listNotificationsQuery, req.query);
  res.json(await notificationsService.listMine(currentUser(req).id, p, unread ?? false));
};

export const read: RequestHandler = async (req, res) => {
  const { id } = parse(idParams, req.params);
  res.json({ data: await notificationsService.markRead(currentUser(req).id, id) });
};

export const readAll: RequestHandler = async (req, res) => {
  res.json({ data: await notificationsService.markAllRead(currentUser(req).id) });
};
