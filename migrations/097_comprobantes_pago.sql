-- CD-347 (RF-06): aplicación manual después del preflight; no modifica pagos ni matrículas.
begin;
set local lock_timeout = '5s';

do $$ begin
 if to_regclass('public.payments') is null or to_regprocedure('private.enrollment_rule_enabled(text)') is null then
  raise exception 'GUARDA_097: se requieren las migraciones 060 y 068';
 end if;
 if to_regclass('public.payment_receipts') is not null then
  raise exception 'GUARDA_097: payment_receipts ya existe; revisar antes de continuar';
 end if;
end $$;

-- Sin datos personales: el nombre del alumno se consulta al generar el PDF.
create table public.payment_receipts (
 id uuid primary key default gen_random_uuid(),
 numero bigint generated always as identity unique,
 payment_id uuid unique references public.payments(id) on delete set null,
 student_id uuid references public.users(id) on delete set null,
 enrollment_id uuid references public.enrollments(id) on delete set null,
 monto_centavos bigint not null check(monto_centavos >= 0),
 moneda text not null default 'USD' check(moneda = 'USD'),
 concepto text not null check(char_length(concepto) between 1 and 200),
 metodo text not null check(metodo in ('simulado','manual','kushki')),
 emitido_at timestamptz not null default clock_timestamp()
);
create index payment_receipts_student on public.payment_receipts(student_id, emitido_at desc);
alter table public.payment_receipts enable row level security;
revoke all on public.payment_receipts from public, anon, authenticated, service_role;
grant select, insert on public.payment_receipts to service_role;

create function private.receipt_concept_v1(p_enrollment uuid, p_kind text) returns text
language sql stable security invoker set search_path = '' as $$
 select p_kind || ' de matrícula' || coalesce(' · curso de conducción tipo ' ||
  (select coalesce(e.course_type, c.tipo)::text from public.enrollments e
    left join public.courses c on c.id = e.course_id where e.id = p_enrollment), '');
$$;

-- Toda vía de confirmación (en línea, efectivo, webhook, abono con facturación) pasa por payments.
-- Un fallo del comprobante nunca revierte un cobro: se avisa y se recupera con la guía.
create function private.payment_receipt_v1() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
 if new.estado <> 'aprobado' then return new; end if;
 begin
  if not exists(select 1 from public.payment_receipts where payment_id = new.id) then
   insert into public.payment_receipts(payment_id, student_id, enrollment_id, monto_centavos, moneda, concepto, metodo, emitido_at)
   values(new.id, new.student_id, new.enrollment_id, new.total_centavos, new.moneda,
    private.receipt_concept_v1(new.enrollment_id, case when new.reservation_id is null then 'Abono' else 'Pago' end),
    new.proveedor, coalesce(new.confirmed_at, clock_timestamp()));
  end if;
 exception when others then
  raise warning 'comprobante_no_generado %', sqlstate;
 end;
 return new;
end $$;
create trigger payments_receipt_v1 after insert or update of estado on public.payments
 for each row execute function private.payment_receipt_v1();

-- Con la regla billing apagada, el abono de una matrícula manual no crea fila en payments.
create function private.enrollment_receipt_v1() returns trigger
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
create trigger enrollments_receipt_v1 after insert or update of monto_abonado on public.enrollments
 for each row execute function private.enrollment_receipt_v1();

revoke all on function private.receipt_concept_v1(uuid,text), private.payment_receipt_v1(),
 private.enrollment_receipt_v1() from public, anon, authenticated;
grant execute on function private.receipt_concept_v1(uuid,text), private.payment_receipt_v1(),
 private.enrollment_receipt_v1() to service_role;

-- Pagos aprobados antes de 097: reciben comprobante en orden de confirmación.
insert into public.payment_receipts(payment_id, student_id, enrollment_id, monto_centavos, moneda, concepto, metodo, emitido_at)
select p.id, p.student_id, p.enrollment_id, p.total_centavos, p.moneda,
 private.receipt_concept_v1(p.enrollment_id, case when p.reservation_id is null then 'Abono' else 'Pago' end),
 p.proveedor, coalesce(p.confirmed_at, p.created_at)
from public.payments p where p.estado = 'aprobado'
order by coalesce(p.confirmed_at, p.created_at), p.id;

commit;
