-- MANUAL. Deja de emitir comprobantes; los ya emitidos se conservan.
begin;
set local lock_timeout = '5s';
drop trigger if exists payments_receipt_v1 on public.payments;
drop trigger if exists enrollments_receipt_v1 on public.enrollments;
drop function if exists private.payment_receipt_v1();
drop function if exists private.enrollment_receipt_v1();
drop function if exists private.receipt_concept_v1(uuid,text);
-- La tabla solo se retira si está vacía.
do $$ begin
 if not exists(select 1 from public.payment_receipts) then drop table public.payment_receipts; end if;
end $$;
commit;
