-- SOLO LECTURA. Ejecutar después de 097.
select relrowsecurity from pg_class where oid = 'public.payment_receipts'::regclass; -- true
select * from pg_policies where tablename = 'payment_receipts'; -- cero filas
select r, has_table_privilege(r, 'public.payment_receipts', 'SELECT') lectura,
 has_table_privilege(r, 'public.payment_receipts', 'INSERT') alta
from unnest(array['anon','authenticated','service_role']) r; -- solo service_role en true
select tgname from pg_trigger where tgname in ('payments_receipt_v1','enrollments_receipt_v1'); -- dos filas
-- Pagos aprobados sin comprobante: debe ser 0.
select count(*) from public.payments p where p.estado = 'aprobado'
 and not exists(select 1 from public.payment_receipts r where r.payment_id = p.id);
