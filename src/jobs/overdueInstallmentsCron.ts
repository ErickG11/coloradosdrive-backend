import cron from 'node-cron';
import { supabaseAdmin } from '../config/supabase';
import { logSafeError } from '../utils/safeLog';

// Aviso diario al administrador por cada cuota vencida (un aviso abierto por cuota).
export function startOverdueInstallmentsCron(): void {
  cron.schedule(
    '15 8 * * *',
    () => {
      void Promise.resolve(supabaseAdmin.rpc('notify_overdue_installments'))
        .then(({ error }) => {
          if (error) logSafeError('overdue_installments_failed', error);
        })
        .catch((error: unknown) => {
          logSafeError('overdue_installments_failed', error);
        });
    },
    { timezone: 'America/Guayaquil' },
  );
}
