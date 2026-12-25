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
  // Migración 098.
  correo_pendiente?: boolean;
  correo_intentos?: number;
}
export interface Receipt {
  id: string;
  numero: string;
  montoCentavos: number;
  moneda: 'USD';
  concepto: string;
  metodo: ReceiptRow['metodo'];
  fecha: string;
  ivaTarifa?: number;
  diferido?: { meses: number; gracia: number; nombre: string };
}
