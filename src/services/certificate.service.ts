import { randomBytes } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../config/database.types';
import type {
  CertificateRow,
  CertificateEligibility,
  PublicCertificate,
  IdentityDocumentLabel,
} from '../models/certificate.model';
import { AppError } from '../utils/AppError';
import { logSafeError } from '../utils/safeLog';

// Código de 256 bits, sin identificadores del alumno ni secuencias predecibles.
export const newVerificationCode = (): string => randomBytes(32).toString('base64url');
export const validVerificationCode = (code: string): boolean => /^[A-Za-z0-9_-]{43}$/.test(code);
export const certificateNotFound = (): AppError => new AppError('Certificado no encontrado', 404);
function check(error: { code?: string } | null): void {
  if (!error) return;
  if (error.code === 'CE404') throw certificateNotFound();
  if (error.code === 'CE400')
    throw new AppError('El motivo debe tener entre 10 y 500 caracteres', 400);
  if (error.code === 'CE403') throw new AppError('Acceso denegado', 403);
  if (error.code === 'CE409' || error.code === '23505')
    throw new AppError('El certificado ya fue regenerado', 409);
  throw new AppError('No se pudo consultar el certificado', 503);
}

// La RPC conserva certificado, auditoría y aviso con correo pendiente en una transacción.
export class CertificateService {
  constructor(private readonly db: SupabaseClient<Database>) {}

