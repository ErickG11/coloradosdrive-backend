-- CD-348 (RF-06): cronograma de cuotas, pago en línea de cuotas, avisos, correo del comprobante,
-- diferido, IVA configurable y conciliación que solo avisa. Aplicación manual después del preflight.
begin;
set local lock_timeout = '5s';

do $$ begin
 if to_regclass('public.payment_receipts') is null or to_regprocedure('public.claim_payment_reconciliation()') is null
  or to_regprocedure('private.cash_invoice_v2()') is null then
  raise exception 'GUARDA_098: se requieren las migraciones 072, 081 y 097';
 end if;
 if to_regclass('public.payment_installments') is not null then
  raise exception 'GUARDA_098: payment_installments ya existe; revisar antes de continuar';
 end if;
end $$;

create table public.payment_installments (
 id uuid primary key default gen_random_uuid(),
 enrollment_id uuid not null references public.enrollments(id) on delete cascade,
 numero integer not null check(numero > 0),
 monto_centavos bigint not null check(monto_centavos >= 0),
 abonado_centavos bigint not null default 0,
 vence_el date not null,
 -- 'cronograma' la define el administrador; 'abono' registra dinero recibido sin cuota previa.
 origen text not null default 'cronograma' check(origen in ('cronograma','abono')),
 anulada_at timestamptz,
 created_at timestamptz not null default now(),
 unique(enrollment_id, numero),
 check(abonado_centavos between 0 and monto_centavos)
);
create table public.payment_installment_allocations (
 id uuid primary key default gen_random_uuid(),
 enrollment_id uuid not null references public.enrollments(id) on delete cascade,
 installment_id uuid not null references public.payment_installments(id) on delete cascade,
 payment_id uuid references public.payments(id) on delete set null,
 monto_centavos bigint not null check(monto_centavos <> 0),
 created_at timestamptz not null default now()
);
create index payment_allocations_payment on public.payment_installment_allocations(payment_id);
create table public.payment_installment_events (
 id uuid primary key default gen_random_uuid(),
 enrollment_id uuid not null references public.enrollments(id) on delete cascade,
 actor_id uuid not null,
 antes jsonb not null,
 despues jsonb not null,
 created_at timestamptz not null default now()
);

alter table public.payments
 add column concepto text not null default 'reserva' check(concepto in ('reserva','cuota')),
 add column installment_id uuid references public.payment_installments(id) on delete set null,
 add column diferido_meses smallint check(diferido_meses between 1 and 48),
 add column diferido_gracia smallint check(diferido_gracia between 0 and 12),
 add column diferido_tipo text check(diferido_tipo ~ '^[0-9]{1,3}$'),
 add column diferido_nombre text check(char_length(diferido_nombre) <= 80),
 add column iva_tarifa smallint not null default 0 check(iva_tarifa between 0 and 100),
 add column iva_incluido_centavos bigint not null default 0 check(iva_incluido_centavos >= 0);

alter table public.payment_receipts
 add column correo_pendiente boolean not null default false,
 add column correo_intentos smallint not null default 0,
 add column correo_reclamado_hasta timestamptz,
 add column correo_enviado_at timestamptz;
-- Los comprobantes anteriores no se envían; los nuevos sí.
alter table public.payment_receipts alter column correo_pendiente set default true;

do $$ declare t text;begin
 foreach t in array array['payment_installments','payment_installment_allocations','payment_installment_events'] loop
  execute format('alter table public.%I enable row level security', t);
  execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
  execute format('grant select, insert, update on public.%I to service_role', t);
 end loop;
end $$;

-- Dinero ya registrado antes de 098: una cuota pagada por matrícula, sin reinterpretar el saldo.
insert into public.payment_installments(enrollment_id,numero,monto_centavos,abonado_centavos,vence_el,origen)
select id,1,round(monto_abonado*100),round(monto_abonado*100),(created_at at time zone 'America/Guayaquil')::date,'abono'
from public.enrollments where coalesce(monto_abonado,0) > 0;
insert into public.payment_installment_allocations(enrollment_id,installment_id,payment_id,monto_centavos)
select i.enrollment_id,i.id,p.id,p.total_centavos-p.recargo_centavos
from public.payment_installments i join public.payments p on p.enrollment_id=i.enrollment_id
where p.estado='aprobado' and p.total_centavos>p.recargo_centavos;

