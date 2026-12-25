import { loadPaymentConfig } from '../../src/config/paymentConfig';
import { matchDeferred, parseDeferredOptions } from '../../src/services/payments/kushkiDeferred';
import { KushkiPaymentProvider, vatBreakdown } from '../../src/services/payments/kushkiProvider';
import { KushkiAnalyticsReconciliation } from '../../src/services/payments/kushkiReconciliation';
import { receiptPdf } from '../../src/services/receiptPdf.service';
import type { StudentPayment } from '../../src/models/studentPayment.model';

const config = loadPaymentConfig({
  PAYMENT_PROVIDER: 'kushki',
  KUSHKI_PUBLIC_KEY: 'publica',
  KUSHKI_PRIVATE_KEY: 'privada',
  KUSHKI_WEBHOOK_SECRET: 'secreto',
  KUSHKI_MERCHANT_ID: 'comercio',
});
const payment = { id: 'p1', totalCentavos: 11500 } as StudentPayment;
const contact = { nombres: 'Ana', apellidos: 'Paz', correo: 'ana@example.test' };
const response = (body: unknown, ok = true) =>
  ({ ok, status: ok ? 200 : 500, json: () => Promise.resolve(body) }) as Response;
const sent = (spy: jest.SpyInstance) =>
  JSON.parse((spy.mock.calls[0] as [string, { body: string }])[1].body) as Record<string, unknown>;

afterEach(() => jest.restoreAllMocks());

it('IVA 0% por defecto y tarifa configurable incluida en el precio', () => {
  expect(config.PAYMENT_VAT_PERCENT).toBe(0);
  expect(config.KUSHKI_RECONCILIATION).toBe('off');
  expect(vatBreakdown(11500, 0)).toEqual({ baseCentavos: 11500, ivaCentavos: 0 });
  expect(vatBreakdown(11500, 15)).toEqual({ baseCentavos: 10000, ivaCentavos: 1500 });
  expect(() => loadPaymentConfig({ PAYMENT_VAT_PERCENT: '12.5' })).toThrow('PAYMENT_VAT_PERCENT');
});

it('envía el diferido validado y no inventa documento sin cédula', async () => {
  const spy = jest.spyOn(global, 'fetch').mockResolvedValue(response({ ticketNumber: 't1' }));
  await new KushkiPaymentProvider(config).charge(payment, {
    token: 'token',
    contact,
    diferido: { tipo: '003', meses: 6, gracia: 0 },
  });
  const body = sent(spy);
  expect(body.deferred).toEqual({ creditType: '003', months: 6, graceMonths: 0 });
  expect(body.amount).toMatchObject({ subtotalIva0: 115, subtotalIva: 0, iva: 0 });
  expect(body.contactDetails).not.toHaveProperty('documentType');
});

it('solo acepta opciones de diferido devueltas por Kushki', () => {
  const options = parseDeferredOptions([
    { type: '003', name: 'Sin intereses', months: ['3', '6'], monthsOfGrace: [] },
    { type: 'x', months: ['3'] },
  ]);
  expect(options).toEqual([{ tipo: '003', nombre: 'Sin intereses', meses: [3, 6], gracia: [] }]);
  expect(matchDeferred(options, { tipo: '003', meses: 6, gracia: 0 }).nombre).toBe('Sin intereses');
  expect(() => matchDeferred(options, { tipo: '003', meses: 12, gracia: 0 })).toThrow(
    'no está disponible',
  );
  expect(() => matchDeferred(options, { tipo: '003', meses: 3, gracia: 2 })).toThrow();
  expect(parseDeferredOptions({ options: {} })).toEqual([]);
});

it('la conciliación solo informa: aprobado pide webhook; sin ticket o error queda incierto', async () => {
  const query = {
    select: () => query,
    eq: () => query,
    single: () => Promise.resolve({ data: { created_at: '2026-12-01T00:00:00Z' }, error: null }),
  };
  const from = jest.fn(() => query);
  const port = new KushkiAnalyticsReconciliation(config, { from } as never);
  const spy = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
    response({
      data: [{ ticket_number: 't1', transaction_type: 'SALE', transaction_status: 'APPROVAL' }],
    }),
  );
  expect(await port.status({ paymentId: 'p1', reference: 't1' })).toBe('REQUIERE_WEBHOOK');
  spy.mockResolvedValueOnce(response({ data: [] }));
  expect(await port.status({ paymentId: 'p1', reference: 't1' })).toBe('INCIERTO');
  spy.mockResolvedValueOnce(response({}, false));
  expect(await port.status({ paymentId: 'p1', reference: 't1' })).toBe('CONSULTA_FALLIDA');
  expect(await port.status({ paymentId: 'p1', reference: null })).toBe('INCIERTO');
  expect(spy).toHaveBeenCalledTimes(3);
});

it('el comprobante con IVA y diferido genera un PDF', async () => {
  const pdf = await receiptPdf(
    {
      id: 'r',
      numero: 'CP-000001',
      montoCentavos: 100,
      moneda: 'USD',
      concepto: 'Abono',
      metodo: 'kushki',
      fecha: '2026-12-01T00:00:00Z',
      diferido: { meses: 6, gracia: 1, nombre: 'Sin intereses' },
    },
    'Ana Paz',
  );
  expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
});
