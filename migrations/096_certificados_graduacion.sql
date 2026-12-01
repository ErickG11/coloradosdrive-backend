-- RF-07: aplicación manual después del preflight; no cambia matrículas ni sus pagos.
begin;
set local lock_timeout = '5s';

-- No sobreescribir una función que pudiera existir solo en la instalación remota.
do $$ begin
 if exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname='certificate_eligibility_v1') then
  raise exception 'GUARDA_096: revisar el contrato remoto de certificate_eligibility_v1 antes de continuar';
 end if;
end $$;

-- Instantáneas del diploma y código público sin datos personales.
create table public.certificates (
 id uuid primary key default gen_random_uuid(),
 enrollment_id uuid not null references public.enrollments(id) on delete restrict,
 student_id uuid not null references public.users(id) on delete restrict,
 full_name text not null, course_type public.course_type not null, graduation_date date not null,
 verification_code text not null unique check(verification_code ~ '^[A-Za-z0-9_-]{43}$'),
 status text not null default 'vigente' check(status in ('vigente','revocado')),
 issued_at timestamptz not null default clock_timestamp(), revoked_at timestamptz,
 revoked_by uuid references public.users(id) on delete restrict, revoke_reason text,
 regenerated_from uuid unique references public.certificates(id) on delete restrict,
 check ((status='vigente' and revoked_at is null and revoked_by is null and revoke_reason is null)
  or (status='revocado' and revoked_at is not null and revoked_by is not null
      and char_length(btrim(revoke_reason)) between 10 and 500 and revoke_reason is not null))
);
create unique index certificates_one_current on public.certificates(enrollment_id) where status='vigente';
create index certificates_student on public.certificates(student_id,issued_at desc);
-- Historial conservado sin permitir modificaciones desde la API de datos.
create table public.certificate_events (
 id uuid primary key default gen_random_uuid(), certificate_id uuid not null references public.certificates(id) on delete restrict,
 action text not null check(action in ('emitido','revocado','regenerado','descargado_admin')),
 actor_id uuid references public.users(id) on delete restrict,
 actor_role text not null check(actor_role in ('sistema','admin')),
 created_at timestamptz not null default clock_timestamp(), reason text,
 check((actor_role='sistema' and actor_id is null) or (actor_role='admin' and actor_id is not null))
);
create index certificate_events_certificate on public.certificate_events(certificate_id,created_at);
alter table public.certificates enable row level security;
alter table public.certificate_events enable row level security;
revoke all on public.certificates,public.certificate_events from public,anon,authenticated,service_role;
grant select,insert,update on public.certificates to service_role;
grant select,insert on public.certificate_events to service_role;

-- Amplía los avisos sin retirar ningún tipo existente; rollback conserva la expresión original.
create table private.certificate_notification_backup(expression text not null);
revoke all on private.certificate_notification_backup from public,anon,authenticated,service_role;
do $$ declare expression text; begin
 select pg_get_expr(conbin,conrelid) into strict expression from pg_constraint
 where conrelid='public.notifications'::regclass and conname='notifications_tipo_check';
 insert into private.certificate_notification_backup values(expression);
 alter table public.notifications drop constraint notifications_tipo_check;
 execute format('alter table public.notifications add constraint notifications_tipo_check check ((%s) or tipo=%L)',expression,'certificado_emitido');
end $$;

-- Una sola definición de requisitos: materias del tipo, saldo contable y minutos asistidos.
create function public.certificate_eligibility_v1(p_enrollment uuid) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare e public.enrollments; v_total integer; v_passed integer; v_minutes bigint; v_balance numeric; v_exams boolean; v_pay boolean; v_hours boolean; v_ambiguous boolean;
begin
 select * into e from public.enrollments where id=p_enrollment;
 if not found then raise exception 'CERTIFICATE_NOT_FOUND' using errcode='CE404';end if;
 select count(*)::integer,count(*) filter(where exists(
  select 1 from public.subject_items i join public.exams x on x.id=i.exam_id
  join public.exam_attempts a on a.exam_id=x.id
  where i.subject_id=s.id and i.kind='examen' and x.type='definitivo'
   and a.student_id=e.student_id and a.status='completado' and a.passed is true))::integer
 into v_total,v_passed from public.course_subjects s join public.courses c on c.id=s.course_id
 where c.tipo=coalesce(e.course_type,(select tipo from public.courses where id=e.course_id));
 -- monto_abonado ya incorpora el efectivo/simulado confirmado; no sumar payments otra vez.
 v_balance:=case when e.monto_total is null or e.monto_abonado is null then null else greatest(0,e.monto_total-e.monto_abonado) end;
 select coalesce(sum(s.duration_minutes),0) into v_minutes from public.practice_slots s
 where s.student_id=e.student_id and s.cohort_id=e.cohort_id and s.status='completado' and s.attended is true;
 -- Igual que student_practice_history: sin enrollment_id no se pueden atribuir horas dos veces.
 select exists(select 1 from public.enrollments other where other.student_id=e.student_id
  and other.cohort_id=e.cohort_id and other.id<>e.id) into v_ambiguous;
 if v_ambiguous then v_minutes:=null;end if;
 v_exams:=v_total>0 and v_passed=v_total;
 v_pay:=coalesce(v_balance=0,false);
 v_hours:=coalesce(e.horas_practica_objetivo>0 and v_minutes>=e.horas_practica_objetivo::bigint*60,false);
 return jsonb_build_object('enrollmentId',e.id,'eligible',v_exams and v_pay and v_hours,
  'exams',jsonb_build_object('fulfilled',v_exams,'approved',v_passed,'required',v_total),
  'payments',jsonb_build_object('fulfilled',v_pay,'balance',v_balance),
  'practice',jsonb_build_object('fulfilled',v_hours,'attendedMinutes',v_minutes,'attendedHours',v_minutes::numeric/60,'requiredHours',e.horas_practica_objetivo,'requiresReview',v_ambiguous));
