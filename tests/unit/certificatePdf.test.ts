import { inflateSync } from 'node:zlib';
import QRCode from 'qrcode';
import { certificatePdf } from '../../src/services/certificatePdf.service';
import type { CertificateRow } from '../../src/models/certificate.model';

// La codificación PNG del QR puede tardar más bajo la carga de la suite completa.
jest.setTimeout(20_000);

const BASE_URL = 'https://escuela.example.invalid';
const certificate: CertificateRow = {
  id: 'fixture',
  enrollment_id: 'e',
  student_id: 's',
  full_name: 'María José del Río',
  course_type: 'A',
  graduation_date: '2026-12-01',
  verification_code: 'a'.repeat(43),
  status: 'vigente',
  issued_at: '',
  revoked_at: null,
  revoked_by: null,
  revoke_reason: null,
  regenerated_from: null,
};

function pageText(pdf: Buffer): string {
  const source = pdf.toString('latin1');
  const contents = /\/Contents (\d+ 0) R/.exec(source)?.[1];
  if (contents === undefined)
    throw new Error('El PDF no contiene la referencia /Contents de la página');
  const object = new RegExp(
    `^${contents} obj\\n<<\\n/Length (\\d+)\\n/Filter /FlateDecode\\n>>\\nstream\\n`,
    'm',
  ).exec(source);
  if (!object) throw new Error('El PDF no contiene un flujo de página comprimido');
  const start = object.index + object[0].length;
  const page = inflateSync(pdf.subarray(start, start + Number(object[1]))).toString('latin1');

  // Las fuentes integradas guardan los glifos occidentales en WinAnsi.
  return [...page.matchAll(/\[([^\n]+)\] TJ/g)]
    .map(([, line]) =>
      [...line.matchAll(/<([0-9a-f]+)>/g)]
        .map(([, hex]) => Buffer.from(hex, 'hex').toString('latin1'))
        .join(''),
    )
    .join(' ');
}

it('genera una sola página A4 horizontal con texto y QR al verificador público', async () => {
  const qr = jest.spyOn(QRCode, 'toBuffer');
  try {
    const pdf = await certificatePdf(certificate, BASE_URL + '/');
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.length).toBeLessThan(300_000);
    const pdfSource = pdf.toString('latin1');
    expect(pdfSource).toContain('/MediaBox [0 0 841.89 595.28]');
    expect(pdfSource.match(/\/Type \/Page\b/g)).toHaveLength(1);
    expect(pdfSource).toMatch(
      /\/Subtype \/Image\s+\/BitsPerComponent 8\s+\/Width 520\s+\/Height 520/,
    );
    const text = pageText(pdf);
    expect(text).toContain(certificate.full_name);
    expect(text).toContain('Santo Domingo de los Tsáchilas, 1 de diciembre de 2026');
    expect(text).toContain('curso de conducción Tipo A');
    expect(text).toContain(certificate.verification_code);
    expect(text).toContain(BASE_URL + '/verificar');
    expect(text).not.toContain('REVOCADO');
    expect(qr).toHaveBeenCalledWith(
      `${BASE_URL}/verificar/${certificate.verification_code}`,
      expect.objectContaining({ margin: 4 }),
    );
  } finally {
    qr.mockRestore();
  }
});

it('muestra la cédula junto al nombre sin añadir páginas', async () => {
  const pdf = await certificatePdf(certificate, BASE_URL, {
    type: 'cedula',
    number: '1712345678',
  });
  expect(pdf.toString('latin1').match(/\/Type \/Page\b/g)).toHaveLength(1);
  expect(pageText(pdf)).toContain('Cédula de identidad N.º 1712345678');
});

it('muestra el nombre extenso completo y la marca semitransparente en un certificado revocado', async () => {
  const full_name = 'María Fernanda Peñaloza Dueñas de los Ángeles Muñoz Cañizares y Álvarez Núñez';
  const pdf = await certificatePdf({ ...certificate, full_name, status: 'revocado' }, BASE_URL);
  expect(pdf.toString('latin1').match(/\/Type \/Page\b/g)).toHaveLength(1);
  expect(pdf.toString('latin1')).toContain('/ca 0.24');
  const text = pageText(pdf);
  expect(text).toContain(full_name);
  expect(text).toContain('REVOCADO');
});

it.each([
  '',
  'javascript:alert(1)',
  'https://usuario:clave@example.invalid',
  'https://example.invalid/?x=1',
])('rechaza base pública inválida %s', async (url) => {
  await expect(certificatePdf(certificate, url)).rejects.toThrow('FRONTEND_PUBLIC_URL');
});