  async eligibility(enrollmentId: string): Promise<CertificateEligibility> {
    const r = await this.db.rpc('certificate_eligibility_v1', { p_enrollment: enrollmentId });
    check(r.error);
    if (!r.data) throw certificateNotFound();
    return r.data;
  }
  async tryIssueCertificate(enrollmentId: string, actor?: string): Promise<CertificateRow | null> {
    if (!(await this.eligibility(enrollmentId)).eligible) return null;
    const r = await this.db
      .rpc('issue_certificate_v1', {
        p_enrollment: enrollmentId,
        p_code: newVerificationCode(),
        p_actor: actor ?? null,
        p_from: null,
      })
      .single<CertificateRow>();
    check(r.error);
    return r.data?.id ? r.data : null;
  }
  async mine(
    studentId: string,
  ): Promise<{ eligibility: CertificateEligibility; certificate: CertificateRow | null }[]> {
    const e = await this.db
      .from('enrollments')
      .select('id')
      .eq('student_id', studentId)
      .order('created_at');
    check(e.error);
    return Promise.all(
      (e.data ?? []).map(async ({ id }) => {
        // El más reciente: el vigente o, si no queda ninguno, el último revocado.
        const c = await this.db
          .from('certificates')
          .select()
          .eq('enrollment_id', id)
          .order('issued_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        check(c.error);
        // El alumno ve que fue revocado, pero no el motivo ni quién lo revocó.
        const certificate = c.data && { ...c.data, revoked_by: null, revoke_reason: null };
        return { eligibility: await this.eligibility(id), certificate };
      }),
    );
  }
  async get(id: string, studentId?: string): Promise<CertificateRow> {
    const q = this.db.from('certificates').select().eq('id', id);
    if (studentId) q.eq('student_id', studentId).eq('status', 'vigente');
    const r = await q.maybeSingle();
    check(r.error);
    if (!r.data) throw certificateNotFound();
    return r.data;
  }
  // La cédula solo va en el PDF; no se guarda en el certificado ni se publica.
  async identityDocument(studentId: string): Promise<IdentityDocumentLabel | null> {
    const r = await this.db
      .from('users')
      .select('identity_document_type,identity_document_number,cedula')
      .eq('id', studentId)
      .maybeSingle();
    check(r.error);
    const number = r.data?.identity_document_number ?? r.data?.cedula;
    if (!number) return null;
    return { type: r.data?.identity_document_type ?? 'cedula', number };
  }
  async publicVerification(code: string): Promise<PublicCertificate> {
    // Mal formato y ausente comparten exactamente la misma respuesta HTTP.
    if (!validVerificationCode(code)) throw certificateNotFound();
    const r = await this.db
      .from('certificates')
      .select('status,full_name,course_type,graduation_date')
      .eq('verification_code', code)
      .maybeSingle();
    check(r.error);
    if (!r.data) throw certificateNotFound();
    if (r.data.status === 'revocado') return { estado: 'revocado' };
    return {
      estado: 'válido',
      nombre: r.data.full_name,
      tipoCurso: r.data.course_type,
      fechaGraduacion: r.data.graduation_date,
    };
  }
  async list(filters: {
    status?: 'vigente' | 'revocado';
    courseType?: 'A' | 'B';
    q?: string;
    page: number;
    pageSize: number;
  }): Promise<{ items: CertificateRow[]; total: number; page: number; pageSize: number }> {
    const q = this.db.from('certificates').select('*', { count: 'exact' });
    if (filters.status) q.eq('status', filters.status);
    if (filters.courseType) q.eq('course_type', filters.courseType);
    // Escapa los comodines para que la búsqueda sea literal y no amplíe sus resultados.
    if (filters.q) q.ilike('full_name', `%${filters.q.replace(/[\\%_]/g, '\\$&')}%`);
    const start = (filters.page - 1) * filters.pageSize;
    const r = await q
      .order('issued_at', { ascending: false })
      .order('id')
      .range(start, start + filters.pageSize - 1);
    check(r.error);
    return {
      items: r.data ?? [],
      total: r.count ?? 0,
      page: filters.page,
      pageSize: filters.pageSize,
    };
  }
  async revoke(id: string, actor: string, reason: string): Promise<CertificateRow> {
    if (typeof reason !== 'string' || reason.trim().length < 10 || reason.trim().length > 500)
      throw new AppError('El motivo debe tener entre 10 y 500 caracteres', 400);
    const r = await this.db
      .rpc('revoke_certificate_v1', { p_id: id, p_actor: actor, p_reason: reason.trim() })
      .single<CertificateRow>();
    check(r.error);
    if (!r.data) throw certificateNotFound();
    return r.data;
  }
  async regenerate(id: string, actor: string): Promise<CertificateRow> {
    const old = await this.get(id);
    const r = await this.db
      .rpc('issue_certificate_v1', {
        p_enrollment: old.enrollment_id,
        p_actor: actor,
        p_from: id,
        p_code: newVerificationCode(),
      })
      .single<CertificateRow>();
    check(r.error);
    if (!r.data?.id) throw new AppError('La matrícula aún no cumple los tres requisitos', 409);
    return r.data;
  }
  async recordAdminDownload(id: string, actor: string): Promise<void> {
    const r = await this.db.from('certificate_events').insert({
      certificate_id: id,
      action: 'descargado_admin',
      actor_id: actor,
      actor_role: 'admin',
    });
    check(r.error);
  }
}

// Los eventos originales siempre conservan su éxito aunque falle la evaluación adicional.
export async function evaluateEnrollmentCertificateSafely(
  db: SupabaseClient<Database>,
  enrollmentId: string,
): Promise<void> {
  try {
    await new CertificateService(db).tryIssueCertificate(enrollmentId);
  } catch (error) {
    logSafeError('certificate_evaluation_failed', error);
  }
}
export async function evaluateStudentCertificatesSafely(
  db: SupabaseClient<Database>,
  studentId: string,
): Promise<void> {
  try {
    const r = await db.from('enrollments').select('id').eq('student_id', studentId);
    if (r.error) throw r.error;
    for (const e of r.data) {
      await evaluateEnrollmentCertificateSafely(db, e.id);
    }
  } catch (error) {
    logSafeError('certificate_evaluation_failed', error);
  }
}

// Webhooks y conciliación parten del pago; toda la consulta adicional queda protegida.
export async function evaluatePaymentCertificatesSafely(
  db: SupabaseClient<Database>,
  paymentId: string,
): Promise<void> {
  try {
    const r = await db
      .from('payments')
      .select('student_id,estado')
      .eq('id', paymentId)
      .maybeSingle();
    if (r.error) throw r.error;
    if (r.data?.estado === 'aprobado' && r.data.student_id)
      await evaluateStudentCertificatesSafely(db, r.data.student_id);
  } catch (error) {
    logSafeError('certificate_payment_lookup_failed', error);
  }
}
