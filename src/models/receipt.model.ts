export interface ReceiptRow extends Record<string, unknown> {
  id: string;
  numero: number;
  payment_id: string | null;
  student_id: string | null;
  enrollment_id: string | null;
  monto_centavos: number;
  moneda: 'USD';
  concepto: string;
  metodo: 'simulado' | 'manual' | 'kushki';
  emitido_at: string;
}
export interface Receipt {
  id: string;
  numero: string;
  montoCentavos: number;
  moneda: 'USD';
  concepto: string;
  metodo: ReceiptRow['metodo'];
  fecha: string;
}
