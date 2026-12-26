import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../config/database.types';
import type { PaymentConfig } from '../config/paymentConfig';
import type { InstallmentAccount, InstallmentState } from '../models/installment.model';
import { AppError } from '../utils/AppError';
import { throwStudentPaymentError } from '../utils/studentPaymentError';

const today = (): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Guayaquil' }).format(new Date());

export class InstallmentService {
  constructor(
    private readonly db: SupabaseClient<Database>,
    private readonly config: PaymentConfig,
  ) {}

  /** Estado de cuenta por matrícula del alumno: saldo, cuotas e historial. */
  async accounts(studentId: string): Promise<InstallmentAccount[]> {
    const enrollments = await this.db
      .from('enrollments')
      .select('id,course_type,monto_total,monto_abonado,status')
      .eq('student_id', studentId)
      .in('status', ['activo', 'pendiente_cohorte', 'finalizado']);
    if (enrollments.error) throwStudentPaymentError(enrollments.error);
    const ids = enrollments.data.map((e) => e.id);
    if (!ids.length) return [];
    const [installments, payments] = await Promise.all([
      this.db
        .from('payment_installments')
        .select()
        .in('enrollment_id', ids)
        .is('anulada_at', null)
        .order('vence_el')
        .order('numero'),
      this.db
        .from('payments')
        .select()
        .in('enrollment_id', ids)
        .order('created_at', { ascending: false })
        .limit(100),
    ]);
    if (installments.error || payments.error)
      throwStudentPaymentError(installments.error ?? payments.error);
    const now = today();
    return enrollments.data.map((e) => {
      const saldo =
        e.monto_total === null
          ? null
          : Math.round((Number(e.monto_total) - Number(e.monto_abonado)) * 100);
      const rows = installments.data.filter((i) => i.enrollment_id === e.id);
      const pending = rows.reduce((s, i) => s + i.monto_centavos - i.abonado_centavos, 0);
      return {
        enrollmentId: e.id,
        tipo: e.course_type,
        totalCentavos: e.monto_total === null ? null : Math.round(Number(e.monto_total) * 100),
        abonadoCentavos: Math.round(Number(e.monto_abonado) * 100),
        saldoCentavos: saldo,
        cronogramaVigente: saldo !== null && pending === saldo,
        recargoCentavos: this.config.PAYMENT_SURCHARGE_CENTS,
        ivaTarifa: this.config.PAYMENT_VAT_PERCENT,
        cuotas: rows.map((i, index) => {
          const pendiente = i.monto_centavos - i.abonado_centavos;
          const estado: InstallmentState =
            pendiente === 0 ? 'pagada' : i.vence_el < now ? 'vencida' : 'pendiente';
          return {
            id: i.id,
            numero: index + 1,
            montoCentavos: i.monto_centavos,
            abonadoCentavos: i.abonado_centavos,
            pendienteCentavos: pendiente,
            vence: i.vence_el,
            estado,
          };
        }),
        pagos: payments.data
          .filter((p) => p.enrollment_id === e.id)
          .map((p) => ({
            id: p.id,
            fecha: p.confirmed_at ?? p.created_at,
            totalCentavos: p.total_centavos,
            estado: p.estado,
            proveedor: p.proveedor,
            diferidoMeses: p.diferido_meses ?? null,
          })),
      };
    });
  }

  async define(
    actor: string,
    enrollmentId: string,
    cuotas: { montoCentavos: number; vence: string }[],
  ): Promise<void> {
    const r = await this.db.rpc('set_payment_installments', {
      p_actor: actor,
      p_enrollment: enrollmentId,
      p_items: cuotas.map((c) => ({ montoCentavos: c.montoCentavos, vence: c.vence })),
    });
    if (r.error) throwStudentPaymentError(r.error);
  }

  async begin(studentId: string, installmentId: string, attempt: string): Promise<string> {
    if (this.config.PAYMENT_PROVIDER === 'manual')
      throw new AppError('El pago en efectivo lo registra la escuela.', 409, {
        code: 'PAGO_EN_ESCUELA',
      });
    const r = await this.db.rpc('begin_installment_payment', {
      p_student: studentId,
      p_installment: installmentId,
      p_proveedor: this.config.PAYMENT_PROVIDER,
      p_attempt: attempt,
      p_recargo: this.config.PAYMENT_SURCHARGE_CENTS,
    });
    if (r.error) throwStudentPaymentError(r.error);
    return r.data.id;
  }
}