end $$;

-- Serializa emisión, revocación y regeneración por matrícula; aviso y auditoría son atómicos.
create function public.issue_certificate_v1(p_enrollment uuid,p_code text,p_actor uuid default null,p_from uuid default null)
returns public.certificates language plpgsql volatile security invoker set search_path='' as $$
declare e public.enrollments; c public.certificates; old_c public.certificates; v_name text; v_role text; v_reason text;
begin
 select * into e from public.enrollments where id=p_enrollment for update;
 if not found then raise exception 'CERTIFICATE_NOT_FOUND' using errcode='CE404';end if;
 if p_actor is not null and not exists(select 1 from public.users where id=p_actor and rol='admin' and activo) then
  raise exception 'CERTIFICATE_FORBIDDEN' using errcode='CE403';end if;
 if p_from is not null and p_actor is null then raise exception 'CERTIFICATE_FORBIDDEN' using errcode='CE403';end if;
 if p_from is null then
  select * into c from public.certificates where enrollment_id=e.id and status='vigente';
  if found then return c;end if;
  -- Una revocación administrativa no se deshace por otro evento automático.
  if exists(select 1 from public.certificates where enrollment_id=e.id) then return null;end if;
 end if;
 if not (public.certificate_eligibility_v1(e.id)->>'eligible')::boolean then return null;end if;
 if p_from is not null then
  select * into old_c from public.certificates where id=p_from and enrollment_id=e.id for update;
  if not found then raise exception 'CERTIFICATE_NOT_FOUND' using errcode='CE404';end if;
  if exists(select 1 from public.certificates where regenerated_from=old_c.id)
    or exists(select 1 from public.certificates where enrollment_id=e.id and status='vigente' and id<>old_c.id) then
   raise exception 'CERTIFICATE_ALREADY_REGENERATED' using errcode='CE409';end if;
  if old_c.status='vigente' then
   v_reason:='Regeneración administrativa del certificado';
   update public.certificates set status='revocado',revoked_at=clock_timestamp(),revoked_by=p_actor,revoke_reason=v_reason where id=old_c.id;
   insert into public.certificate_events(certificate_id,action,actor_id,actor_role,reason) values(old_c.id,'revocado',p_actor,'admin',v_reason);
  end if;
 end if;
 select nombre_completo into strict v_name from public.users where id=e.student_id;
 insert into public.certificates(enrollment_id,student_id,full_name,course_type,graduation_date,verification_code,regenerated_from)
 values(e.id,e.student_id,v_name,coalesce(e.course_type,(select tipo from public.courses where id=e.course_id)),
 coalesce(old_c.graduation_date,(clock_timestamp() at time zone 'America/Guayaquil')::date),p_code,p_from) returning * into c;
 v_role:=case when p_actor is null then 'sistema' else 'admin' end;
 insert into public.certificate_events(certificate_id,action,actor_id,actor_role,reason)
 values(c.id,case when p_from is null then 'emitido' else 'regenerado' end,p_actor,v_role,v_reason);
 insert into public.notifications(user_id,tipo,titulo,mensaje,email_status)
 values(e.student_id,'certificado_emitido','Certificado de graduación disponible',
 'Tu certificado de graduación está disponible en la plataforma. Puedes consultarlo y descargarlo desde tu cuenta.','pendiente');
 return c;
end $$;

-- Solo el administrador decide revocar; no se conecta a cambios posteriores de requisitos.
create function public.revoke_certificate_v1(p_id uuid,p_actor uuid,p_reason text) returns public.certificates
language plpgsql volatile security invoker set search_path='' as $$
declare c public.certificates; v_enrollment uuid;begin
 if not exists(select 1 from public.users where id=p_actor and rol='admin' and activo) then raise exception 'CERTIFICATE_FORBIDDEN' using errcode='CE403';end if;
 if p_reason is null or char_length(btrim(p_reason)) not between 10 and 500 then raise exception 'CERTIFICATE_REASON_REQUIRED' using errcode='CE400';end if;
 select enrollment_id into v_enrollment from public.certificates where id=p_id;
 perform 1 from public.enrollments where id=v_enrollment for update;
 select * into c from public.certificates where id=p_id for update;
 if not found then raise exception 'CERTIFICATE_NOT_FOUND' using errcode='CE404';end if;
 if c.status='revocado' then return c;end if;
 update public.certificates set status='revocado',revoked_at=clock_timestamp(),revoked_by=p_actor,revoke_reason=btrim(p_reason) where id=p_id returning * into c;
 insert into public.certificate_events(certificate_id,action,actor_id,actor_role,reason) values(c.id,'revocado',p_actor,'admin',btrim(p_reason));
 return c;
end $$;

revoke all on function public.certificate_eligibility_v1(uuid),public.issue_certificate_v1(uuid,text,uuid,uuid),public.revoke_certificate_v1(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.certificate_eligibility_v1(uuid),public.issue_certificate_v1(uuid,text,uuid,uuid),public.revoke_certificate_v1(uuid,uuid,text) to service_role;
notify pgrst,'reload schema';
commit;
