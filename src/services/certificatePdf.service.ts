import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import type { CertificateRow } from '../models/certificate.model';
import { AppError } from '../utils/AppError';

// Produce un A4 horizontal en memoria; no persiste archivos en Storage.
export async function certificatePdf(c: CertificateRow, baseUrl: string): Promise<Buffer> {
  let url: URL;
  try {
    url = new URL(baseUrl);
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw new Error('URL inválida');
    url = new URL(`${url.toString().replace(/\/$/, '')}/verificar/${c.verification_code}`);
  } catch {
    throw new AppError('Configura FRONTEND_PUBLIC_URL para generar el certificado', 503);
  }
  const qr = await QRCode.toBuffer(url.toString(), {
    width: 360,
    margin: 2,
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
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  doc
    .rect(20, 20, doc.page.width - 40, doc.page.height - 40)
    .lineWidth(3)
    .stroke('#B91C1C');
  doc
    .fillColor('#B91C1C')
    .font('Helvetica-Bold')
    .fontSize(26)
    .text('COLORADOSDRIVE', 60, 58, { align: 'center', width: 722 });
  doc.fontSize(22).text('Certificado de graduación', 60, 110, { align: 'center', width: 722 });
  doc
    .fillColor('#333333')
    .font('Helvetica')
    .fontSize(14)
    .text('Se certifica que', 60, 165, { align: 'center', width: 722 });
  // Ajusta nombres extensos antes de imprimir para conservar el espacio del QR.
  let fontSize = 29;
  doc.font('Helvetica-Bold').fontSize(fontSize);
  while (doc.widthOfString(c.full_name) > 700 && fontSize > 14) doc.fontSize(--fontSize);
  doc.text(c.full_name, 70, 200, { align: 'center', width: 702, height: 68, ellipsis: true });
  doc
    .font('Helvetica')
    .fontSize(17)
    .text(`Ha completado el curso de conducción tipo ${c.course_type}`, 65, 276, {
      align: 'center',
      width: 712,
    });
  const date = c.graduation_date.split('-').reverse().join('/');
  doc.fontSize(14).text(`Fecha de graduación: ${date}`, 65, 313, { align: 'center', width: 712 });
  if (c.status === 'revocado')
    doc
      .fillColor('#B91C1C')
      .font('Helvetica-Bold')
      .text('REVOCADO', 65, 348, { align: 'center', width: 712 });
  doc.image(qr, 650, 378, { width: 125 });
  doc.fillColor('#333333').font('Helvetica').fontSize(11).text('Código de verificación', 65, 413);
  doc.font('Courier').fontSize(10).text(c.verification_code, 65, 435, { width: 540 });
  doc.font('Helvetica').fontSize(10).text('Escanea el QR para consultar su vigencia.', 65, 474);
  doc.end();
  return completed;
}
