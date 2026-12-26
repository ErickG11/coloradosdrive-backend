import type { PaymentProviderName, PaymentState } from './studentPayment.model';

export type InstallmentState = 'pagada' | 'vencida' | 'pendiente';

export interface Installment {
  id: string;
  numero: number;
  montoCentavos: number;
  abonadoCentavos: number;
  pendienteCentavos: number;
  vence: string;
  estado: InstallmentState;
}
export interface InstallmentAccount {
  enrollmentId: string;
  tipo: 'A' | 'B' | null;
  totalCentavos: number | null;
  abonadoCentavos: number;
  saldoCentavos: number | null;
  cronogramaVigente: boolean;
  recargoCentavos: number;
  ivaTarifa: number;
  cuotas: Installment[];
  pagos: {
    id: string;
    fecha: string;
    totalCentavos: number;
    estado: PaymentState;
    proveedor: PaymentProviderName;
    diferidoMeses: number | null;
  }[];
}
