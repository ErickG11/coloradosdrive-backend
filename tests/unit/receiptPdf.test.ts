import { inflateSync } from 'node:zlib';
import { receiptPdf } from '../../src/services/receiptPdf.service';

jest.setTimeout(20_000);

function text(pdf: Buffer): string {
  const source = pdf.toString('latin1');
  const contents = /\/Contents (\d+) 0 R/.exec(source)?.[1];
  const object = new RegExp(
    `^${String(contents)} 0 obj\\n<<\\n/Length (\\d+)[^>]*>>\\nstream\\n`,
    'm',
  ).exec(source);
  if (!object) throw new Error('El PDF no contiene la página');
  const start = object.index + object[0].length;
  const page = inflateSync(pdf.subarray(start, start + Number(object[1]))).toString('latin1');
  return [...page.matchAll(/\[([^\n]+)\] TJ/g)]
    .map(([, line]) =>
      [...line.matchAll(/<([0-9a-f]+)>/g)]
        .map(([, hex]) => Buffer.from(hex, 'hex').toString('latin1'))
        .join(''),
    )
    .join(' ');
}

it('incluye número, monto, concepto, fecha local y aviso de que no es factura', async () => {
  const pdf = await receiptPdf(
    {
      id: 'r',
      numero: 'CP-000007',
      montoCentavos: 18050,
      moneda: 'USD',
      concepto: 'Pago de matrícula',
      metodo: 'manual',
      fecha: '2026-12-24T02:00:00Z',
    },
    'María José del Río',
  );
  expect(pdf.toString('latin1').match(/\/Type \/Page\b/g)).toHaveLength(1);
  const content = text(pdf);
  for (const expected of [
    'CP-000007',
    'USD 180.50',
    'Pago de matrícula',
    '23 de diciembre de 2026',
    'María José del Río',
    'Efectivo en la escuela',
    'no es una factura',
  ])
    expect(content).toContain(expected);
});
