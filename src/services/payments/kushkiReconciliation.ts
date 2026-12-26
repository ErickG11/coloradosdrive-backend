import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../config/database.types';
import type { PaymentConfig } from '../../config/paymentConfig';
import { logSafeError } from '../../utils/safeLog';
import { kushkiBaseUrl } from './kushkiApi';
import type { ReconciliationPort, ReconciliationResult } from './reconciliationPort';

const stamp = (date: Date): string => date.toISOString().slice(0, 19);

/**
 * Consulta de Analytics de Kushki. Solo informa: nunca confirma, rechaza ni cambia saldos;
 * el único que confirma es el webhook firmado. Requiere que Kushki habilite Analytics.
 */
export class KushkiAnalyticsReconciliation implements ReconciliationPort {
  constructor(
    private readonly config: PaymentConfig,
    private readonly db: SupabaseClient<Database>,
  ) {}
  async status(input: {
    paymentId: string;
    reference: string | null;
  }): Promise<ReconciliationResult> {
    const { reference, paymentId } = input;
    if (!reference || reference.startsWith('kushki-rechazado:')) return 'INCIERTO';
    try {
      const payment = await this.db
        .from('payments')
        .select('created_at')
        .eq('id', paymentId)
        .single();
      if (payment.error) return 'CONSULTA_FALLIDA';
      const query = new URLSearchParams({
        from: stamp(new Date(new Date(payment.data.created_at).getTime() - 3_600_000)),
        to: stamp(new Date()),
        ticket_number: reference,
      });
      const response = await fetch(
        `${kushkiBaseUrl(this.config)}/analytics/v2/transactions-list?${query.toString()}`,
        {
          redirect: 'error',
          signal: AbortSignal.timeout(15_000),
          headers: { 'Private-Merchant-Id': this.config.KUSHKI_PRIVATE_KEY },
        },
      );
      if (!response.ok) {
        logSafeError('kushki_analytics_unavailable', { status: response.status });
        return 'CONSULTA_FALLIDA';
      }
      const body: unknown = await response.json();
      const rows: unknown[] =
        body && typeof body === 'object' && 'data' in body && Array.isArray(body.data)
          ? body.data
          : [];
      const definitive = rows.some((row) => {
        if (!row || typeof row !== 'object') return false;
        const r = row as Record<string, unknown>;
        return (
          r.ticket_number === reference &&
          r.transaction_type === 'SALE' &&
          (r.transaction_status === 'APPROVAL' || r.transaction_status === 'DECLINED')
        );
      });
      return definitive ? 'REQUIERE_WEBHOOK' : 'INCIERTO';
    } catch (error) {
      logSafeError('kushki_analytics_unavailable', error);
      return 'CONSULTA_FALLIDA';
    }
  }
}