-- Todo cambio de abono se reparte: primero la cuota elegida, luego por vencimiento (más antigua primero).
create function private.sync_installments_v1() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare v_left bigint; v_take bigint; i public.payment_installments; v_payment uuid; v_target uuid; v_new uuid;
begin
 v_left := round((coalesce(new.monto_abonado,0) - case when tg_op='INSERT' then 0 else coalesce(old.monto_abonado,0) end)*100);
 if v_left = 0 then return new; end if;
 v_payment := coalesce(nullif(current_setting('app.installment_payment',true),''), nullif(current_setting('app.cash_payment',true),''))::uuid;
 v_target := nullif(current_setting('app.installment_target',true),'')::uuid;
 if v_left > 0 then
  for i in select * from public.payment_installments where enrollment_id=new.id and anulada_at is null
    and abonado_centavos<monto_centavos order by (id is not distinct from v_target) desc, vence_el, numero for update loop
   exit when v_left = 0;
   v_take := least(v_left, i.monto_centavos-i.abonado_centavos);
   update public.payment_installments set abonado_centavos=abonado_centavos+v_take where id=i.id;
   insert into public.payment_installment_allocations(enrollment_id,installment_id,payment_id,monto_centavos)
    values(new.id,i.id,v_payment,v_take);
   if i.abonado_centavos+v_take = i.monto_centavos then perform private.payment_alert_v2('CUOTA_VENCIDA',i.id,'',true); end if;
   v_left := v_left - v_take;
  end loop;
  if v_left > 0 then
   insert into public.payment_installments(enrollment_id,numero,monto_centavos,abonado_centavos,vence_el,origen)
    select new.id,coalesce(max(numero),0)+1,v_left,v_left,(now() at time zone 'America/Guayaquil')::date,'abono'
    from public.payment_installments where enrollment_id=new.id returning id into v_new;
   insert into public.payment_installment_allocations(enrollment_id,installment_id,payment_id,monto_centavos)
    values(new.id,v_new,v_payment,v_left);
  end if;
 else
  -- Corrección a la baja del administrador: se revierte desde el vencimiento más reciente.
  v_left := -v_left;
  for i in select * from public.payment_installments where enrollment_id=new.id and anulada_at is null
    and abonado_centavos>0 order by vence_el desc, numero desc for update loop
   exit when v_left = 0;
   v_take := least(v_left, i.abonado_centavos);
   update public.payment_installments set abonado_centavos=abonado_centavos-v_take,
    monto_centavos=case when origen='abono' then monto_centavos-v_take else monto_centavos end where id=i.id;
   insert into public.payment_installment_allocations(enrollment_id,installment_id,monto_centavos) values(new.id,i.id,-v_take);
   v_left := v_left - v_take;
  end loop;
 end if;
 perform set_config('app.cash_payment','',true);
 return new;
end $$;
-- El orden alfabético importa: después de enrollments_cash_invoice.
create trigger enrollments_installments after insert or update of monto_abonado on public.enrollments
 for each row execute function private.sync_installments_v1();

create or replace function private.cash_invoice_v2() returns trigger language plpgsql security invoker set search_path='' as $$declare delta bigint;actor uuid;pid uuid;begin
 if not private.enrollment_rule_enabled('billing') or new.origen='solicitud' or nullif(current_setting('app.installment_payment',true),'') is not null then return new;end if;
 delta:=((new.monto_abonado-case when tg_op='INSERT' then 0 else old.monto_abonado end)*100)::bigint;
 if delta<=0 then return new;end if;
 actor:=nullif(current_setting('app.enrollment_actor',true),'')::uuid;
 if actor is null then select actor_id into actor from public.manual_enrollment_operations where student_id=new.student_id and phase='processing' order by updated_at desc limit 1;end if;
 perform private.require_enrollment_permission(actor,'view_payments_invoices');
 insert into public.payments(student_id,enrollment_id,attempt_key,proveedor,estado,subtotal_centavos,recargo_centavos,total_centavos,recibido_centavos,recibido_moneda,actor_id,confirmed_at)
 values(new.student_id,new.id,gen_random_uuid(),'manual','aprobado',delta,0,delta,delta,'USD',actor,private.cohortes_now()) returning id into pid;
 perform set_config('app.cash_payment',pid::text,true);
 return new;end $$;

