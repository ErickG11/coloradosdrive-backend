import { Router } from 'express';
import { body, param, query, matchedData, validationResult } from 'express-validator';
import { supabaseAdmin } from '../config/supabase';
import { env } from '../config/env';
import { authenticate } from '../middlewares/auth.middleware';
import { requireRole } from '../middlewares/rbac.middleware';
import { publicReadRateLimiter } from '../middlewares/rateLimit';
import { validate } from '../middlewares/validate';
import {
  CertificateService,
  certificateNotFound,
  validVerificationCode,
} from '../services/certificate.service';
import { certificatePdf } from '../services/certificatePdf.service';
import { asyncHandler } from '../utils/asyncHandler';
import { AppError } from '../utils/AppError';
import { authenticatedUserId } from '../utils/requestUser';

// Las tres superficies comparten servicio pero mantienen sus permisos separados.
export function buildCertificateRouters(
  service: CertificateService,
  renderPdf = certificatePdf,
): { student: Router; admin: Router; public: Router } {
  const student = Router();
  const admin = Router();
  const publicRouter = Router();
  for (const router of [student, admin, publicRouter])
    router.use((_req, res, next) => {
      res.set('Cache-Control', 'no-store');
      next();
    });
  student.use(asyncHandler(authenticate), requireRole('estudiante'));
  admin.use(asyncHandler(authenticate), requireRole('admin'));
  publicRouter.use(publicReadRateLimiter);
  const id = (): ReturnType<typeof param> => param('id').isUUID();
  student.get(
    '/me',
    asyncHandler(async (req, res) => {
      res.json(await service.mine(authenticatedUserId(req)));
    }),
  );
  student.get(
    '/:id/pdf',
    id(),
    validate,
    asyncHandler(async (req, res) => {
      const c = await service.get(req.params.id, authenticatedUserId(req));
      const pdf = await renderPdf(
        c,
        env.FRONTEND_PUBLIC_URL,
        await service.identityDocument(c.student_id),
      );
      res.type('pdf').attachment(`certificado-${c.id}.pdf`).send(pdf);
    }),
  );
  admin.get(
    '/',
    [
      query('status').optional().isIn(['vigente', 'revocado']),
      query('courseType').optional().isIn(['A', 'B']),
      query('q').optional().isString().trim().isLength({ max: 120 }),
      query('page').optional().isInt({ min: 1, max: 100000 }).toInt(),
      query('pageSize').optional().isInt({ min: 1, max: 100 }).toInt(),
    ],
    validate,
    asyncHandler(async (req, res) => {
      const data = matchedData<{
        status?: 'vigente' | 'revocado';
        courseType?: 'A' | 'B';
        q?: string;
        page?: number;
        pageSize?: number;
      }>(req);
      res.json(
        await service.list({ ...data, page: data.page ?? 1, pageSize: data.pageSize ?? 20 }),
      );
    }),
  );
  admin.get(
    '/eligibility/:enrollmentId',
    param('enrollmentId').isUUID(),
    validate,
    asyncHandler(async (req, res) => {
      res.json(await service.eligibility(req.params.enrollmentId));
    }),
  );
  admin.post(
    '/evaluate/:enrollmentId',
    param('enrollmentId').isUUID(),
    validate,
    asyncHandler(async (req, res) => {
      res.json({
        certificate: await service.tryIssueCertificate(
          req.params.enrollmentId,
          authenticatedUserId(req),
        ),
        eligibility: await service.eligibility(req.params.enrollmentId),
      });
    }),
  );
  admin.post(
    '/:id/revoke',
    id(),
    body('reason').isString().trim().isLength({ min: 10, max: 500 }),
    validate,
    asyncHandler(async (req, res) => {
      res.json(
        await service.revoke(
          req.params.id,
          authenticatedUserId(req),
          matchedData<{ reason: string }>(req).reason,
        ),
      );
    }),
  );
  admin.post(
    '/:id/regenerate',
    id(),
    validate,
    asyncHandler(async (req, res) => {
      res.json(await service.regenerate(req.params.id, authenticatedUserId(req)));
    }),
  );
  admin.get(
    '/:id/pdf',
    id(),
    validate,
    asyncHandler(async (req, res) => {
      const c = await service.get(req.params.id);
      const pdf = await renderPdf(
        c,
        env.FRONTEND_PUBLIC_URL,
        await service.identityDocument(c.student_id),
      );
      await service.recordAdminDownload(c.id, authenticatedUserId(req));
      res.type('pdf').attachment(`certificado-${c.id}.pdf`).send(pdf);
    }),
  );
  publicRouter.get(
    '/:code',
    param('code').custom(validVerificationCode),
    asyncHandler(async (req, res) => {
      // Conserva el validador habitual con un 404 público uniforme.
      try {
        if (!validationResult(req).isEmpty()) throw certificateNotFound();
        res.json(await service.publicVerification(req.params.code));
      } catch (error) {
        // El manejador global puede incluir stack en desarrollo: este 404 no pasa por él.
        if (error instanceof AppError && error.statusCode === 404) {
          res.status(404).json({ message: 'Certificado no encontrado' });
          return;
        }
        throw error;
      }
    }),
  );
  return { student, admin, public: publicRouter };
}
export const certificateRouters = buildCertificateRouters(new CertificateService(supabaseAdmin));
