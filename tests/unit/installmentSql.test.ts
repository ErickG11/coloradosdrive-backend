import { EmbeddedPostgres } from '../helpers/embeddedPostgres';
import { enrollmentSql, setupEnrollmentDatabase } from '../helpers/enrollmentDatabase';

// PostgreSQL en memoria con la cadena real hasta 098; no toca Supabase.
jest.setTimeout(180000);
let db: EmbeddedPostgres;
const actor = '10000000-0000-0000-0000-000000000001';
const student = '10000000-0000-0000-0000-000000000002';
const other = '10000000-0000-0000-0000-000000000003';
const enrollment = '40000000-0000-0000-0000-000000000001';
const hex = (c: string) => c.repeat(64);
const uuid = (n: number) => `80000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

async function one<T>(sql: string, params: unknown[] = []): Promise<T> {
  return (await db.query<{ v: T }>(`select (${sql}) as v`, params)).rows[0].v;
}
const cuotas = async () =>
  (
    await db.query<{ id: string; monto: number; abonado: number; origen: string }>(
      `select id,monto_centavos::int monto,abonado_centavos::int abonado,origen
       from payment_installments where anulada_at is null order by vence_el,numero`,
    )
  ).rows;
const pendientes = async () => (await cuotas()).filter((c) => c.abonado < c.monto);
const schedule = (items: [number, string][]) =>
  db.query('select set_payment_installments($1,$2,$3::jsonb)', [
    actor,
    enrollment,
    JSON.stringify(items.map(([montoCentavos, vence]) => ({ montoCentavos, vence }))),
  ]);
async function begin(installment: string, attempt: number, by = student): Promise<string> {
  return (
    await one<{ id: string }>('begin_installment_payment($1,$2,$3,$4,0)', [
      by,
      installment,
      'kushki',
      uuid(attempt),
    ])
  ).id;
}
const confirm = (id: string, result: string, total: number, event: string) =>
  one<{ estado: string }>('confirm_student_payment($1,$2,$3,$4,$5,$6,$7,$8)', [
    id,
    'kushki',
    `tk-${id.slice(-6)}-${event}`,
    result,
    total,
    'USD',
    hex(event),
    hex(event),
  ]);
const saldo = () =>
  one<number>('select round((monto_total-monto_abonado)*100)::int from enrollments where id=$1', [
    enrollment,
  ]);

let baseline: Uint8Array;
beforeAll(async () => {
  const base = new EmbeddedPostgres({ btreeGist: true });
  await setupEnrollmentDatabase(base, '094', { includeSeed: true });
  await base.exec(enrollmentSql('migrations/097_comprobantes_pago.sql'));
  await base.exec(enrollmentSql('migrations/098_cuotas_pago_en_linea.sql'));
  await base.exec(`insert into auth.users(id) values('${actor}'),('${student}'),('${other}');
    insert into public.users(id,cedula,nombre_completo,rol,activo,status,debe_cambiar_password) values
     ('${actor}','0000000001','Admin','admin',true,'activo',false),
     ('${student}','0000000002','Alumna','estudiante',true,'activo',false),
     ('${other}','0000000003','Otro','estudiante',true,'activo',false);
    insert into public.enrollment_admin_permissions(admin_id,permission,reason,granted_by)
     values('${actor}','view_payments_invoices','prueba','${actor}') on conflict do nothing;
    insert into public.cohorts(id,course_id,nombre,precio,cupo_maximo,fecha_inicio_matricula,fecha_fin_matricula,fecha_inicio_curso,fecha_fin_curso)
     select '30000000-0000-0000-0000-000000000001',id,'Cuotas',300,30,'2026-01-01','2035-01-01','2035-01-01','2035-02-01' from public.courses where tipo='A' limit 1;
    insert into public.enrollments(id,student_id,course_id,course_type,cohort_id,status,origen,etapa_inscripcion,monto_total,monto_abonado,horas_practica_objetivo,practice_plan,practice_start_date,practice_end_date,access_end_date,individual_dates_source,individual_dates_guard_ready,paid_amount_centavos)
     select '${enrollment}','${student}',id,'A','30000000-0000-0000-0000-000000000001','activo','manual','activa',300,100,15,'{"horas":15,"fechas":["2035-01-01","2035-01-02","2035-01-03"]}','2035-01-01','2035-01-03','2035-01-03','practice_plan',true,10000 from public.courses where tipo='A' limit 1;`);
  baseline = await base.snapshot();
  await base.close();
});
beforeEach(() => {
  db = new EmbeddedPostgres({ btreeGist: true, snapshot: baseline });
});
afterEach(async () => {
  await db.close();
});

it('registra el abono inicial como cuota pagada y exige que el cronograma sume el saldo', async () => {
  expect(await cuotas()).toMatchObject([{ monto: 10000, abonado: 10000, origen: 'abono' }]);
  await expect(schedule([[15000, '2035-01-01']])).rejects.toThrow('sumar el saldo');
  await expect(schedule([[20000, '2000-01-01']])).rejects.toThrow('Cuota inválida');
  await schedule([
    [10000, '2035-01-01'],
    [10000, '2035-02-01'],
  ]);
  expect(await pendientes()).toHaveLength(2);
  expect(await one('select count(*)::int from payment_installment_events')).toBe(1);
});

it('aplica el efectivo a la cuota más antigua y no modifica las que ya tienen abono', async () => {
  await schedule([
    [10000, '2035-01-01'],
    [10000, '2035-02-01'],
  ]);
  await db.query('update enrollments set monto_abonado=monto_abonado+150 where id=$1', [
    enrollment,
  ]);
  expect((await cuotas()).map((c) => c.abonado)).toEqual([10000, 10000, 5000]);
  // La cuota con abono parcial queda fija: nada más cabe sobre el saldo restante.
  await expect(schedule([[1000, '2035-03-01']])).rejects.toThrow('sumar el saldo');
  await schedule([]);
  expect(await pendientes()).toMatchObject([{ monto: 10000, abonado: 5000 }]);
  // Corrección a la baja: se revierte desde el vencimiento más reciente.
  await db.query('update enrollments set monto_abonado=monto_abonado-50 where id=$1', [enrollment]);
  expect((await cuotas()).map((c) => c.abonado)).toEqual([10000, 10000, 0]);
});

it('el pago de cuota solo cambia el saldo al confirmar, una vez, con comprobante y aviso', async () => {
  await schedule([
    [10000, '2035-01-01'],
    [10000, '2035-02-01'],
  ]);
  const second = (await pendientes())[1];
  await expect(begin(second.id, 1, other)).rejects.toThrow('Cuota no encontrada');
  const id = await begin(second.id, 2);
  expect(await one('claim_payment_dispatch($1)', [id])).toBe(true);
  expect(await one('claim_payment_dispatch($1)', [id])).toBe(false);
  await expect(begin((await pendientes())[0].id, 3)).rejects.toThrow('pendiente o en revisión');
  await expect(schedule([[20000, '2035-03-01']])).rejects.toThrow('en curso');
  expect(await saldo()).toBe(20000);
  expect((await confirm(id, 'aprobado', 10000, 'a')).estado).toBe('aprobado');
  expect((await confirm(id, 'aprobado', 10000, 'a')).estado).toBe('aprobado');
  expect(await saldo()).toBe(10000);
  expect((await cuotas()).map((c) => c.abonado)).toEqual([10000, 0, 10000]);
  expect(await one('select count(*)::int from payment_receipts where payment_id=$1', [id])).toBe(1);
  expect(
    await one(
      "select count(*)::int from notifications where user_id=$1 and titulo='Pago registrado'",
      [student],
    ),
  ).toBeGreaterThan(0);
  expect(
    await one(
      'select sum(monto_centavos)::int from payment_installment_allocations where payment_id=$1',
      [id],
    ),
  ).toBe(10000);
});

it('rechazo no toca saldo; monto distinto o cuota ya pagada en efectivo quedan en revisión', async () => {
  await schedule([[20000, '2035-01-01']]);
  const [cuota] = await pendientes();
  const rejected = await begin(cuota.id, 1);
  await db.query('select claim_payment_dispatch($1)', [rejected]);
  expect((await confirm(rejected, 'rechazado', 20000, 'b')).estado).toBe('rechazado');
  const wrong = await begin(cuota.id, 2);
  await db.query('select claim_payment_dispatch($1)', [wrong]);
  await db.query('update enrollments set monto_abonado=monto_abonado+200 where id=$1', [
    enrollment,
  ]);
  expect((await confirm(wrong, 'aprobado', 20000, 'c')).estado).toBe('revision');
  expect(await saldo()).toBe(0);
});

it('un intento sin enviar se reemplaza y un cronograma desactualizado bloquea el pago', async () => {
  await schedule([
    [10000, '2035-01-01'],
    [10000, '2035-02-01'],
  ]);
  const [a, b] = await pendientes();
  const stale = await begin(a.id, 1);
  await begin(b.id, 2);
  expect(await one('select estado from payments where id=$1', [stale])).toBe('rechazado');
  await db.query('update enrollments set monto_total=350 where id=$1', [enrollment]);
  await expect(begin(a.id, 3)).rejects.toThrow('desactualizado');
});

it('avisa cuotas vencidas sin duplicar y la conciliación nunca cambia estado ni saldo', async () => {
  await schedule([[20000, '2035-01-01']]);
  await db.exec("update payment_installments set vence_el='2000-01-01' where abonado_centavos=0");
  expect(await one('notify_overdue_installments()')).toBe(1);
  await one('notify_overdue_installments()');
  expect(
    await one("select count(*)::int from notifications where domain_code='CUOTA_VENCIDA'"),
  ).toBe(1);
  const id = await begin((await pendientes())[0].id, 1);
  await db.query('select claim_payment_dispatch($1)', [id]);
  const token = uuid(9);
  await db.query(
    "update payments set reconciliation_token=$2,reconciliation_lease_until=now()+interval '1 minute' where id=$1",
    [id, token],
  );
  expect(await one("finish_payment_reconciliation($1,$2,'REQUIERE_WEBHOOK')", [id, token])).toBe(
    true,
  );
  expect(await one('select estado from payments where id=$1', [id])).toBe('pendiente');
  expect(await saldo()).toBe(20000);
  expect(
    await one(
      "select count(*)::int from notifications where domain_code='PAGO_SIN_WEBHOOK' and domain_resolved_at is null",
    ),
  ).toBe(1);
  await confirm(id, 'aprobado', 20000, 'd');
  expect(
    await one(
      "select count(*)::int from notifications where domain_code='PAGO_SIN_WEBHOOK' and domain_resolved_at is null",
    ),
  ).toBe(0);
});

it('el correo del comprobante se reclama una sola vez y el total reservado funciona como service_role', async () => {
  await db.query('update enrollments set monto_abonado=monto_abonado+10 where id=$1', [enrollment]);
  const receipt = await one<string>(
    'select id from payment_receipts where correo_pendiente order by numero desc limit 1',
  );
  await db.exec('set role service_role');
  try {
    expect(await one('claim_receipt_email($1)', [receipt])).toBe(true);
    expect(await one('claim_receipt_email($1)', [receipt])).toBe(false);
    await db.query('select finish_receipt_email($1,true)', [receipt]);
    await schedule([[19000, '2035-01-01']]);
    const id = await begin((await pendientes())[0].id, 1);
    await db.query('select claim_payment_dispatch($1)', [id]);
    expect(await one("set_payment_terms($1,3,0,'003','Diferido',0,0)", [id])).toBe(false);
    expect((await confirm(id, 'aprobado', 19000, 'e')).estado).toBe('aprobado');
  } finally {
    await db.exec('reset role');
  }
});

it('la reversión restaura las funciones anteriores y conserva el historial', async () => {
  await db.exec(enrollmentSql('docs/operations/cuotas-098-rollback.sql'));
  await db.query('update enrollments set monto_abonado=monto_abonado+10 where id=$1', [enrollment]);
  expect(await one('select count(*)::int from payment_installments')).toBe(1);
  expect(await one("select to_regprocedure('public.notify_overdue_installments()') is null")).toBe(
    true,
  );
});

it('preflight y verificación se ejecutan sin escribir', async () => {
  await db.exec(enrollmentSql('docs/operations/cuotas-098-verificacion.sql'));
  expect(await one('select count(*)::int from payment_installments')).toBe(1);
});

it('el pago total de la inscripción queda asociado a una cuota', async () => {
  // Reproduce el orden de la confirmación real sin montar la reserva completa.
  await db.exec(`alter table payments drop constraint payments_reservation_id_fkey;
    update enrollments set monto_abonado=0 where id='${enrollment}';
    delete from payment_installments;
    insert into payments(id,student_id,enrollment_id,reservation_id,attempt_key,proveedor,subtotal_centavos,recargo_centavos,total_centavos)
     values('${uuid(1)}','${student}','${enrollment}','${uuid(2)}','${uuid(3)}','kushki',30000,0,30000);
    begin;
    update enrollments set monto_abonado=300 where id='${enrollment}';
    update payments set estado='aprobado' where id='${uuid(1)}';
    commit;`);
  expect(await cuotas()).toMatchObject([{ monto: 30000, abonado: 30000 }]);
  expect(
    await one(
      'select sum(monto_centavos)::int from payment_installment_allocations where payment_id=$1',
      [uuid(1)],
    ),
  ).toBe(30000);
});
