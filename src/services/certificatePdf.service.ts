import { resolve } from 'node:path';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import type { CertificateRow, IdentityDocumentLabel } from '../models/certificate.model';
import { AppError } from '../utils/AppError';

const BRAND_RED = '#c62828';
const DARK_GRAY = '#18202b';
const SECONDARY_GRAY = '#566171';
const DOCUMENT_LABELS: Record<IdentityDocumentLabel['type'], string> = {
  cedula: 'Cédula de identidad',
  pasaporte: 'Pasaporte',
  otro: 'Documento de identidad',
};
const LOGO_PATH = resolve(__dirname, '../../assets/logo-certificado.png');
const LONG_DATE = new Intl.DateTimeFormat('es-EC', { dateStyle: 'long', timeZone: 'UTC' });

function centeredText(
  doc: PDFKit.PDFDocument,
  value: string,
  x: number,
  y: number,
  characterSpacing = 0,
): void {
  const width = doc.widthOfString(value, { characterSpacing });
  doc.text(value, x - width / 2, y, { lineBreak: false, characterSpacing });
}

function diamond(doc: PDFKit.PDFDocument, x: number, y: number, radius: number): void {
  doc.polygon([x, y - radius], [x + radius, y], [x, y + radius], [x - radius, y]).fill(BRAND_RED);
}

function drawFrame(doc: PDFKit.PDFDocument): void {
  const { width, height } = doc.page;
  doc
    .lineWidth(3)
    .rect(20, 20, width - 40, height - 40)
    .stroke(BRAND_RED)
    .lineWidth(0.75)
    .rect(30, 30, width - 60, height - 60)
    .stroke(BRAND_RED);

  for (const [x, dx] of [
    [40, 1],
    [width - 40, -1],
  ]) {
    for (const [y, dy] of [
      [40, 1],
      [height - 40, -1],
    ]) {
      doc
        .moveTo(x, y + 20 * dy)
        .lineTo(x, y)
        .lineTo(x + 20 * dx, y)
        .stroke(BRAND_RED);
      diamond(doc, x + 7 * dx, y + 7 * dy, 3);
    }
  }
}

function drawName(doc: PDFKit.PDFDocument, name: string, center: number): void {
  const width = 650;
  doc.font('Times-Bold').fillColor(DARK_GRAY).fontSize(40);
  const measuredWidth = doc.widthOfString(name);
  const fittedSize = Math.min(40, (40 * width) / measuredWidth);
  let lines = [name];
  if (fittedSize < 29) {
    const splitPoints = [...name.matchAll(/\s+/g)];
    let bestWidth = measuredWidth;
    for (const { index, 0: space } of splitPoints) {
      const first = name.slice(0, index);
      const second = name.slice(index + space.length);
      const widestLine = Math.max(doc.widthOfString(first), doc.widthOfString(second));
      if (first && second && widestLine < bestWidth) {
        lines = [first, second];
        bestWidth = widestLine;
      }
    }
    doc.fontSize(Math.min(lines.length === 2 ? 29 : 40, (40 * width) / bestWidth));
  } else {
    doc.fontSize(fittedSize);
  }
  const lineHeight = doc.currentLineHeight();
  const lineAdvance = lineHeight + 4;
  const top = 305 - (lineHeight + (lines.length - 1) * lineAdvance) / 2;
  lines.forEach((line, index) => {
    centeredText(doc, line, center, top + index * lineAdvance);
  });
  const ruleWidth = Math.max(...lines.map((line) => doc.widthOfString(line))) + 20;
  doc
    .lineWidth(0.75)
    .moveTo(center - ruleWidth / 2, 337)
    .lineTo(center + ruleWidth / 2, 337)
    .stroke(BRAND_RED);
}

function drawSeal(doc: PDFKit.PDFDocument, x: number, y: number): void {
  doc.lineWidth(1.2).circle(x, y, 29).stroke(BRAND_RED);
  doc.lineWidth(0.75).circle(x, y, 24).stroke(BRAND_RED);
  const star = Array.from({ length: 10 }, (_, index): [number, number] => {
    const angle = (index * Math.PI) / 5 - Math.PI / 2;
    const radius = index % 2 === 0 ? 15 : 6.5;
    return [x + radius * Math.cos(angle), y + radius * Math.sin(angle)];
  });
  doc.polygon(...star).fill(BRAND_RED);
}