create or replace function private.enrollment_receipt_v1() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare v_delta bigint;
begin
 begin
  if new.origen = 'solicitud' or new.student_id is null or private.enrollment_rule_enabled('billing')
   or nullif(current_setting('app.installment_payment',true),'') is not null then
   return new;
  end if;
  v_delta := round((coalesce(new.monto_abonado, 0)
   - case when tg_op = 'INSERT' then 0 else coalesce(old.monto_abonado, 0) end) * 100);
  if v_delta <= 0 then return new; end if;
  if exists(select 1 from public.payments where enrollment_id = new.id and reservation_id is not null
    and estado = 'pendiente' and recibido_centavos is not null) then return new; end if;
  insert into public.payment_receipts(student_id, enrollment_id, monto_centavos, concepto, metodo)
  values(new.student_id, new.id, v_delta, private.receipt_concept_v1(new.id, 'Abono'), 'manual');
 exception when others then
  raise warning 'comprobante_no_generado %', sqlstate;
 end;
 return new;
end $$;

-- Liga el pago de la inscripción con su cuota y cierra avisos de conciliación.
create function private.payment_installment_link_v1() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
 if new.estado='aprobado' and new.concepto='reserva' and new.reservation_id is not null then
  update public.payment_installment_allocations set payment_id=new.id
   where enrollment_id=new.enrollment_id and payment_id is null and created_at=now();
 end if;
 if new.estado<>'pendiente' then perform private.payment_alert_v2('PAGO_SIN_WEBHOOK',new.id,'',true); end if;
 return new;
end $$;
create trigger payments_installment_link after update of estado on public.payments
 for each row execute function private.payment_installment_link_v1();

-- Aviso al alumno por cada comprobante nuevo (en línea o en efectivo).
create function private.receipt_notice_v1() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
 if new.student_id is null then return new; end if;
 begin
  insert into public.notifications(user_id,tipo,titulo,mensaje)
  values(new.student_id,'cambio_realizado','Pago registrado',
   'Registramos tu pago de USD '||to_char(new.monto_centavos/100.0,'FM999999990.00')||'. Tu comprobante está disponible.');
 exception when others then raise warning 'aviso_pago_no_creado %', sqlstate;
 end;
 return new;
end $$;
create trigger payment_receipts_notice after insert on public.payment_receipts
 for each row execute function private.receipt_notice_v1();

create function public.claim_receipt_email(p_receipt uuid) returns boolean
language plpgsql security invoker set search_path='' as $$ begin
 update public.payment_receipts set correo_intentos=correo_intentos+1,correo_reclamado_hasta=clock_timestamp()+interval '5 minutes'
 where id=p_receipt and correo_pendiente and correo_enviado_at is null and correo_intentos<5 and student_id is not null
  and (correo_reclamado_hasta is null or correo_reclamado_hasta<=clock_timestamp());
 return found;
end $$;
create function public.finish_receipt_email(p_receipt uuid,p_ok boolean) returns void
language plpgsql security invoker set search_path='' as $$ begin
 update public.payment_receipts set correo_reclamado_hasta=case when p_ok then null else clock_timestamp()+interval '10 minutes' end,
  correo_enviado_at=case when p_ok then clock_timestamp() end, correo_pendiente=not p_ok
 where id=p_receipt and correo_enviado_at is null;
end $$;

create function private.live_installments_v1(p_enrollment uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('numero',numero,'monto',monto_centavos,'abonado',abonado_centavos,'vence',vence_el) order by vence_el,numero),'[]')
 from public.payment_installments where enrollment_id=p_enrollment and anulada_at is null;
$$;

-- Reemplaza las cuotas sin ningún abono; las pagadas o con abono parcial no se tocan.
create function public.set_payment_installments(p_actor uuid,p_enrollment uuid,p_items jsonb) returns jsonb
language plpgsql security invoker set search_path='' set lock_timeout='5s' as $$
declare e public.enrollments; v_saldo bigint; v_fixed bigint; v_new bigint; v_before jsonb; v_number integer; item record; i uuid;
 today date:=(now() at time zone 'America/Guayaquil')::date;
