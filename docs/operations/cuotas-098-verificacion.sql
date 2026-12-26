-- SOLO LECTURA. Ejecutar después de 098.
select relname, relrowsecurity from pg_class where relname like 'payment_installment%' and relkind='r'; -- tres filas, true
select r, t, has_table_privilege(r, 'public.'||t, 'SELECT') as lectura
from unnest(array['anon','authenticated','service_role']) r,
 unnest(array['payment_installments','payment_installment_allocations','payment_installment_events']) t; -- solo service_role
select tgname from pg_trigger where tgname in
 ('enrollments_installments','payments_installment_link','payment_receipts_notice'); -- tres filas
-- Matrículas cuyo abono no está repartido en cuotas: debe devolver cero filas.
select e.id from public.enrollments e
left join public.payment_installments i on i.enrollment_id=e.id and i.anulada_at is null
group by e.id, e.monto_abonado
having round(coalesce(e.monto_abonado,0)*100) <> coalesce(sum(i.abonado_centavos),0);
-- Comprobantes anteriores que se enviarían por correo: debe ser 0 justo después de aplicar.
select count(*) from public.payment_receipts where correo_pendiente;
