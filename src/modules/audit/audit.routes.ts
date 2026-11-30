import { Router, Response } from 'express';
import { access, AuthRequest } from '../../middleware/auth.middleware.js';
import { handle } from '../../utils/apiError.js';
import { auditService } from './audit.service.js';
import { AuditLogModel } from './auditLog.model.js';

const router = Router();
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : undefined);
const num = (v: unknown): number | undefined => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined; };

// SUPER_ADMIN_ONLY: the activity trail (who did what, old value, new value). Read-only: nothing here can edit or delete it.
router.get('/', ...access.SUPER_ADMIN_ONLY, handle(async (req: AuthRequest, res: Response) => {
  const q = req.query;
  const data = await auditService.list({
    from: str(q.from), to: str(q.to), actor: str(q.actor), entity: str(q.entity), action: str(q.action), search: str(q.search), session: str(q.session),
    page: num(q.page), pageSize: num(q.pageSize),
  });
  res.json({ success: true, data });
}));

/** One row per sign-in (login to logout) with what the person added, changed and deleted. */
router.get('/sessions', ...access.SUPER_ADMIN_ONLY, handle(async (req: AuthRequest, res: Response) => {
  const q = req.query;
  res.json({ success: true, data: await auditService.sessions({ from: str(q.from), to: str(q.to), actor: str(q.actor), page: num(q.page), pageSize: num(q.pageSize) }) });
}));

/** Filter dropdowns: the people and record types that appear in the trail. */
router.get('/meta', ...access.SUPER_ADMIN_ONLY, handle(async (_req: AuthRequest, res: Response) => {
  const [entities, actors] = await Promise.all([
    AuditLogModel.distinct('entity'),
    AuditLogModel.aggregate([
      { $match: { actorId: { $ne: null } } },
      { $group: { _id: '$actorId', name: { $last: '$actorName' }, email: { $last: '$actorEmail' }, role: { $last: '$actorRole' } } },
      { $sort: { name: 1 } },
    ]),
  ]);
  res.json({ success: true, data: { entities: entities.filter(Boolean).sort(), actors: actors.map((a: any) => ({ id: a._id, name: a.name, email: a.email, role: a.role })) } });
}));

export default router;
