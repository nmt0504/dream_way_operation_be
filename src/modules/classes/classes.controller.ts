import type { RequestHandler } from 'express';

import { idParams, parse } from '../../lib/validation';
import { currentUser } from '../../middlewares/authenticate';
import {
  classEnrollmentsQuery,
  createClassBody,
  listClassesQuery,
  setTeachersBody,
  updateClassBody,
} from './classes.schemas';
import * as classesService from './classes.service';

export const list: RequestHandler = async (req, res) => {
  const { page, page_size, ...filters } = parse(listClassesQuery, req.query);
  res.json(await classesService.listClasses(currentUser(req), filters, { page, page_size }));
};

export const get: RequestHandler = async (req, res) => {
  const { id } = parse(idParams, req.params);
  res.json({ data: await classesService.getClass(currentUser(req), id) });
};

export const create: RequestHandler = async (req, res) => {
  const body = parse(createClassBody, req.body);
  res.status(201).json({ data: await classesService.createClass(currentUser(req), body) });
};

export const update: RequestHandler = async (req, res) => {
  const { id } = parse(idParams, req.params);
  const body = parse(updateClassBody, req.body);
  res.json({ data: await classesService.updateClass(currentUser(req), id, body) });
};

export const setTeachers: RequestHandler = async (req, res) => {
  const { id } = parse(idParams, req.params);
  const body = parse(setTeachersBody, req.body);
  res.json({ data: await classesService.setClassTeachers(currentUser(req), id, body.teacher_ids) });
};

export const listEnrollments: RequestHandler = async (req, res) => {
  const { id } = parse(idParams, req.params);
  const { status, ...p } = parse(classEnrollmentsQuery, req.query);
  res.json(await classesService.listClassEnrollments(currentUser(req), id, status, p));
};