begin
 perform private.require_enrollment_permission(p_actor,'view_payments_invoices');
 select * into e from public.enrollments where id=p_enrollment for update;
 if not found then raise exception 'Matrícula no encontrada' using errcode='IP404'; end if;
 if e.monto_total is null or e.status::text not in ('activo','pendiente_cohorte','finalizado') then
  raise exception 'Matrícula sin saldo programable' using errcode='IP425'; end if;
 if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items)>36 then
  raise exception 'Cronograma inválido' using errcode='IP425'; end if;
 if exists(select 1 from public.payments where enrollment_id=e.id and concepto='cuota'
   and (estado='revision' or (estado='pendiente' and dispatch_at is not null))) then
  raise exception 'Hay un pago de cuota en curso' using errcode='IP410'; end if;
 for item in select (x->>'montoCentavos')::bigint as monto,(x->>'vence')::date as vence from jsonb_array_elements(p_items) x loop
  if item.monto is null or item.monto<=0 or item.vence is null or item.vence<today then
   raise exception 'Cuota inválida' using errcode='IP425'; end if;
 end loop;
 v_saldo := round((e.monto_total-e.monto_abonado)*100);
 select coalesce(sum(monto_centavos-abonado_centavos),0) into v_fixed from public.payment_installments
  where enrollment_id=e.id and anulada_at is null and abonado_centavos>0;
 select coalesce(sum((x->>'montoCentavos')::bigint),0) into v_new from jsonb_array_elements(p_items) x;
 if v_fixed+v_new<>v_saldo then raise exception 'Las cuotas deben sumar el saldo' using errcode='IP426'; end if;
 v_before := private.live_installments_v1(e.id);
 update public.payments set estado='rechazado' where enrollment_id=e.id and concepto='cuota' and estado='pendiente';
 for i in update public.payment_installments set anulada_at=now()
   where enrollment_id=e.id and anulada_at is null and abonado_centavos=0 returning id loop
  perform private.payment_alert_v2('CUOTA_VENCIDA',i,'',true);
 end loop;
 select coalesce(max(numero),0) into v_number from public.payment_installments where enrollment_id=e.id;
 insert into public.payment_installments(enrollment_id,numero,monto_centavos,vence_el)
  select e.id,v_number+row_number() over(order by (x->>'vence')::date),(x->>'montoCentavos')::bigint,(x->>'vence')::date
  from jsonb_array_elements(p_items) x;
 insert into public.payment_installment_events(enrollment_id,actor_id,antes,despues)
  values(e.id,p_actor,v_before,private.live_installments_v1(e.id));
 return private.live_installments_v1(e.id);
end $$;

create function public.begin_installment_payment(p_student uuid,p_installment uuid,p_proveedor text,p_attempt uuid,p_recargo integer default 0)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='5s' as $$
declare e public.enrollments; i public.payment_installments; p public.payments; v_amount bigint;
begin
 if p_attempt is null or p_proveedor is null or p_proveedor not in ('simulado','kushki') or p_recargo is null
  or p_recargo not between 0 and 1000000 then raise exception 'Intento de pago inválido' using errcode='22023'; end if;
 perform 1 from public.users where id=p_student and rol='estudiante' and activo and status in ('verificado','activo') for update;
 if not found then raise exception 'Cuenta no habilitada para pagar' using errcode='IP403'; end if;
 perform private.assert_student_not_deleting(p_student);
 select en.* into e from public.payment_installments q join public.enrollments en on en.id=q.enrollment_id
  where q.id=p_installment and en.student_id=p_student for update of en;
 if not found then raise exception 'Cuota no encontrada' using errcode='IP404'; end if;
 select * into p from public.payments where attempt_key=p_attempt;
 if found then
  if p.student_id is distinct from p_student or p.installment_id is distinct from p_installment or p.proveedor<>p_proveedor then
   raise exception 'La clave pertenece a otro intento' using errcode='IP409'; end if;
  return private.payment_json(p.id);
 end if;
 select * into i from public.payment_installments where id=p_installment for update;
 v_amount := i.monto_centavos-i.abonado_centavos;
 if i.anulada_at is not null or v_amount<=0 or e.status::text not in ('activo','pendiente_cohorte','finalizado')
  or e.monto_total is null then raise exception 'La cuota no está pendiente' using errcode='IP404'; end if;
 if (select coalesce(sum(monto_centavos-abonado_centavos),0) from public.payment_installments where enrollment_id=e.id and anulada_at is null)
  <> round((e.monto_total-e.monto_abonado)*100) then raise exception 'Cronograma desactualizado' using errcode='IP424'; end if;
 if exists(select 1 from public.payments where enrollment_id=e.id and (estado='revision' or (estado='pendiente' and dispatch_at is not null))) then
  raise exception 'Hay un pago pendiente o en revisión' using errcode='IP410'; end if;
 -- Un intento que nunca salió al proveedor se reemplaza sin riesgo de doble cobro.
 update public.payments set estado='rechazado' where enrollment_id=e.id and estado='pendiente' and dispatch_at is null;
 insert into public.payments(student_id,enrollment_id,attempt_key,proveedor,subtotal_centavos,recargo_centavos,total_centavos,concepto,installment_id)
  values(p_student,e.id,p_attempt,p_proveedor,v_amount,p_recargo,v_amount+p_recargo,'cuota',i.id) returning * into p;
 return private.payment_json(p.id);
