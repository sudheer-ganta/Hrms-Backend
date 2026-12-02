import { Router, Response } from 'express';
import { access, AuthRequest } from '../../middleware/auth.middleware.js';
import { employeeExtrasService } from './employeeExtras.service.js';
import { handle } from '../../utils/apiError.js';
import { requireObject } from '../../utils/validate.js';

const router = Router();

// EMPLOYEE_SELF: an employee reads and changes only their own; HR, Founder and Super Admin may use any code.
router.get('/:empCode', ...access.EMPLOYEE_SELF, handle(async (req: AuthRequest, res: Response) => {
  res.json({ success: true, data: await employeeExtrasService.get(req.params.empCode) });
}));

/** PUT /employee-extras/:empCode  { photo?: "data:image/jpeg;base64,..." | null, avatar?: "fox" | null } */
router.put('/:empCode', ...access.EMPLOYEE_SELF, handle(async (req: AuthRequest, res: Response) => {
  const body = requireObject(req.body);
  const by = req.user?.name || req.user?.email || 'Unknown';
  res.json({ success: true, data: await employeeExtrasService.setPicture(req.params.empCode, { photo: body.photo, avatar: body.avatar }, by) });
}));

export default router;
