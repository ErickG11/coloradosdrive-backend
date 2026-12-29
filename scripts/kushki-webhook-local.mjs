// Envía al backend LOCAL un webhook firmado con el secreto de .env, para probar
// repeticiones y firmas inválidas. No sustituye al webhook real de Kushki: firma
// igual que nuestro código, así que no valida el formato del proveedor.
//
// node --env-file=.env scripts/kushki-webhook-local.mjs \
//   --pago <uuid> --total <dólares> [--ticket <ticket>] [--rechazado] [--veces 2] [--firma-invalida]
import { createHmac } from 'node:crypto';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    pago: { type: 'string' },
    total: { type: 'string' },
    ticket: { type: 'string' },
    rechazado: { type: 'boolean', default: false },
    veces: { type: 'string', default: '1' },
    'firma-invalida': { type: 'boolean', default: false },
  },
});
const env = process.env;
const fail = (message) => {
  console.error(message);
  process.exit(1);
};
if (env.KUSHKI_ENVIRONMENT && env.KUSHKI_ENVIRONMENT !== 'uat') fail('Solo se permite en uat.');
if (env.NODE_ENV === 'production') fail('No se ejecuta en producción.');
if (!env.KUSHKI_WEBHOOK_SECRET || !env.KUSHKI_MERCHANT_ID)
  fail('Faltan KUSHKI_WEBHOOK_SECRET o KUSHKI_MERCHANT_ID en .env.');
const total = Number(values.total);
const veces = Number(values.veces);
if (!values.pago || !(total > 0) || !Number.isInteger(veces) || veces < 1 || veces > 5)
  fail('Uso: --pago <uuid> --total <dólares> [--ticket t] [--rechazado] [--veces 1-5]');
if (!values.rechazado && !values.ticket) fail('Una aprobación necesita --ticket.');

const body = JSON.stringify({
  transaction_type: 'SALE',
  transaction_status: values.rechazado ? 'DECLINED' : 'APPROVAL',
  ...(values.ticket ? { ticket_number: values.ticket } : {}),
  [values.rechazado ? 'request_amount' : 'approved_transaction_amount']: total,
  amount: { subtotalIva0: total, currency: 'USD' },
  metadata: { drivePaymentId: values.pago },
});
const time = String(Date.now());
const signature = values['firma-invalida']
  ? '0'.repeat(64)
  : createHmac('sha256', env.KUSHKI_WEBHOOK_SECRET).update(`${body}.${time}`).digest('hex');
// Destino fijo: este script nunca puede apuntar a un servidor desplegado.
const url = `http://127.0.0.1:${Number(env.PORT) || 3000}/webhooks/kushki`;
for (let i = 1; i <= veces; i += 1) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Kushki-Key': env.KUSHKI_MERCHANT_ID,
      'X-Kushki-Id': time,
      'X-Kushki-Signature': signature,
    },
    body,
  });
  console.log(`Envío ${i}: HTTP ${response.status}`);
}
