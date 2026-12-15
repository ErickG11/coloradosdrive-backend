import assert from 'node:assert/strict';
import { EmbeddedPostgres } from '../helpers/embeddedPostgres';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { newVerificationCode } from '../../src/services/certificate.service';

// PostgreSQL en memoria con datos sintéticos: no se conecta ni aplica SQL a Supabase.
const student = '10000000-0000-4000-8000-000000000001';
const admin = '10000000-0000-4000-8000-000000000002';
const enrollment = '20000000-0000-4000-8000-000000000001';
let db: EmbeddedPostgres;
async function eligibility(): Promise<{
  eligible: boolean;
  exams: { approved: number; required: number };
  payments: { fulfilled: boolean; balance: number | null };
  practice: { attendedHours: number };
}> {
  return (
    await db.query<{ value: Awaited<ReturnType<typeof eligibility>> }>(
      'select public.certificate_eligibility_v1($1) value',
      [enrollment],
    )
  ).rows[0].value;
}
async function issue(from: string | null = null): Promise<{
  id: string | null;
  verification_code: string;
  status: string;
  regenerated_from: string | null;
}> {
  return (
    await db.query<{
      id: string | null;
      verification_code: string;
      status: string;
      regenerated_from: string | null;
    }>('select * from public.issue_certificate_v1($1,$2,$3,$4)', [
      enrollment,
      newVerificationCode(),
      from ? admin : null,
      from,
    ])
  ).rows[0];
}
beforeAll(async () => {
  db = new EmbeddedPostgres();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema private;
    create type public.course_type as enum ('A','B');
    create table users(id uuid primary key, nombre_completo text, rol text, activo boolean);
    create table courses(id uuid primary key,tipo course_type);
    create table enrollments(id uuid primary key,student_id uuid references users,course_id uuid references courses,course_type course_type,cohort_id uuid,monto_total numeric,monto_abonado numeric,horas_practica_objetivo integer);
    create table course_subjects(id uuid primary key,course_id uuid references courses);
    create table exams(id uuid primary key,type text);
    create table subject_items(subject_id uuid,exam_id uuid,kind text);
    create table exam_attempts(exam_id uuid,student_id uuid,status text,passed boolean);
    create table practice_slots(student_id uuid,cohort_id uuid,status text,attended boolean,duration_minutes integer);
    create table notifications(id uuid primary key default gen_random_uuid(),user_id uuid,tipo text constraint notifications_tipo_check check(tipo in ('plan_cambiado')),titulo text,mensaje text,email_status text);
    grant usage on schema public to anon,authenticated,service_role;
    grant select,insert on all tables in schema public to service_role;
    grant update(monto_abonado) on public.enrollments to service_role;
  `);
  await db.exec(
    readFileSync(resolve(__dirname, '../../migrations/096_certificados_graduacion.sql'), 'utf8'),
  );
  await db.exec(`
    insert into users values('${student}','Alumno de Prueba','estudiante',true),('${admin}','Administrador','admin',true);
    insert into courses values('30000000-0000-4000-8000-000000000001','A'),('30000000-0000-4000-8000-000000000002','B');
    insert into enrollments values('${enrollment}','${student}','30000000-0000-4000-8000-000000000001','A','40000000-0000-4000-8000-000000000001',100,100,10);
    insert into course_subjects values('50000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001'),('50000000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000001'),('50000000-0000-4000-8000-000000000003','30000000-0000-4000-8000-000000000002');
    insert into exams values('60000000-0000-4000-8000-000000000001','definitivo'),('60000000-0000-4000-8000-000000000002','definitivo'),('60000000-0000-4000-8000-000000000003','practica');
    insert into subject_items values('50000000-0000-4000-8000-000000000001','60000000-0000-4000-8000-000000000001','examen'),('50000000-0000-4000-8000-000000000002','60000000-0000-4000-8000-000000000002','examen'),('50000000-0000-4000-8000-000000000002','60000000-0000-4000-8000-000000000003','examen');
    insert into exam_attempts values('60000000-0000-4000-8000-000000000001','${student}','completado',true),('60000000-0000-4000-8000-000000000002','${student}','completado',true),('60000000-0000-4000-8000-000000000003','${student}','completado',true);
    insert into practice_slots values('${student}','40000000-0000-4000-8000-000000000001','completado',true,600),('${student}','40000000-0000-4000-8000-000000000001','completado',false,600);
  `);
}, 30000);
beforeEach(async () => {
  await db.exec(
    `truncate certificates,certificate_events,notifications; update enrollments set monto_total=100,monto_abonado=100,horas_practica_objetivo=10,course_type='A'; update exam_attempts set passed=true; truncate practice_slots; insert into practice_slots values('${student}','40000000-0000-4000-8000-000000000001','completado',true,600),('${student}','40000000-0000-4000-8000-000000000001','completado',false,600); update users set nombre_completo='Alumno de Prueba' where id='${student}';`,
  );
});
afterAll(async () => {
  await db.close();
});

describe('RF-07: requisitos y operaciones SQL reales sobre fixtures en memoria', () => {
  it('cumple exactamente 10 horas y saldo cero; no exige materias del otro tipo', async () => {
    expect(await eligibility()).toMatchObject({
      eligible: true,
      exams: { approved: 2, required: 2 },
      payments: { fulfilled: true, balance: 0 },
      practice: { attendedHours: 10 },
    });
  });
  it('falta un definitivo aunque haya aprobado la práctica de esa materia', async () => {
    await db.exec(
      "update exam_attempts set passed=false where exam_id='60000000-0000-4000-8000-000000000002'",
    );
    expect(await eligibility()).toMatchObject({ eligible: false, exams: { approved: 1 } });
    expect((await issue()).id).toBeNull();
  });
  it('saldo de un centavo impide emitir; el descuento no se resta por segunda vez', async () => {
    await db.exec('update enrollments set monto_abonado=99.99');
    expect(await eligibility()).toMatchObject({ eligible: false, payments: { balance: 0.01 } });
  });
  it('un minuto pendiente impide emitir y las horas no asistidas no suman', async () => {
    await db.exec('update practice_slots set duration_minutes=599 where attended');
    expect(await eligibility()).toMatchObject({ eligible: false });
  });
  it('objetivo o precio desconocido no se convierte en cero', async () => {
    await db.exec('update enrollments set horas_practica_objetivo=null,monto_total=null');
    expect(await eligibility()).toMatchObject({
      eligible: false,
      payments: { fulfilled: false, balance: null },
    });
  });
  it('sin materias no aprueba por vacuidad', async () => {
    await db.exec("update enrollments set course_type='B'");
    expect(await eligibility()).toMatchObject({ eligible: false });
  });
  it('abono desconocido conserva saldo null y no habilita emisión', async () => {
    await db.exec('update enrollments set monto_abonado=null');
    expect(await eligibility()).toMatchObject({
      eligible: false,
      payments: { fulfilled: false, balance: null },
    });
  });
  it('matrículas ambiguas en una cohorte no comparten las mismas horas', async () => {
    const other = '20000000-0000-4000-8000-000000000002';
    await db.exec(
      `insert into enrollments select '${other}',student_id,course_id,course_type,cohort_id,monto_total,monto_abonado,horas_practica_objetivo from enrollments where id='${enrollment}'`,
    );
    expect(await eligibility()).toMatchObject({
      eligible: false,
      practice: { attendedHours: null, requiresReview: true },
    });
    await db.exec(`delete from enrollments where id='${other}'`);
  });
  it('dos llamadas simultáneas producen un certificado, un evento y un aviso', async () => {
    const [a, b] = await Promise.all([issue(), issue()]);
    expect(a.id).toBeTruthy();
    expect(a.id).toBe(b.id);
    const counts = await db.query(
      'select (select count(*)::int from certificates) certificates,(select count(*)::int from certificate_events) events,(select count(*)::int from notifications) notifications',
    );
    expect(counts.rows[0]).toEqual({ certificates: 1, events: 1, notifications: 1 });
    expect((await issue()).id).toBe(a.id);
  });
  it('revocar exige motivo y actor administrador también en SQL', async () => {
    const c = await issue();
    await expect(
      db.query('select public.revoke_certificate_v1($1,$2,$3)', [c.id, admin, 'corto']),
    ).rejects.toThrow('CERTIFICATE_REASON_REQUIRED');
    await expect(
      db.query('select public.revoke_certificate_v1($1,$2,$3)', [
        c.id,
        student,
        'Motivo suficientemente largo',
      ]),
    ).rejects.toThrow('CERTIFICATE_FORBIDDEN');
  });
  it('regenerar revoca y enlaza; el código cambia y no puede bifurcar la cadena', async () => {
    const old = await issue();
    assert.ok(old.id, 'Se esperaba el certificado original');
    const next = await issue(old.id);
    expect(next.id).not.toBe(old.id);
    expect(next.verification_code).not.toBe(old.verification_code);
    expect(next.regenerated_from).toBe(old.id);
    expect(
      (await db.query('select status from certificates where id=$1', [old.id])).rows[0],
    ).toEqual({ status: 'revocado' });
    await expect(issue(old.id)).rejects.toThrow('CERTIFICATE_ALREADY_REGENERATED');
  });
  it('si falla la nueva fila, la revocación y sus eventos se revierten juntos', async () => {
    const old = await issue();
    await expect(
      db.query('select public.issue_certificate_v1($1,$2,$3,$4)', [
        enrollment,
        'invalido',
        admin,
        old.id,
      ]),
    ).rejects.toThrow();
    expect(
      (await db.query('select status from certificates where id=$1', [old.id])).rows[0],
    ).toEqual({ status: 'vigente' });
    expect((await db.query('select count(*)::int n from certificate_events')).rows[0]).toEqual({
      n: 1,
    });
  });
  it('cambios posteriores no revocan y el snapshot no cambia', async () => {
    const c = await issue();
    await db.exec(
      "update enrollments set monto_abonado=0;update users set nombre_completo='Nuevo nombre';update practice_slots set attended=false;",
    );
    expect(
      (await db.query('select full_name,status from certificates where id=$1', [c.id])).rows[0],
    ).toEqual({ full_name: 'Alumno de Prueba', status: 'vigente' });
    await db.exec('update practice_slots set attended=true');
  });
  it('revocado no se reemite automáticamente, pero puede regenerarlo el administrador', async () => {
    const c = await issue();
    assert.ok(c.id, 'Se esperaba un certificado antes de revocarlo');
    await db.query('select public.revoke_certificate_v1($1,$2,$3)', [
      c.id,
      admin,
      'Corrección administrativa necesaria',
    ]);
    expect((await issue()).id).toBeNull();
    expect((await issue(c.id)).regenerated_from).toBe(c.id);
  });
  it('RLS y privilegios excluyen anon y authenticated; el servicio sí ejecuta las RPC', async () => {
    for (const role of ['anon', 'authenticated']) {
      const r = await db.query(
        "select has_table_privilege($1,'public.certificates','SELECT') access,has_function_privilege($1,'public.issue_certificate_v1(uuid,text,uuid,uuid)','EXECUTE') execute",
        [role],
      );
      expect(r.rows[0]).toEqual({ access: false, execute: false });
    }
    const rls = await db.query<{ relrowsecurity: boolean }>(
      "select relrowsecurity from pg_class where oid in ('public.certificates'::regclass,'public.certificate_events'::regclass)",
    );
    expect(rls.rows.every((r) => r.relrowsecurity)).toBe(true);
    await db.exec('set role service_role');
    expect((await issue()).id).toBeTruthy();
    await db.exec('reset role');
  });
  it('el borrado definitivo existente elimina certificados regenerados y eventos, conservando al administrador', async () => {
    const old = await issue();
    assert.ok(old.id, 'Se esperaba el certificado original');
    await issue(old.id);
    await db.exec('begin');
    try {
      await db.exec(`
        create type public.user_role as enum('estudiante','admin','instructor');
        create table student_deletion_operations(student_id uuid primary key,phase text,status text,updated_at timestamptz,data_deleted_by uuid,data_deleted_at timestamptz);
        create table payments(student_id uuid,estado text);
        create table solicitudes_inscripcion(id uuid,student_id uuid);
        create table solicitud_documentos(id uuid,solicitud_id uuid,storage_path text);
        alter table exam_attempts add column id uuid;
        create table attempt_answers(attempt_id uuid);
        create table practice_slot_cancellations(student_id uuid);
        create table practice_ratings(student_id uuid);
        alter table practice_slots add column id uuid,add column scheduled_at timestamptz,add column confirmed_at timestamptz,add column confirmation_notified_at timestamptz,add column release_notified_at timestamptz;
        create table enrollment_documents(enrollment_id uuid);
        create table manual_enrollment_operations(student_id uuid);
        create table student_practice_recovery(student_id uuid);
        create table material_progress(student_id uuid);
        create table item_access_rules(student_id uuid,target_type text);
        insert into student_deletion_operations values('${student}','storage','pendiente',now(),null,null);
        update users set activo=false where id='${student}';
      `);
      const guards = readFileSync(
        resolve(__dirname, '../../migrations/026_estudiantes_eliminacion.sql'),
        'utf8',
      );
      for (const name of ['assert_student_not_deleting', 'guard_student_deletion_write']) {
        const begin = guards.indexOf('create function private.' + name + '(');
        await db.exec(guards.slice(begin, guards.indexOf('end $$;', begin) + 7));
      }
      await db.exec(
        'create trigger enrollments_deletion_guard before insert on enrollments for each row execute function private.guard_student_deletion_write()',
      );
      await db.exec('savepoint blocked_write');
      await expect(
        db.exec(
          `insert into enrollments select '20000000-0000-4000-8000-000000000009',student_id,course_id,course_type,cohort_id,monto_total,monto_abonado,horas_practica_objetivo from enrollments`,
        ),
      ).rejects.toThrow('eliminación pendiente');
      await db.exec('rollback to savepoint blocked_write');
      // Ejecuta el cuerpo real vigente desde 060, con la ampliación de contenido de 066b.
      const source = readFileSync(
        resolve(__dirname, '../../migrations/060_alumno_pagos_atomicos.sql'),
        'utf8',
      );
      const match = /create or replace function public\.delete_student_data\([\s\S]*?end \$\$;/i.exec(
        source,
      );
      assert.ok(match, 'No se encontró delete_student_data en la migración 060');
      await db.exec(
        match[0].replace(
          '  delete from public.exam_attempts where student_id=p_student;',
          '  delete from public.exam_attempts where student_id=p_student; delete from public.material_progress where student_id=p_student; delete from public.item_access_rules where student_id=p_student;',
        ),
      );
      const result = await db.query<{ value: { phase: string } }>(
        'select public.delete_student_data($1,$2,now(),array[]::text[]) value',
        [admin, student],
      );
      expect(result.rows[0].value.phase).toBe('auth');
      expect((await db.query('select count(*)::int n from certificates')).rows[0]).toEqual({
        n: 0,
      });
      expect((await db.query('select count(*)::int n from certificate_events')).rows[0]).toEqual({
        n: 0,
      });
      expect((await db.query('select id from users')).rows).toEqual([{ id: admin }]);
    } finally {
      await db.exec('rollback');
    }
  });
  it('verificación operativa termina en rollback y rollback restaura la restricción anterior', async () => {
    await db.exec(
      readFileSync(
        resolve(__dirname, '../../docs/operations/certificado-096-verificacion.sql'),
        'utf8',
      ),
    );
    expect((await db.query('select count(*)::int n from certificates')).rows[0]).toEqual({ n: 0 });
    await db.exec(
      readFileSync(
        resolve(__dirname, '../../docs/operations/certificado-096-rollback.sql'),
        'utf8',
      ),
    );
    expect((await db.query("select to_regclass('public.certificates') missing")).rows[0]).toEqual({
      missing: null,
    });
    expect(
      (
        await db.query(
          "select pg_get_constraintdef(oid) def from pg_constraint where conname='notifications_tipo_check'",
        )
      ).rows[0],
    ).toMatchObject({ def: expect.not.stringContaining('certificado_emitido') });
  });
});
