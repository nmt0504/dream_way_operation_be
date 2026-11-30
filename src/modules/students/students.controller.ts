import type { RequestHandler } from 'express';

import { idParams, parse } from '../../lib/validation';
import { currentUser } from '../../middlewares/authenticate';
import { importStudents } from './students.import';
import {
  checkPhoneQuery,
  createStudentBody,
  guardianInput,
  guardianParams,
  importQuery,
  listStudentsQuery,
  updateGuardianLinkBody,
  updateStudentBody,
} from './students.schemas';
import * as studentsService from './students.service';

export const list: RequestHandler = async (req, res) => {
  const { page, page_size, ...filters } = parse(listStudentsQuery, req.query);
  res.json(await studentsService.listStudents(currentUser(req), filters, { page, page_size }));
};

export const checkPhone: RequestHandler = async (req, res) => {
  const { phone } = parse(checkPhoneQuery, req.query);
  res.json({ data: await studentsService.checkPhone(phone) });
};

export const create: RequestHandler = async (req, res) => {
  const body = parse(createStudentBody, req.body);
  res.status(201).json({ data: await studentsService.createStudent(currentUser(req), body) });
};

export const importFile: RequestHandler = async (req, res) => {
  const { branch_id, dry_run } = parse(importQuery, req.query);
  const result = await importStudents(currentUser(req), branch_id, dry_run, req.file?.buffer);
  res.status(result.status).json(result.body);
};

export const get: RequestHandler = async (req, res) => {
  const { id } = parse(idParams, req.params);
  res.json({ data: await studentsService.getStudent(currentUser(req), id) });
};

export const update: RequestHandler = async (req, res) => {
  const { id } = parse(idParams, req.params);
  const body = parse(updateStudentBody, req.body);
  res.json({ data: await studentsService.updateStudent(currentUser(req), id, body) });
};

export const addGuardian: RequestHandler = async (req, res) => {
  const { id } = parse(idParams, req.params);
  const body = parse(guardianInput, req.body);
  res.status(201).json({ data: await studentsService.addGuardian(currentUser(req), id, body) });
};

export const updateGuardian: RequestHandler = async (req, res) => {
  const { id, gid } = parse(guardianParams, req.params);
  const body = parse(updateGuardianLinkBody, req.body);
  res.json({
    data: await studentsService.updateGuardianLink(currentUser(req), id, gid, body),
  });
};

export const removeGuardian: RequestHandler = async (req, res) => {
  const { id, gid } = parse(guardianParams, req.params);
  await studentsService.removeGuardian(currentUser(req), id, gid);
  res.status(204).end();
};
