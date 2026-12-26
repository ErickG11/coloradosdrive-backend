import { observeJob } from '../services/enrollmentObservation.service';
import cron from 'node-cron';
import { env } from '../config/env';
import { KushkiAnalyticsReconciliation } from '../services/payments/kushkiReconciliation';
import { supabaseAdmin } from '../config/supabase';
import { PaymentReconciliationService } from '../services/paymentReconciliation.service';
import { UnavailableKushkiReconciliation } from '../services/payments/reconciliationPort';
import { logSafeError } from '../utils/safeLog';
export function startPaymentReconciliationCron(): void {
  const service = new PaymentReconciliationService(
    supabaseAdmin,
    env.PAYMENT_PROVIDER === 'kushki' && env.KUSHKI_RECONCILIATION === 'analytics'
      ? new KushkiAnalyticsReconciliation(env, supabaseAdmin)
      : new UnavailableKushkiReconciliation(),
  );
  let running = false;
  cron.schedule(
    '*/15 * * * *',
    () => {
      if (running) return;
      running = true;
      void observeJob('reconciliation', () => service.run())
        .catch((error: unknown) => {
          logSafeError('payment_reconciliation_failed', error);
        })
        .finally(() => {
          running = false;
        });
    },
    { timezone: 'America/Guayaquil' },
  );
}
