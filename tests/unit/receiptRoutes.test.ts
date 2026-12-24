import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import request from 'supertest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../src/config/database.types';
import { ReceiptService } from '../../src/services/receipt.service';
import { AppError } from '../../src/utils/AppError';
import { createChain } from '../helpers/supabaseMock';

// Autenticación simulada solo en esta prueba; el RBAC y el servicio son los reales.
jest.mock('../../src/middlewares/auth.middleware', () => ({
  authenticate: (req: Request, _res: Response, next: NextFunction) => {
    if (!req.get('X-Test-Role')) {
      next(new AppError('Autenticación requerida', 401));
      return Promise.resolve();
    }
    req.user = {
      id: req.get('X-Test-User') ?? 'student',
      email: undefined,
      role: req.get('X-Test-Role') as 'estudiante' | 'admin' | 'instructor',
    };
    next();
    return Promise.resolve();
  },
}));
import { buildReceiptRouters } from '../../src/routes/receipt.routes';

const id = '20000000-0000-4000-8000-000000000001';
const row = {
  id,
  numero: 7,
  payment_id: id,
  student_id: 'student',
  enrollment_id: id,
  monto_centavos: 18000,
  moneda: 'USD',
  concepto: 'Pago de matrícula',
  metodo: 'manual',
  emitido_at: '2026-12-24T15:00:00Z',
  nombre_completo: 'Alumno Prueba',
};
function harness(data: unknown = row, allowed = true) {
  const chain = createChain({ data, error: null });
  const from = jest.fn().mockReturnValue(chain);
  const service = new ReceiptService({ from } as unknown as SupabaseClient<Database>);
  const pdf = jest.fn().mockResolvedValue(Buffer.from('%PDF-prueba'));
  const routers = buildReceiptRouters(service, pdf, (_req, _res, next) => {
    next(allowed ? undefined : new AppError('Permiso requerido', 403));
  });
  const app = express();
  app.use('/mine', routers.student);
  app.use('/admin', routers.admin);
  app.use((error: AppError, _req: Request, res: Response, _next: NextFunction) => {
    res.status(error.statusCode).json({ message: error.message });
  });
  return { app, chain, pdf };
}

it('lista al alumno solo sus comprobantes, con número formateado', async () => {
  const h = harness([row]);
  const r = await request(h.app).get('/mine').set('X-Test-Role', 'estudiante');
  expect(r.status).toBe(200);
  expect(r.body[0]).toMatchObject({ numero: 'CP-000007', montoCentavos: 18000 });
  expect(r.body[0]).not.toHaveProperty('student_id');
  expect(h.chain.eq).toHaveBeenCalledWith('student_id', 'student');
});
it('un comprobante ajeno responde 404 y la consulta exige propiedad', async () => {
  const h = harness(null);
  const r = await request(h.app)
    .get(`/mine/${id}/pdf`)
    .set('X-Test-Role', 'estudiante')
    .set('X-Test-User', 'otro-alumno');
  expect(r.status).toBe(404);
  expect(h.chain.eq).toHaveBeenCalledWith('student_id', 'otro-alumno');
  expect(h.pdf).not.toHaveBeenCalled();
});
it('el propietario descarga su PDF', async () => {
  const r = await request(harness().app).get(`/mine/${id}/pdf`).set('X-Test-Role', 'estudiante');
  expect(r.status).toBe(200);
  expect(r.headers['content-disposition']).toContain('comprobante-CP-000007.pdf');
  expect(r.headers['cache-control']).toBe('no-store');
});
it('el admin consulta los del alumno de la ficha y descarga el PDF', async () => {
  const h = harness([row]);
  const r = await request(h.app).get(`/admin/alumnos/${id}`).set('X-Test-Role', 'admin');
  expect(r.status).toBe(200);
  expect(h.chain.eq).toHaveBeenCalledWith('student_id', id);
  const pdf = await request(harness().app).get(`/admin/${id}/pdf`).set('X-Test-Role', 'admin');
  expect(pdf.status).toBe(200);
});
it('el admin sin permiso de pagos recibe 403', async () => {
  const r = await request(harness(row, false).app)
    .get(`/admin/alumnos/${id}`)
    .set('X-Test-Role', 'admin');
  expect(r.status).toBe(403);
});
it.each([
  ['/admin/alumnos/', 'estudiante'],
  ['/mine/', 'instructor'],
])('%s rechaza el rol %s y la petición anónima', async (path, role) => {
  const url = path === '/mine/' ? '/mine' : path + id;
  expect((await request(harness().app).get(url).set('X-Test-Role', role)).status).toBe(403);
  expect((await request(harness().app).get(url)).status).toBe(401);
});
