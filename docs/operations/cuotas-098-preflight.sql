-- SOLO LECTURA. Ejecutar manualmente antes de 098.
select to_regclass('public.payment_receipts') is not null as con_097,
 to_regprocedure('private.cash_invoice_v2()') is not null as con_081,
 to_regprocedure('public.claim_payment_reconciliation()') is not null as con_072,
 to_regclass('public.payment_installments') is null as tabla_libre;
-- Los cuatro resultados deben ser true.
-- Matrículas que recibirán una cuota pagada con su abono actual.
select count(*) as cuotas_de_apertura from public.enrollments where coalesce(monto_abonado,0) > 0;
-- Matrículas con saldo: el administrador deberá definir sus cuotas.
select count(*) as matriculas_con_saldo from public.enrollments
where status::text in ('activo','pendiente_cohorte') and monto_total > monto_abonado;
-- Pagos sin resolver: revisar antes de aplicar.
select estado, count(*) from public.payments where estado in ('pendiente','revision') group by estado;
