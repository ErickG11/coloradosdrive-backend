-- MANUAL después de 096. Todo cambio de prueba se revierte; no ejecutar junto al worker de correo.
begin;
select relname,relrowsecurity from pg_class where oid in ('public.certificates'::regclass,'public.certificate_events'::regclass);
-- RLS true en ambas; ninguna política pública.
select * from pg_policies where schemaname='public' and tablename in ('certificates','certificate_events');
-- Esperado: cero filas.
select r,
 has_table_privilege(r,'public.certificates','SELECT') lectura,
 has_table_privilege(r,'public.certificate_events','INSERT') auditoria,
 has_function_privilege(r,'public.issue_certificate_v1(uuid,text,uuid,uuid)','EXECUTE') emision
from unnest(array['anon','authenticated','service_role']) r;
-- anon/authenticated: false; service_role: true.
select indexname,indexdef from pg_indexes where tablename='certificates';

-- Ensayo atómico con la primera matrícula elegible sin historial; no muestra datos personales.
do $$ declare e uuid; a uuid; c public.certificates; repeated public.certificates; replacement public.certificates;
 v_code text;begin
 select id into a from public.users where rol='admin' and activo order by id limit 1;
 select id into e from public.enrollments x where (public.certificate_eligibility_v1(x.id)->>'eligible')::boolean
 and not exists(select 1 from public.certificates where enrollment_id=x.id) order by id limit 1;
 if e is null or a is null then raise notice 'Sin matrícula elegible nueva o admin activo; usar fixtures en entorno de prueba';return;end if;
 v_code:=replace(gen_random_uuid()::text,'-','')||left(replace(gen_random_uuid()::text,'-',''),11);
 c:=public.issue_certificate_v1(e,v_code,a,null);
 repeated:=public.issue_certificate_v1(e,repeat('z',43),a,null);
 if repeated.id is distinct from c.id then raise exception 'Emisión no idempotente';end if;
 begin
  perform public.revoke_certificate_v1(c.id,a,'corto');
  raise exception 'Aceptó un motivo inválido';
 exception when sqlstate 'CE400' then null;end;
 c:=public.revoke_certificate_v1(c.id,a,'Verificación manual temporal de revocación');
 replacement:=public.issue_certificate_v1(e,replace(gen_random_uuid()::text,'-','')||left(replace(gen_random_uuid()::text,'-',''),11),a,c.id);
 if replacement.regenerated_from is distinct from c.id or replacement.verification_code=c.verification_code then raise exception 'Regeneración incorrecta';end if;
 if (select count(*) from public.certificates where enrollment_id=e and status='vigente')<>1 then raise exception 'Más de un vigente';end if;
 raise notice 'Emisión, motivo, revocación, regeneración e idempotencia correctos; se revierten al final';
end $$;
-- Cuatro CASCADE y dos RESTRICT; consultar también en una instalación 096 ya aplicada.
select conrelid::regclass tabla,conname,pg_get_constraintdef(oid) definicion
from pg_constraint where contype='f' and conrelid in ('public.certificates'::regclass,'public.certificate_events'::regclass);

do $$ begin
 if (select count(*) from pg_constraint where contype='f' and conrelid in ('public.certificates'::regclass,'public.certificate_events'::regclass) and confdeltype='c')<>4
 or (select count(*) from pg_constraint where contype='f' and conrelid in ('public.certificates'::regclass,'public.certificate_events'::regclass) and confdeltype='r')<>2 then
 raise exception '096: se esperan cuatro FK CASCADE y dos RESTRICT';end if;
end $$;
rollback;