end $$;

create function private.claim_installment_dispatch_v1(p_id uuid) returns boolean
language plpgsql security invoker set search_path='' as $$
declare p public.payments; i public.payment_installments;
begin
 select * into p from public.payments where id=p_id;
 perform 1 from public.enrollments where id=p.enrollment_id for update;
 select * into p from public.payments where id=p_id for update;
 if p.estado<>'pendiente' or p.dispatch_at is not null then return false; end if;
 select * into i from public.payment_installments where id=p.installment_id for update;
 if not found or i.anulada_at is not null or i.monto_centavos-i.abonado_centavos<>p.subtotal_centavos then
  update public.payments set estado='rechazado',updated_at=clock_timestamp() where id=p.id;
  return false;
 end if;
 update public.payments set dispatch_at=clock_timestamp(),updated_at=clock_timestamp() where id=p.id;
 return true;
end $$;

create function private.confirm_installment_payment_v1(p_id uuid,p_proveedor text,p_referencia text,p_resultado text,p_total bigint,p_moneda text,p_event text,p_hash text)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='5s' as $$
declare p public.payments; e public.enrollments; i public.payment_installments; ev public.payment_events; ref text; reason text;
begin
 if p_resultado is null or p_resultado not in ('pendiente','rechazado','aprobado') or p_total is null or p_total<0 or p_total>10001000000
  or p_moneda is null or length(p_moneda)>8 or (p_referencia is null and not(p_proveedor='kushki' and p_resultado='rechazado'))
  or (p_referencia is not null and p_referencia !~ '^[A-Za-z0-9_.:-]{1,200}$')
  or p_event is null or p_event !~ '^[a-f0-9]{64}$' or p_hash is null or p_hash !~ '^[a-f0-9]{64}$' then
  raise exception 'Evento de pago inválido' using errcode='22023'; end if;
 select * into p from public.payments where id=p_id;
 select * into e from public.enrollments where id=p.enrollment_id for update;
 select * into p from public.payments where id=p_id for update;
 ref := coalesce(p_referencia,'kushki-rechazado:'||p.id::text);
 if p.proveedor is distinct from p_proveedor or (p.referencia is not null and p.referencia<>ref and p.referencia not like 'kushki-rechazado:%') then
  raise exception 'La referencia no corresponde' using errcode='IP409'; end if;
 select * into ev from public.payment_events where proveedor=p_proveedor and event_key=p_event;
 if found then
  if ev.payment_id<>p.id or ev.body_hash<>p_hash or ev.resultado<>p_resultado then
   raise exception 'Evento repetido con otro contenido' using errcode='IP409'; end if;
  return private.payment_json(p.id);
 end if;
 insert into public.payment_events(payment_id,proveedor,event_key,body_hash,resultado) values(p.id,p_proveedor,p_event,p_hash,p_resultado);
 if p.estado in ('aprobado','revision') then return private.payment_json(p.id); end if;
 update public.payments set referencia=ref,recibido_centavos=p_total,recibido_moneda=p_moneda,updated_at=clock_timestamp() where id=p.id;
 if p_resultado='pendiente' then return private.payment_json(p.id); end if;
 if p_resultado='rechazado' then
  update public.payments set estado='rechazado' where id=p.id;
  return private.payment_json(p.id);
 end if;
 if p_total<>p.total_centavos or p_moneda is distinct from p.moneda then reason:='PAGO_MONTO_NO_COINCIDE'; end if;
 select * into i from public.payment_installments where id=p.installment_id for update;
 if reason is null and (i.id is null or i.anulada_at is not null or i.monto_centavos-i.abonado_centavos<p.subtotal_centavos
   or e.id is null or e.status::text not in ('activo','pendiente_cohorte','finalizado')
   or round((e.monto_total-e.monto_abonado)*100)<p.subtotal_centavos) then reason:='PAGO_SALDO_REVISION'; end if;
 if reason is null then begin
  perform set_config('app.installment_payment',p.id::text,true);
  perform set_config('app.installment_target',i.id::text,true);
  update public.enrollments set monto_abonado=monto_abonado+p.subtotal_centavos::numeric/100,
   paid_amount_centavos=paid_amount_centavos+p.subtotal_centavos where id=e.id;
  perform set_config('app.installment_payment','',true);
  perform set_config('app.installment_target','',true);
 exception when others then reason:='PAGO_ACTIVACION_REVISION';
 end; end if;
 if reason is not null then
  update public.payments set estado='revision',motivo_revision=reason,confirmed_at=clock_timestamp() where id=p.id;
  perform private.payment_alert_v2('PAGO_REVISION',p.id,'Pago de cuota recibido que requiere revisión: '||reason);
 else
  update public.payments set estado='aprobado',confirmed_at=clock_timestamp() where id=p.id;
 end if;
 return private.payment_json(p.id);
