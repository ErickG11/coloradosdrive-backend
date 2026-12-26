import type { PaymentConfig } from '../../config/paymentConfig';

export function kushkiBaseUrl(config: PaymentConfig): string {
  return config.KUSHKI_ENVIRONMENT === 'uat'
    ? 'https://api-uat.kushkipagos.com'
    : 'https://api.kushkipagos.com';
}
