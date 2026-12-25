import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../config/database.types';
import type { Receipt, ReceiptRow } from '../models/receipt.model';
import { AppError } from '../utils/AppError';

const unavailable = (): AppError => new AppError('No se pudieron consultar los comprobantes', 503);

export const receiptNumber = (numero: number): string => `CP-${String(numero).padStart(6, '0')}`;

export function receiptView(r: ReceiptRow): Receipt {
  return {
    id: r.id,
    numero: receiptNumber(r.numero),
    montoCentavos: r.monto_centavos,
    moneda: r.moneda,
    concepto: r.concepto,
    metodo: r.metodo,
    fecha: r.emitido_at,
  };
}

// La base crea los comprobantes al confirmar el pago; aquí solo se consultan.
export class ReceiptService {
  constructor(private readonly db: SupabaseClient<Database>) {}

  async list(studentId: string): Promise<Receipt[]> {
    const r = await this.db
      .from('payment_receipts')
      .select()
      .eq('student_id', studentId)
      .order('numero', { ascending: false })
      .limit(100);
    if (r.error) throw unavailable();
    return r.data.map(receiptView);
  }

  // Con studentId, un comprobante ajeno responde igual que uno inexistente.
  async document(id: string, studentId?: string): Promise<{ receipt: Receipt; student: string }> {
    const query = this.db.from('payment_receipts').select().eq('id', id);
    if (studentId) query.eq('student_id', studentId);
    const r = await query.maybeSingle();
    if (r.error) throw unavailable();
    if (!r.data?.student_id) throw new AppError('Comprobante no encontrado', 404);
    const user = await this.db
      .from('users')
      .select('nombre_completo')
      .eq('id', r.data.student_id)
      .maybeSingle();
    if (user.error || !user.data) throw unavailable();
    const receipt = receiptView(r.data);
    if (r.data.payment_id) {
      // '*' tolera que 098 aún no esté aplicada.
      const p = await this.db.from('payments').select().eq('id', r.data.payment_id).maybeSingle();
      if (p.error) throw unavailable();
      if (p.data?.iva_tarifa) receipt.ivaTarifa = p.data.iva_tarifa;
      if (p.data?.diferido_meses)
        receipt.diferido = {
          meses: p.data.diferido_meses,
          gracia: p.data.diferido_gracia ?? 0,
          nombre: p.data.diferido_nombre ?? 'Diferido',
        };
    }
    return { receipt, student: user.data.nombre_completo };
  }
}
