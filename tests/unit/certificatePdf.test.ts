import QRCode from 'qrcode';
import { certificatePdf } from '../../src/services/certificatePdf.service';
import type { CertificateRow } from '../../src/models/certificate.model';

// Comprueba el PDF real y el destino del QR sin llamar a servicios externos.
const c: CertificateRow = {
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
it('genera un A4 horizontal en memoria con QR al verificador público', async () => {
  const spy = jest.spyOn(QRCode, 'toBuffer');
  const result = await certificatePdf(c, 'https://escuela.example.invalid/');
  expect(result.subarray(0, 5).toString()).toBe('%PDF-');
  expect(result.toString('latin1')).toContain('/MediaBox [0 0 841.89 595.28]');
  expect(spy).toHaveBeenCalledWith(
    `https://escuela.example.invalid/verificar/${c.verification_code}`,
    expect.any(Object),
  );
  spy.mockRestore();
});
it.each([
  '',
  'javascript:alert(1)',
  'https://usuario:clave@example.invalid',
  'https://example.invalid/?x=1',
])('rechaza base pública inválida %s', async (url) => {
  await expect(certificatePdf(c, url)).rejects.toThrow('FRONTEND_PUBLIC_URL');
});
