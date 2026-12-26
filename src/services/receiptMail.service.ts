import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../config/database.types';
import { logSafeError } from '../utils/safeLog';
import type { EmailService } from './email.service';
import type { ReceiptService } from './receipt.service';
import type { Receipt } from '../models/receipt.model';

// Envío del comprobante PDF con reintentos (migración 098). Nunca afecta al cobro.
export class ReceiptMailService {
  constructor(
    private readonly db: SupabaseClient<Database>,
    private readonly email: EmailService,
    private readonly receipts: ReceiptService,
    private readonly renderPdf: (receipt: Receipt, student: string) => Promise<Buffer>,
  ) {}

  async deliverPayment(paymentId: string): Promise<void> {
    const r = await this.db
      .from('payment_receipts')
      .select('id')
      .eq('payment_id', paymentId)
      .maybeSingle();
    if (r.error) logSafeError('receipt_mail_lookup_failed', r.error);
    else if (r.data) await this.deliver(r.data.id);
  }

  async deliver(receiptId: string): Promise<boolean> {
    let claimed = false;
    try {
      const claim = await this.db.rpc('claim_receipt_email', { p_receipt: receiptId });
      if (claim.error) throw claim.error;
      if (!claim.data) return false;
      claimed = true;
      const row = await this.db
        .from('payment_receipts')
        .select('student_id')
        .eq('id', receiptId)
        .single();
      if (row.error || !row.data.student_id) throw new Error('recipient_unavailable');
      const user = await this.db.auth.admin.getUserById(row.data.student_id);
      if (user.error || !user.data.user.email) throw new Error('recipient_unavailable');
      const { receipt, student } = await this.receipts.document(receiptId);
      await this.email.sendReceiptEmail({
        to: user.data.user.email,
        nombreCompleto: student,
        numero: receipt.numero,
        pdf: await this.renderPdf(receipt, student),
      });
      await this.finish(receiptId, true);
      return true;
    } catch (error) {
      logSafeError('receipt_mail_failed', error);
      if (claimed) await this.finish(receiptId, false);
      return false;
    }
  }

  private async finish(receiptId: string, ok: boolean): Promise<void> {
    const r = await this.db.rpc('finish_receipt_email', { p_receipt: receiptId, p_ok: ok });
    if (r.error) logSafeError('receipt_mail_ack_failed', r.error);
  }

  async run(): Promise<number> {
    const result = await this.db
      .from('payment_receipts')
      .select('id')
      .eq('correo_pendiente', true)
      .lt('correo_intentos', 5)
      .order('emitido_at')
      .limit(20);
    // Antes de aplicar 098 las columnas no existen: no hay nada que enviar.
    if (result.error) {
      if (result.error.code === '42703') return 0;
      throw result.error;
    }
    let sent = 0;
    for (const row of result.data) if (await this.deliver(row.id)) sent++;
    return sent;
  }
}
