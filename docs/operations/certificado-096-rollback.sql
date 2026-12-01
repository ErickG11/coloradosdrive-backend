-- MANUAL. Volver primero al backend anterior y detener el worker de notificaciones.
-- Se niega a borrar certificados o auditoría reales: exportar/planificar retención antes de un retiro con datos.
begin;
set local lock_timeout='5s';
lock table public.certificates,public.certificate_events,public.notifications in access exclusive mode;
do $$ begin
 if exists(select 1 from public.certificates) or exists(select 1 from public.certificate_events) then
  raise exception 'ROLLBACK_096: existen certificados o auditoría; no se eliminarán automáticamente';
 end if;
end $$;
drop function public.revoke_certificate_v1(uuid,uuid,text);
drop function public.issue_certificate_v1(uuid,text,uuid,uuid);
drop function public.certificate_eligibility_v1(uuid);
drop table public.certificate_events;
drop table public.certificates;
do $$ declare expression text;begin
 select b.expression into strict expression from private.certificate_notification_backup b;
 alter table public.notifications drop constraint notifications_tipo_check;
 execute format('alter table public.notifications add constraint notifications_tipo_check check (%s)',expression);
end $$;
drop table private.certificate_notification_backup;
commit;

-- CASCADE no modifica este retiro: la guarda sigue impidiendo borrar certificados reales.
