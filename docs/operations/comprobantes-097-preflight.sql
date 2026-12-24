-- SOLO LECTURA. Ejecutar manualmente antes de 097.
select to_regclass('public.payment_receipts') is null as tabla_libre,
 to_regclass('public.payments') is not null as pagos_disponibles,
 to_regprocedure('private.enrollment_rule_enabled(text)') is not null as reglas_disponibles;
-- Los tres resultados deben ser true.
select count(*) as comprobantes_que_se_crearan from public.payments where estado = 'aprobado';
select enabled as facturacion_activa from public.enrollment_rule_flags where key = 'billing';
