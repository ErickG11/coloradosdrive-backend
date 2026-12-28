import { createHmac } from 'node:crypto';
import { loadPaymentConfig } from '../../src/config/paymentConfig';
import { verifyKushkiWebhook } from '../../src/services/payments/kushkiWebhook';

const config = loadPaymentConfig({
  PAYMENT_PROVIDER: 'kushki',
  KUSHKI_PUBLIC_KEY: 'publica',
  KUSHKI_PRIVATE_KEY: 'privada',
  KUSHKI_WEBHOOK_SECRET: 'secreto-de-prueba',
  KUSHKI_MERCHANT_ID: 'comercio-de-prueba',
});
const body = {
  transaction_type: 'SALE',
  transaction_status: 'APPROVAL',
  ticket_number: 't-1',
  approved_transaction_amount: 115,
  amount: { subtotalIva0: 115, currency: 'USD' },
};
const signed = (payload: unknown, time = String(Date.now())) => ({
  key: 'comercio-de-prueba',
  id: time,
  signature: createHmac('sha256', 'secreto-de-prueba')
    .update(`${JSON.stringify(payload)}.${time}`)
    .digest('hex'),
});

beforeEach(() => jest.spyOn(console, 'error').mockImplementation(() => undefined));
afterEach(() => jest.restoreAllMocks());

it('acepta un aviso firmado y convierte el importe a centavos', () => {
  expect(verifyKushkiWebhook(config, signed(body), body)).toMatchObject({
    result: 'aprobado',
    total: 11500,
    reference: 't-1',
  });
});

it('el mismo aviso repetido produce la misma clave de evento y el mismo hash', () => {
  const headers = signed(body);
  const first = verifyKushkiWebhook(config, headers, body);
  const second = verifyKushkiWebhook(config, headers, body);
  expect(second.event).toBe(first.event);
  expect(second.hash).toBe(first.hash);
});

it.each([
  ['firma', { ...signed(body), signature: '0'.repeat(64) }, body],
  ['firma', signed(body), { ...body, approved_transaction_amount: 1 }],
  ['comercio', { ...signed(body), key: 'otro' }, body],
  ['hora', signed(body, String(Date.now() - 4 * 3_600_000)), body],
  ['cabeceras', { key: 'comercio-de-prueba' }, body],
])('rechaza por %s sin registrar datos', (motivo, headers, payload) => {
  expect(() => verifyKushkiWebhook(config, headers, payload)).toThrow('Firma de pago inválida.');
  expect(jest.mocked(console.error).mock.calls).toEqual([
    [JSON.stringify({ event: `kushki_webhook_rechazado_${motivo}` })],
  ]);
});
