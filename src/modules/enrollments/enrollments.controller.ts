import type { RequestHandler } from 'express';

import { idParams, parse } from '../../lib/validation';
import { currentUser } from '../../middlewares/authenticate';
import { createEnrollmentBody, updateEnrollmentBody } from './enrollments.schemas';
import * as enrollmentsService from './enrollments.service';

export const create: RequestHandler = async (req, res) => {
  const body = parse(createEnrollmentBody, req.body);
  res.status(201).json({ data: await enrollmentsService.createEnrollment(currentUser(req), body) });
};

export const update: RequestHandler = async (req, res) => {
  const { id } = parse(idParams, req.params);
  const body = parse(updateEnrollmentBody, req.body);
  res.json({ data: await enrollmentsService.updateEnrollment(currentUser(req), id, body) });
};
