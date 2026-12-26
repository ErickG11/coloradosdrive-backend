-- MANUAL. Retira el pago en línea de cuotas y restaura las funciones anteriores a 098.
-- Conserva cuotas, asignaciones, auditoría y columnas: son historial financiero.
-- Desplegar antes el backend anterior. No ejecutar con pagos de cuota sin resolver.
begin;
set local lock_timeout = '5s';
do $$ begin
 if exists(select 1 from public.payments where concepto='cuota' and estado in ('pendiente','revision')) then
  raise exception 'Hay pagos de cuota sin resolver';
 end if;
end $$;
drop trigger if exists enrollments_installments on public.enrollments;
drop trigger if exists payments_installment_link on public.payments;
drop trigger if exists payment_receipts_notice on public.payment_receipts;
update public.payment_receipts set correo_pendiente=false;
alter table public.payment_receipts alter column correo_pendiente set default false;
create or replace function public.claim_payment_dispatch(p_id uuid) returns boolean language plpgsql security invoker set search_path='' as $$ begin
 if not exists(select 1 from public.payments p join public.student_schedule_reservations r on r.id=p.reservation_id where p.id=p_id and r.admission_rule_version='070') then return private.legacy072_claim_payment_dispatch(p_id);end if;
 return private.claim_dispatch_v2(p_id);
end $$;

create or replace function public.confirm_student_payment(p_id uuid,p_proveedor text,p_referencia text,p_resultado text,p_total bigint,p_moneda text,p_event text,p_hash text)
returns jsonb language plpgsql security invoker set search_path='' as $$ begin
 if not exists(select 1 from public.payments p join public.student_schedule_reservations r on r.id=p.reservation_id where p.id=p_id and r.admission_rule_version='070') then return private.legacy072_confirm_student_payment(p_id,p_proveedor,p_referencia,p_resultado,p_total,p_moneda,p_event,p_hash);end if;
 return private.confirm_payment_v2(p_id,p_proveedor,p_referencia,p_resultado,p_total,p_moneda,p_event,p_hash);
end $$;

create or replace function public.claim_payment_reconciliation() returns jsonb language plpgsql security invoker set search_path='' as $$
declare p public.payments;token uuid:=gen_random_uuid();cfg public.app_settings;begin
 if not private.enrollment_rule_enabled('payments') then return null;end if;
 select * into cfg from public.app_settings where id;
 select pay.* into p from public.payments pay join public.student_schedule_reservations r on r.id=pay.reservation_id
 where r.admission_rule_version='070' and pay.estado in ('pendiente','revision') and pay.proveedor='kushki'
 and pay.created_at>=clock_timestamp()-make_interval(hours=>cfg.conciliacion_ventana_horas)
 and coalesce(pay.reconciliation_next_at,pay.created_at+make_interval(mins=>cfg.conciliacion_intervalo_minutos))<=clock_timestamp()
 and(pay.reconciliation_lease_until is null or pay.reconciliation_lease_until<=clock_timestamp())
 order by pay.created_at,pay.id for update of pay skip locked limit 1;
 if not found then return null;end if;
 update public.payments set reconciliation_token=token,reconciliation_lease_until=clock_timestamp()+interval '2 minutes' where id=p.id;
 return jsonb_build_object('id',p.id,'token',token,'reference',p.referencia,'dispatched',p.dispatch_at is not null);
end $$;

create or replace function public.finish_payment_reconciliation(p_id uuid,p_token uuid,p_result text) returns boolean
language plpgsql security invoker set search_path='' as $$ declare p public.payments;mins integer;begin
 if p_result not in ('NO_OPERATIVA','CONSULTA_FALLIDA','INCIERTO','RESUELTO') then perform private.raise_cohort_error('PAGO_ENTRADA_INVALIDA');end if;
 select * into p from public.payments where id=p_id for update;
 if not found or p.reconciliation_token is distinct from p_token or p.reconciliation_lease_until<=clock_timestamp() then return false;end if;
 select conciliacion_intervalo_minutos into mins from public.app_settings where id;
 update public.payments set reconciliation_checked_at=clock_timestamp(),reconciliation_attempts=reconciliation_attempts+1,
 reconciliation_next_at=clock_timestamp()+make_interval(mins=>mins),reconciliation_token=null,reconciliation_lease_until=null,reconciliation_result=p_result where id=p_id;
 perform private.payment_alert_v2('PAGO_CONCILIACION_NO_OPERATIVA',p_id,'Consulta de Kushki no disponible. Revisar el pago y su referencia en el proveedor antes de resolver.',p_result='RESUELTO');
 if p.dispatch_at is not null then perform private.payment_alert_v2('PAGO_DESPACHADO_INCIERTO',p_id,'El intento fue despachado y sigue sin resultado definitivo. No liberar recursos ni repetir el cobro.',p_result='RESUELTO');end if;
 return true;
end $$;

create or replace function private.cash_invoice_v2() returns trigger language plpgsql security invoker set search_path='' as $$declare delta bigint;actor uuid;begin
 if not private.enrollment_rule_enabled('billing') or new.origen='solicitud' then return new;end if;
 delta:=((new.monto_abonado-case when tg_op='INSERT' then 0 else old.monto_abonado end)*100)::bigint;
 if delta<=0 then return new;end if;
 actor:=nullif(current_setting('app.enrollment_actor',true),'')::uuid;
 if actor is null then select actor_id into actor from public.manual_enrollment_operations where student_id=new.student_id and phase='processing' order by updated_at desc limit 1;end if;
 perform private.require_enrollment_permission(actor,'view_payments_invoices');
 insert into public.payments(student_id,enrollment_id,attempt_key,proveedor,estado,subtotal_centavos,recargo_centavos,total_centavos,recibido_centavos,recibido_moneda,actor_id,confirmed_at)
 values(new.student_id,new.id,gen_random_uuid(),'manual','aprobado',delta,0,delta,delta,'USD',actor,private.cohortes_now());
 return new;end $$;

create or replace function private.enrollment_receipt_v1() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare v_delta bigint;
begin
 begin
  if new.origen = 'solicitud' or new.student_id is null or private.enrollment_rule_enabled('billing') then
   return new;
  end if;
  v_delta := round((coalesce(new.monto_abonado, 0)
   - case when tg_op = 'INSERT' then 0 else coalesce(old.monto_abonado, 0) end) * 100);
  if v_delta <= 0 then return new; end if;
  -- Si se está confirmando un pago de reserva, el comprobante lo genera ese pago.
  if exists(select 1 from public.payments where enrollment_id = new.id and reservation_id is not null
    and estado = 'pendiente' and recibido_centavos is not null) then return new; end if;
  insert into public.payment_receipts(student_id, enrollment_id, monto_centavos, concepto, metodo)
  values(new.student_id, new.id, v_delta, private.receipt_concept_v1(new.id, 'Abono'), 'manual');
 exception when others then
  raise warning 'comprobante_no_generado %', sqlstate;
 end;
 return new;
end $$;
drop function if exists public.begin_installment_payment(uuid,uuid,text,uuid,integer);
drop function if exists public.set_payment_installments(uuid,uuid,jsonb);
drop function if exists public.notify_overdue_installments();
commit;
