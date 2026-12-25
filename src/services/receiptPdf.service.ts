import { resolve } from 'node:path';
import PDFDocument from 'pdfkit';
import type { Receipt } from '../models/receipt.model';

const BRAND_RED = '#c62828';
const DARK_GRAY = '#18202b';
const SECONDARY_GRAY = '#566171';
const LOGO_PATH = resolve(__dirname, '../../assets/logo-certificado.png');
const DATE = new Intl.DateTimeFormat('es-EC', {
  dateStyle: 'long',
  timeStyle: 'short',
  timeZone: 'America/Guayaquil',
});
const METHODS: Record<Receipt['metodo'], string> = {
  manual: 'Efectivo en la escuela',
  kushki: 'Tarjeta (Kushki)',
  simulado: 'Pago simulado (sin valor real)',
};

// A5 en memoria; no se guarda ningún archivo.
export async function receiptPdf(receipt: Receipt, student: string): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'A5',
    margin: 40,
    info: { Title: `Comprobante de pago ${receipt.numero}` },
  });
  const chunks: Buffer[] = [];
  const completed = new Promise<Buffer>((done, fail) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => {
      done(Buffer.concat(chunks));
    });
    doc.on('error', fail);
  });
  const width = doc.page.width - 80;

  doc.image(LOGO_PATH, 40, 36, { fit: [130, 46] });
  doc.font('Helvetica-Bold').fontSize(9).fillColor(DARK_GRAY);
  doc.text('ESCUELA TÉCNICA DE CONDUCCIÓN COLORADOS DRIVE CÍA. LTDA.', 40, 92, { width });
  doc.font('Helvetica').fillColor(SECONDARY_GRAY);
  doc.text('Santo Domingo de los Tsáchilas, Ecuador', { width });
  doc.moveDown(1.5);
  doc.font('Helvetica-Bold').fontSize(18).fillColor(BRAND_RED).text('COMPROBANTE DE PAGO');
  doc.fontSize(12).fillColor(DARK_GRAY).text(`N.º ${receipt.numero}`);
  doc.moveDown();

  const rows: [string, string][] = [
    ['Fecha', DATE.format(new Date(receipt.fecha))],
    ['Alumno', student],
    ['Concepto', receipt.concepto],
    ['Forma de pago', METHODS[receipt.metodo]],
    ['Impuesto', `IVA ${String(receipt.ivaTarifa ?? 0)}%${receipt.ivaTarifa ? ' incluido' : ''}`],
    ...(receipt.diferido
      ? [
          [
            'Diferido',
            `${String(receipt.diferido.meses)} meses · ${receipt.diferido.nombre}` +
              (receipt.diferido.gracia
                ? ` · ${String(receipt.diferido.gracia)} meses de gracia`
                : ''),
          ] as [string, string],
        ]
      : []),
  ];
  for (const [label, value] of rows) {
    doc.font('Helvetica').fontSize(9).fillColor(SECONDARY_GRAY).text(label);
    doc.fontSize(11).fillColor(DARK_GRAY).text(value, { width });
    doc.moveDown(0.6);
  }
  doc.moveDown(0.5);
  doc.font('Helvetica').fontSize(9).fillColor(SECONDARY_GRAY).text('Monto');
  doc.font('Helvetica-Bold').fontSize(22).fillColor(DARK_GRAY);
  doc.text(`${receipt.moneda} ${(receipt.montoCentavos / 100).toFixed(2)}`);
  doc.moveDown(2);
  doc.font('Helvetica').fontSize(8).fillColor(SECONDARY_GRAY);
  doc.text('Este comprobante no es una factura ni un documento tributario.', { width });
  doc.end();
  return completed;
}
