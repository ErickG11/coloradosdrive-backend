import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import request from 'supertest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../src/config/database.types';
import type { CertificateRow } from '../../src/models/certificate.model';
import {
  CertificateService,
  newVerificationCode,
  evaluateStudentCertificatesSafely,
} from '../../src/services/certificate.service';
import { AppError } from '../../src/utils/AppError';
import { createChain } from '../helpers/supabaseMock';

// Autenticación simulada solo en esta prueba; se usa el RBAC real y el servicio real.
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
import { buildCertificateRouters } from '../../src/routes/certificate.routes';

const id = '20000000-0000-4000-8000-000000000001';
const code = newVerificationCode();
const row: CertificateRow = {
  id,
  enrollment_id: id,
  student_id: 'student',
  full_name: 'Alumno Prueba',
  course_type: 'B',
  graduation_date: '2026-12-01',
  verification_code: code,
  status: 'vigente',
  issued_at: '',
  revoked_at: null,
  revoked_by: null,
  revoke_reason: null,
  regenerated_from: null,
};
function harness(data: unknown = row) {
  const chain = createChain({ data, error: null });
  const from = jest.fn().mockReturnValue(chain);
  const rpc = jest.fn();
  const db = { from, rpc } as unknown as SupabaseClient<Database>;
  const service = new CertificateService(db);
  const pdf = jest.fn().mockResolvedValue(Buffer.from('%PDF-prueba'));
  const routers = buildCertificateRouters(service, pdf);
  const app = express();
  app.use(express.json());
  app.use('/certificates', routers.student);
  app.use('/admin/certificates', routers.admin);
  app.use('/public/certificates', routers.public);
  app.use((error: AppError, _req: Request, res: Response, _next: NextFunction) => {
    res.status(error.statusCode).json({ message: error.message });
  });
  return { app, chain, from, rpc, service, pdf, db };
}
describe('RF-07: contrato HTTP y privacidad', () => {
  it.each([null, { id: null }])(
    'regenerar sin elegibilidad devuelve 409 incluso con respuesta compuesta nula %j',
    async (data) => {
      const h = harness();
      h.rpc.mockReturnValue(createChain({ data, error: null }));
      const r = await request(h.app)
        .post(`/admin/certificates/${id}/regenerate`)
        .set('X-Test-Role', 'admin');
      expect(r.status).toBe(409);
      expect(r.body.message).toBe('La matrícula aún no cumple los tres requisitos');
    },
  );
  it('público vigente expone solo los cuatro campos acordados', async () => {
    const h = harness({ ...row, email: 'privado@example.invalid', cedula: 'privada', score: 99 });
    const r = await request(h.app).get(`/public/certificates/${code}`);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      estado: 'válido',
      nombre: row.full_name,
      tipoCurso: 'B',
      fechaGraduacion: '2026-12-01',
    });
    expect(r.headers['cache-control']).toBe('no-store');
  });
  it('público revocado no expone nombre, motivo ni historial', async () => {
    const r = await request(
      harness({ ...row, status: 'revocado', revoke_reason: 'Dato interno' }).app,
    ).get(`/public/certificates/${code}`);
    expect(r.body).toEqual({ estado: 'revocado' });
  });
  it('ausente y mal formado tienen 404 y cuerpos exactamente iguales, sin stack', async () => {
    const h = harness(null);
    const absent = await request(h.app).get(`/public/certificates/${code}`);
    const malformed = await request(h.app).get('/public/certificates/codigo-corto');
    expect(absent.status).toBe(404);
    expect(malformed.status).toBe(404);
    expect(absent.body).toEqual(malformed.body);
    expect(absent.body).toEqual({ message: 'Certificado no encontrado' });
    expect(malformed.headers['cache-control']).toBe('no-store');
    expect(h.from).toHaveBeenCalledTimes(1);
  });
  it('códigos consecutivos son distintos y contienen 256 bits en base64url', () => {
    expect(newVerificationCode()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newVerificationCode()).not.toBe(newVerificationCode());
    expect(Buffer.from(newVerificationCode(), 'base64url')).toHaveLength(32);
  });
  it('el alumno no puede descargar un certificado ajeno y la consulta exige propiedad y vigencia', async () => {
    const h = harness(null);
    const r = await request(h.app)
      .get(`/certificates/${id}/pdf`)
      .set('X-Test-Role', 'estudiante')
      .set('X-Test-User', 'otro-alumno');
    expect(r.status).toBe(404);
    expect(h.chain.eq).toHaveBeenCalledWith('student_id', 'otro-alumno');
    expect(h.chain.eq).toHaveBeenCalledWith('status', 'vigente');
    expect(h.pdf).not.toHaveBeenCalled();
  });
  it('el propietario descarga PDF con nombre seguro', async () => {
    const h = harness();
    const r = await request(h.app).get(`/certificates/${id}/pdf`).set('X-Test-Role', 'estudiante');
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toContain('application/pdf');
    expect(r.headers['content-disposition']).toContain(`certificado-${id}.pdf`);
  });
  it('el PDF recibe la cédula del alumno del certificado', async () => {
    const h = harness({
      ...row,
      identity_document_type: 'cedula',
      identity_document_number: '1712345678',
    });
    await request(h.app).get(`/certificates/${id}/pdf`).set('X-Test-Role', 'estudiante');
    expect(h.pdf).toHaveBeenCalledWith(expect.anything(), expect.any(String), {
      type: 'cedula',
      number: '1712345678',
    });
    expect(h.chain.eq).toHaveBeenCalledWith('id', row.student_id);
  });
  it.each(['estudiante', 'instructor'])('el rol %s no accede a administración', async (role) => {
    const h = harness();
    const r = await request(h.app)
      .post(`/admin/certificates/${id}/regenerate`)
      .set('X-Test-Role', role);
    expect(r.status).toBe(403);
    expect(h.rpc).not.toHaveBeenCalled();
  });
  it('el alumno recibe su certificado revocado sin motivo ni autor de la revocación', async () => {
    const h = harness();
    const certificates = createChain({
      data: {
        ...row,
        status: 'revocado',
        revoked_at: '2026-12-02T15:00:00+00:00',
        revoked_by: 'admin',
        revoke_reason: 'Dato interno de administración',
      },
      error: null,
    });
    h.from.mockImplementation((table: string) =>
      table === 'enrollments' ? createChain({ data: [{ id }], error: null }) : certificates,
    );
    h.rpc.mockResolvedValue({ data: { enrollmentId: id, eligible: true }, error: null });
    const r = await request(h.app).get('/certificates/me').set('X-Test-Role', 'estudiante');
    expect(r.status).toBe(200);
    expect(r.body[0].certificate).toMatchObject({
      status: 'revocado',
      revoked_by: null,
      revoke_reason: null,
    });
    // Sin filtrar por estado y tomando el último emitido.
    expect(certificates.eq).not.toHaveBeenCalledWith('status', 'vigente');
    expect(certificates.order).toHaveBeenCalledWith('issued_at', { ascending: false });
    expect(certificates.limit).toHaveBeenCalledWith(1);
  });
  it('las rutas privadas exigen autenticación', async () => {
    const h = harness();
    expect((await request(h.app).get('/certificates/me')).status).toBe(401);
    expect((await request(h.app).get('/admin/certificates')).status).toBe(401);
  });
  it.each([{}, { reason: 'corto' }, { reason: ' '.repeat(20) }, { reason: 'x'.repeat(501) }])(
    'revocar rechaza motivo inválido %j',
    async (body) => {
      const h = harness();
      expect(
        (
          await request(h.app)
            .post(`/admin/certificates/${id}/revoke`)
            .set('X-Test-Role', 'admin')
            .send(body)
        ).status,
      ).toBe(400);
      expect(h.rpc).not.toHaveBeenCalled();
    },
  );
  it('descarga admin registra auditoría después de generar el PDF', async () => {
    const h = harness();
    const r = await request(h.app).get(`/admin/certificates/${id}/pdf`).set('X-Test-Role', 'admin');
    expect(r.status).toBe(200);
    expect(h.chain.insert).toHaveBeenCalledWith({
      certificate_id: id,
      action: 'descargado_admin',
      actor_id: 'student',
      actor_role: 'admin',
    });
  });
  it('falla del certificado no se propaga al evento original', async () => {
    const h = harness();
    h.rpc.mockRejectedValue(new Error('No disponible'));
    h.from.mockReturnValue(createChain({ data: [{ id }], error: null }));
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(evaluateStudentCertificatesSafely(h.db, 'student')).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('certificate_evaluation_failed'));
    log.mockRestore();
  });
  it('no llama emisión si falta alguno de los requisitos', async () => {
    const h = harness();
    h.rpc.mockResolvedValue({ data: { eligible: false }, error: null });
    expect(await h.service.tryIssueCertificate(id)).toBeNull();
    expect(h.rpc).toHaveBeenCalledTimes(1);
  });
  it('el servicio solicita una sola fila a la RPC y conserva la idempotencia', async () => {
    const h = harness();
    const issued = createChain({ data: row, error: null });
    h.rpc.mockImplementation((name: string) =>
      name === 'certificate_eligibility_v1'
        ? Promise.resolve({ data: { eligible: true }, error: null })
        : issued,
    );
    const [a, b] = await Promise.all([
      h.service.tryIssueCertificate(id),
      h.service.tryIssueCertificate(id),
    ]);
    expect(a?.id).toBe(id);
    expect(a?.id).toBe(b?.id);
    expect(issued.single).toHaveBeenCalledTimes(2);
  });
});
