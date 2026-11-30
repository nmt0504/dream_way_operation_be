import type { RequestHandler } from 'express';

import { idParams, parse } from '../../lib/validation';
import { currentUser } from '../../middlewares/authenticate';
import {
  createRateBody,
  createTeacherBody,
  listTeachersQuery,
  updateTeacherBody,
} from './teachers.schemas';
import * as teachersService from './teachers.service';

export const list: RequestHandler = async (req, res) => {
  const { status, ...p } = parse(listTeachersQuery, req.query);
  res.json(await teachersService.listTeachers(p, status));
};

export const get: RequestHandler = async (req, res) => {
  const { id } = parse(idParams, req.params);
  res.json({ data: await teachersService.getTeacherDetail(currentUser(req), id) });
};

export const create: RequestHandler = async (req, res) => {
  const body = parse(createTeacherBody, req.body);
  res.status(201).json({ data: await teachersService.createTeacher(body) });
};

export const update: RequestHandler = async (req, res) => {
  const { id } = parse(idParams, req.params);
  const body = parse(updateTeacherBody, req.body);
  res.json({ data: await teachersService.updateTeacher(id, body) });
};

export const listRates: RequestHandler = async (req, res) => {
  const { id } = parse(idParams, req.params);
  res.json({ data: await teachersService.listRates(id) });
};

export const createRate: RequestHandler = async (req, res) => {
  const { id } = parse(idParams, req.params);
  const body = parse(createRateBody, req.body);
  res.status(201).json({ data: await teachersService.createRate(id, body) });
};
