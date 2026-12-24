import { Router } from 'express';
import { param } from 'express-validator';
import { supabaseAdmin } from '../config/supabase';
import { authenticate } from '../middlewares/auth.middleware';
import { requireRole } from '../middlewares/rbac.middleware';
import { requireEnrollmentPermission } from '../middlewares/enrollmentPermission.middleware';
import { validate } from '../middlewares/validate';
import { ReceiptService } from '../services/receipt.service';
import { receiptPdf } from '../services/receiptPdf.service';
import { asyncHandler } from '../utils/asyncHandler';
import { authenticatedUserId } from '../utils/requestUser';

export function buildReceiptRouters(
  service: ReceiptService,
  renderPdf = receiptPdf,
  permission = requireEnrollmentPermission('view_payments_invoices'),
): { student: Router; admin: Router } {
  const student = Router();
  const admin = Router();
  for (const router of [student, admin])
    router.use((_req, res, next) => {
      res.set('Cache-Control', 'no-store');
      next();
    });
  student.use(asyncHandler(authenticate), requireRole('estudiante'));
  admin.use(asyncHandler(authenticate), requireRole('admin'), permission);

  student.get(
    '/',
    asyncHandler(async (req, res) => {
      res.json(await service.list(authenticatedUserId(req)));
    }),
  );
  student.get(
    '/:id/pdf',
    param('id').isUUID(),
    validate,
    asyncHandler(async (req, res) => {
      const d = await service.document(req.params.id, authenticatedUserId(req));
      const pdf = await renderPdf(d.receipt, d.student);
      res.type('pdf').attachment(`comprobante-${d.receipt.numero}.pdf`).send(pdf);
    }),
  );
  admin.get(
    '/alumnos/:id',
    param('id').isUUID(),
    validate,
    asyncHandler(async (req, res) => {
      res.json(await service.list(req.params.id));
    }),
  );
  admin.get(
    '/:id/pdf',
    param('id').isUUID(),
    validate,
    asyncHandler(async (req, res) => {
      const d = await service.document(req.params.id);
      const pdf = await renderPdf(d.receipt, d.student);
      res.type('pdf').attachment(`comprobante-${d.receipt.numero}.pdf`).send(pdf);
    }),
  );
  return { student, admin };
}
export const receiptRouters = buildReceiptRouters(new ReceiptService(supabaseAdmin));
