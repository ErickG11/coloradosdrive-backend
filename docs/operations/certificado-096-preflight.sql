-- SOLO LECTURA. Ejecutar manualmente antes de 096. No publica nombres ni documentos.
select to_regclass('public.certificates') is null as tabla_certificados_libre,
 to_regclass('public.certificate_events') is null as tabla_eventos_libre,
 to_regclass('public.course_subjects') is not null as materias_disponibles,
 to_regclass('public.subject_items') is not null as relaciones_disponibles,
 to_regclass('public.notifications') is not null as bandeja_disponible;
-- Todos los resultados anteriores deben ser true.
select n.nspname,p.proname,pg_get_function_identity_arguments(p.oid) argumentos,
 pg_get_function_result(p.oid) resultado
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.proname in ('certificate_eligibility_v1','issue_certificate_v1','revoke_certificate_v1');
-- Esperado: cero filas. Si existe una función remota, detener y revisar su contrato; 096 no la sobreescribe.
select pg_get_constraintdef(oid) tipos_actuales from pg_constraint
where conrelid='public.notifications'::regclass and conname='notifications_tipo_check';
-- Debe devolver una fila; 096 conserva esta expresión para rollback.
select c.tipo,count(*) materias,
 count(*) filter(where not exists(select 1 from public.subject_items i join public.exams x on x.id=i.exam_id
 where i.subject_id=s.id and x.type='definitivo')) materias_sin_definitivo
from public.course_subjects s join public.courses c on c.id=s.course_id group by c.tipo;
-- Revisar materias sin definitivo: impedirán certificar, incluso si están despublicadas.
select count(*) filter(where monto_total is null) total_desconocido,
 count(*) filter(where horas_practica_objetivo is null or horas_practica_objetivo<=0) objetivo_desconocido,
 count(*) filter(where monto_abonado is null) abono_desconocido from public.enrollments;
-- Datos desconocidos requieren revisión, nunca se convierten en requisitos cumplidos.
select count(*) grupos_ambiguos from (select student_id,cohort_id from public.enrollments
 where cohort_id is not null group by student_id,cohort_id having count(*)>1) x;
-- Revisar grupos ambiguos: sus horas se devuelven como null, requiresReview=true; no emitir.

-- 096 ya aplicada: no volver a ejecutarla. Para contrastar la corrección manual,
-- usar el inventario de FK del archivo de verificaci?n: cuatro CASCADE y dos RESTRICT.