// Produce un A4 horizontal en memoria; no persiste archivos en Storage.
export async function certificatePdf(
  c: CertificateRow,
  baseUrl: string,
  identity: IdentityDocumentLabel | null = null,
): Promise<Buffer> {
  let verificationPage: string;
  let url: URL;
  try {
    const base = new URL(baseUrl);
    if (
      !['http:', 'https:'].includes(base.protocol) ||
      base.username ||
      base.password ||
      base.search ||
      base.hash
    )
      throw new Error('URL inválida');
    verificationPage = `${base.toString().replace(/\/$/, '')}/verificar`;
    url = new URL(`${verificationPage}/${c.verification_code}`);
  } catch {
    throw new AppError('Configura FRONTEND_PUBLIC_URL para generar el certificado', 503);
  }
  const qr = await QRCode.toBuffer(url.toString(), {
    width: 520,
    margin: 4,
    errorCorrectionLevel: 'M',
  });
  const doc = new PDFDocument({
    size: 'A4',
    layout: 'landscape',
    margin: 48,
    info: { Title: 'Certificado de graduación - ColoradosDrive' },
  });
  const chunks: Buffer[] = [];
  const completed = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => {
      resolve(Buffer.concat(chunks));
    });
    doc.on('error', reject);
  });

  const center = doc.page.width / 2;
  drawFrame(doc);
  doc.image(LOGO_PATH, center - 79, 56, { fit: [158, 57], align: 'center', valign: 'center' });
  doc.font('Helvetica-Bold').fontSize(10.5).fillColor(DARK_GRAY);
  centeredText(doc, 'ESCUELA TÉCNICA DE CONDUCCIÓN COLORADOS DRIVE CÍA. LTDA.', center, 129, 1.05);
  doc.font('Helvetica').fontSize(10.5).fillColor(SECONDARY_GRAY);
  centeredText(doc, 'Santo Domingo de los Tsáchilas, Ecuador', center, 149);

  doc.font('Times-Bold').fontSize(34).fillColor(BRAND_RED);
  centeredText(doc, 'CERTIFICADO DE GRADUACIÓN', center, 184, 1.65);
  doc
    .lineWidth(0.75)
    .moveTo(center - 84, 233)
    .lineTo(center - 11, 233)
    .moveTo(center + 11, 233)
    .lineTo(center + 84, 233)
    .stroke(BRAND_RED);
  diamond(doc, center, 233, 4);

  doc.font('Times-Italic').fontSize(16).fillColor(SECONDARY_GRAY);
  centeredText(doc, 'Se certifica que', center, 251);
  drawName(doc, c.full_name, center);
  if (identity) {
    doc.font('Helvetica').fontSize(11).fillColor(DARK_GRAY);
    centeredText(doc, `${DOCUMENT_LABELS[identity.type]} N.º ${identity.number}`, center, 343);
  }
  doc.font('Helvetica').fontSize(13).fillColor(DARK_GRAY);
  centeredText(
    doc,
    `ha aprobado satisfactoriamente el curso de conducción Tipo ${c.course_type}`,
    center,
    identity ? 361 : 352,
  );
  const date = LONG_DATE.format(new Date(`${c.graduation_date}T00:00:00Z`));
  doc.fontSize(11).fillColor(SECONDARY_GRAY);
  centeredText(doc, `Santo Domingo de los Tsáchilas, ${date}`, center, identity ? 383 : 378);

  const signatureX = center - 228;
  doc
    .lineWidth(0.75)
    .moveTo(signatureX - 76, 474)
    .lineTo(signatureX + 76, 474)
    .stroke(SECONDARY_GRAY);
  doc.font('Helvetica').fontSize(10).fillColor(DARK_GRAY);
  centeredText(doc, 'Dirección General', signatureX, 482);
  drawSeal(doc, center, 457);

  const qrX = center + 228;
  doc.image(qr, qrX - 65, 401, { width: 130 });
  doc.font('Helvetica').fontSize(9).fillColor(DARK_GRAY);
  centeredText(doc, 'Escanea para verificar', qrX, 536);

  doc.font('Helvetica').fontSize(8.5).fillColor(SECONDARY_GRAY);
  centeredText(doc, 'Código de verificación', center, 504);
  doc.font('Courier').fontSize(9.5).fillColor(DARK_GRAY);
  const charsPerLine = Math.floor(298 / doc.widthOfString('0'));
  const code = c.verification_code;
  const splitAt = code.length > charsPerLine ? Math.ceil(code.length / 2) : code.length;
  if (splitAt > charsPerLine) doc.fontSize((9.5 * charsPerLine) / splitAt);
  centeredText(doc, code.slice(0, splitAt), center, 518);
  if (splitAt < code.length) centeredText(doc, code.slice(splitAt), center, 530);
  doc.font('Helvetica').fontSize(8.5).fillColor(SECONDARY_GRAY);
  doc.fontSize(Math.min(8.5, (298 * 8.5) / doc.widthOfString(verificationPage)));
  centeredText(doc, verificationPage, center, splitAt < code.length ? 546 : 534);

  if (c.status === 'revocado') {
    const middle = doc.page.height / 2;
    doc
      .save()
      .rotate(-27, { origin: [center, middle] })
      .fillOpacity(0.24);
    doc.font('Helvetica-Bold').fontSize(105).fillColor(BRAND_RED);
    centeredText(doc, 'REVOCADO', center, middle - doc.currentLineHeight() / 2);
    doc.restore();
  }
  doc.end();
  return completed;
}