end $$;

create or replace function public.claim_payment_dispatch(p_id uuid) returns boolean language plpgsql security invoker set search_path='' as $$ begin
 if exists(select 1 from public.payments where id=p_id and concepto='cuota') then return private.claim_installment_dispatch_v1(p_id);end if;
 if not exists(select 1 from public.payments p join public.student_schedule_reservations r on r.id=p.reservation_id where p.id=p_id and r.admission_rule_version='070') then return private.legacy072_claim_payment_dispatch(p_id);end if;
 return private.claim_dispatch_v2(p_id);
end $$;
create or replace function public.confirm_student_payment(p_id uuid,p_proveedor text,p_referencia text,p_resultado text,p_total bigint,p_moneda text,p_event text,p_hash text)
returns jsonb language plpgsql security invoker set search_path='' as $$ begin
 if exists(select 1 from public.payments where id=p_id and concepto='cuota') then return private.confirm_installment_payment_v1(p_id,p_proveedor,p_referencia,p_resultado,p_total,p_moneda,p_event,p_hash);end if;
 if not exists(select 1 from public.payments p join public.student_schedule_reservations r on r.id=p.reservation_id where p.id=p_id and r.admission_rule_version='070') then return private.legacy072_confirm_student_payment(p_id,p_proveedor,p_referencia,p_resultado,p_total,p_moneda,p_event,p_hash);end if;
 return private.confirm_payment_v2(p_id,p_proveedor,p_referencia,p_resultado,p_total,p_moneda,p_event,p_hash);
end $$;

-- Diferido e IVA solo se anotan antes de enviar el cobro al proveedor.
create function public.set_payment_terms(p_id uuid,p_meses integer,p_gracia integer,p_tipo text,p_nombre text,p_iva_tarifa integer,p_iva_centavos bigint)
returns boolean language plpgsql security invoker set search_path='' as $$ begin
 update public.payments set diferido_meses=p_meses,diferido_gracia=p_gracia,diferido_tipo=p_tipo,diferido_nombre=p_nombre,
  iva_tarifa=p_iva_tarifa,iva_incluido_centavos=p_iva_centavos where id=p_id and estado='pendiente' and dispatch_at is null;
 return found;
end $$;

create or replace function public.claim_payment_reconciliation() returns jsonb language plpgsql security invoker set search_path='' as $$
declare p public.payments;token uuid:=gen_random_uuid();cfg public.app_settings;begin
 if not private.enrollment_rule_enabled('payments') then return null;end if;
 select * into cfg from public.app_settings where id;
 select pay.* into p from public.payments pay
 where (pay.concepto='cuota' or exists(select 1 from public.student_schedule_reservations r where r.id=pay.reservation_id and r.admission_rule_version='070'))
 and pay.estado in ('pendiente','revision') and pay.proveedor='kushki'
 and pay.created_at>=clock_timestamp()-make_interval(hours=>cfg.conciliacion_ventana_horas)
 and coalesce(pay.reconciliation_next_at,pay.created_at+make_interval(mins=>cfg.conciliacion_intervalo_minutos))<=clock_timestamp()
 and(pay.reconciliation_lease_until is null or pay.reconciliation_lease_until<=clock_timestamp())
 order by pay.created_at,pay.id for update of pay skip locked limit 1;
 if not found then return null;end if;
 update public.payments set reconciliation_token=token,reconciliation_lease_until=clock_timestamp()+interval '2 minutes' where id=p.id;
 return jsonb_build_object('id',p.id,'token',token,'reference',p.referencia,'dispatched',p.dispatch_at is not null);
