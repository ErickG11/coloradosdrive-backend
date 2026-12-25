import type { PaymentConfig } from '../../config/paymentConfig';
import { AppError } from '../../utils/AppError';
import { logSafeError } from '../../utils/safeLog';
import { kushkiBaseUrl } from './kushkiApi';

export interface DeferredOption {
  tipo: string;
  nombre: string;
  meses: number[];
  gracia: number[];
}
export interface DeferredChoice {
  tipo: string;
  meses: number;
  gracia: number;
}

const integers = (value: unknown, min: number, max: number): number[] =>
  Array.isArray(value)
    ? [...new Set(value.map(Number))].filter((n) => Number.isInteger(n) && n >= min && n <= max)
    : [];

/** Solo se ofrece lo que Kushki devuelve; una forma desconocida se descarta. */
export function parseDeferredOptions(body: unknown): DeferredOption[] {
  const raw =
    body && typeof body === 'object' && !Array.isArray(body) && 'options' in body
      ? body.options
      : body;
  const list: unknown[] = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const o = item as Record<string, unknown>;
    const code = o.type ?? o.creditType;
    const tipo = typeof code === 'string' || typeof code === 'number' ? String(code) : '';
    const meses = integers(o.months, 1, 48);
    if (!/^\d{1,3}$/.test(tipo) || !meses.length) return [];
    const nombre = typeof o.name === 'string' ? o.name.slice(0, 80) : `Diferido ${tipo}`;
    return [{ tipo, nombre, meses, gracia: integers(o.monthsOfGrace, 0, 12) }];
  });
}

export async function deferredOptions(
  config: PaymentConfig,
  bin: string,
): Promise<DeferredOption[]> {
  if (config.PAYMENT_PROVIDER !== 'kushki') return [];
  try {
    const response = await fetch(`${kushkiBaseUrl(config)}/card/v1/deferred/${bin}`, {
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
      headers: { 'Public-Merchant-Id': config.KUSHKI_PUBLIC_KEY },
    });
    if (!response.ok) throw new Error(`estado ${String(response.status)}`);
    return parseDeferredOptions(await response.json());
  } catch (error) {
    logSafeError('kushki_deferred_unavailable', error);
    throw new AppError(
      'No pudimos consultar las opciones de diferido. Puedes pagar en un solo pago.',
      503,
      { code: 'DIFERIDO_NO_DISPONIBLE' },
    );
  }
}

export function matchDeferred(
  options: DeferredOption[],
  choice: DeferredChoice,
): DeferredChoice & { nombre: string } {
  const option = options.find(
    (o) =>
      o.tipo === choice.tipo &&
      o.meses.includes(choice.meses) &&
      (choice.gracia === 0 || o.gracia.includes(choice.gracia)),
  );
  if (!option)
    throw new AppError('Esa opción de diferido no está disponible para tu tarjeta.', 400, {
      code: 'DIFERIDO_NO_VALIDO',
    });
  return { ...choice, nombre: option.nombre };
}