end $$;
-- La conciliación solo marca y avisa: nunca cambia estado ni saldo.
create or replace function public.finish_payment_reconciliation(p_id uuid,p_token uuid,p_result text) returns boolean
language plpgsql security invoker set search_path='' as $$ declare p public.payments;mins integer;begin
 if p_result not in ('NO_OPERATIVA','CONSULTA_FALLIDA','INCIERTO','RESUELTO','REQUIERE_WEBHOOK') then perform private.raise_cohort_error('PAGO_ENTRADA_INVALIDA');end if;
 select * into p from public.payments where id=p_id for update;
 if not found or p.reconciliation_token is distinct from p_token or p.reconciliation_lease_until<=clock_timestamp() then return false;end if;
 select conciliacion_intervalo_minutos into mins from public.app_settings where id;
 update public.payments set reconciliation_checked_at=clock_timestamp(),reconciliation_attempts=reconciliation_attempts+1,
 reconciliation_next_at=clock_timestamp()+make_interval(mins=>mins),reconciliation_token=null,reconciliation_lease_until=null,reconciliation_result=p_result where id=p_id;
 if p_result='REQUIERE_WEBHOOK' then
  perform private.payment_alert_v2('PAGO_SIN_WEBHOOK',p_id,'Kushki reporta un resultado que no llegó por webhook. Reenvíalo desde la consola de Kushki; el saldo no se modificó.');
 end if;
 perform private.payment_alert_v2('PAGO_CONCILIACION_NO_OPERATIVA',p_id,'Consulta de Kushki no disponible. Revisar el pago y su referencia en el proveedor antes de resolver.',p_result in ('RESUELTO','REQUIERE_WEBHOOK'));
 if p.dispatch_at is not null then perform private.payment_alert_v2('PAGO_DESPACHADO_INCIERTO',p_id,'El intento fue despachado y sigue sin resultado definitivo. No liberar recursos ni repetir el cobro.',p_result='RESUELTO');end if;
 return true;
end $$;

create function public.notify_overdue_installments() returns integer
language plpgsql security invoker set search_path='' as $$
declare r record; n integer:=0;
begin
 for r in select i.id,i.numero,i.vence_el,i.monto_centavos-i.abonado_centavos as pendiente,u.nombre_completo
  from public.payment_installments i join public.enrollments e on e.id=i.enrollment_id join public.users u on u.id=e.student_id
  where i.anulada_at is null and i.abonado_centavos<i.monto_centavos and e.status::text in ('activo','pendiente_cohorte','finalizado')
   and i.vence_el<(now() at time zone 'America/Guayaquil')::date loop
  perform private.payment_alert_v2('CUOTA_VENCIDA',r.id,'Cuota '||r.numero||' de '||r.nombre_completo||' vencida el '||
   to_char(r.vence_el,'DD/MM/YYYY')||': USD '||to_char(r.pendiente/100.0,'FM999999990.00')||' pendientes.');
  n:=n+1;
 end loop;
 return n;
end $$;

do $$ declare f record;begin
 for f in select p.oid::regprocedure signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where (n.nspname='private' and p.proname in ('sync_installments_v1','payment_installment_link_v1','receipt_notice_v1','live_installments_v1','claim_installment_dispatch_v1','confirm_installment_payment_v1'))
   or (n.nspname='public' and p.proname in ('claim_receipt_email','finish_receipt_email','set_payment_installments','begin_installment_payment','set_payment_terms','notify_overdue_installments')) loop
  execute format('revoke all on function %s from public,anon,authenticated',f.signature);
  execute format('grant execute on function %s to service_role',f.signature);
 end loop;
end $$;
grant update on public.payment_receipts to service_role;
notify pgrst,'reload schema';
commit;
