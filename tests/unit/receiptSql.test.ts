import { EmbeddedPostgres } from '../helpers/embeddedPostgres';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// PostgreSQL en memoria con datos sintéticos: no se conecta ni aplica SQL a Supabase.
const student = '10000000-0000-4000-8000-000000000001';
const course = '30000000-0000-4000-8000-000000000001';
const old = '70000000-0000-4000-8000-000000000001';
let db: EmbeddedPostgres;
let sequence = 0;
const uuid = (): string => `80000000-0000-4000-8000-${String(++sequence).padStart(12, '0')}`;
async function receipts(): Promise<
  { monto_centavos: number; concepto: string; metodo: string; payment_id: string | null }[]
> {
  return (
    await db.query<Awaited<ReturnType<typeof receipts>>[number]>(
      'select monto_centavos::int,concepto,metodo,payment_id from payment_receipts order by numero',
    )
  ).rows;
}
async function enrollment(origen: string, abono: number): Promise<string> {
  const id = uuid();
  await db.query('insert into enrollments values($1,$2,$3,null,$4,$5)', [
    id,
    student,
    course,
    origen,
    abono,
  ]);
  return id;
}

beforeAll(async () => {
  db = new EmbeddedPostgres();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema private;
    create type public.course_type as enum ('A','B');
    create table users(id uuid primary key);
    create table courses(id uuid primary key, tipo course_type);
    create table enrollments(id uuid primary key, student_id uuid references users, course_id uuid references courses,
      course_type course_type, origen text, monto_abonado numeric);
    create table payments(id uuid primary key, student_id uuid references users, enrollment_id uuid references enrollments,
      reservation_id uuid, proveedor text, estado text, total_centavos bigint, recibido_centavos bigint,
      moneda text default 'USD', confirmed_at timestamptz, created_at timestamptz default now());
    create table flags(enabled boolean); insert into flags values(false);
    create function private.enrollment_rule_enabled(text) returns boolean language sql as 'select enabled from public.flags';
    grant usage on schema public, private to service_role;
    grant select,insert,update on all tables in schema public to service_role;
    grant execute on function private.enrollment_rule_enabled(text) to service_role;
    insert into users values('${student}');
    insert into courses values('${course}','B');
    insert into payments(id,student_id,proveedor,estado,total_centavos) values('${old}','${student}','manual','aprobado',5000);
  `);
  await db.exec(
    readFileSync(resolve(__dirname, '../../migrations/097_comprobantes_pago.sql'), 'utf8'),
  );
}, 30000);
beforeEach(async () => {
  await db.exec('truncate payment_receipts; delete from payments; update flags set enabled=false;');
});
afterAll(async () => {
  await db.close();
});

it('emite un solo comprobante al aprobar, también como service_role', async () => {
  const e = await enrollment('solicitud', 0);
  const id = uuid();
  await db.exec('set role service_role');
  try {
    await db.query(
      "insert into payments(id,student_id,enrollment_id,reservation_id,proveedor,estado,total_centavos) values($1,$2,$3,$4,'kushki','pendiente',18000)",
      [id, student, e, uuid()],
    );
    expect(await receipts()).toHaveLength(0);
    // Igual que la confirmación real: recibido, saldo de la matrícula y estado final.
    await db.query('update payments set recibido_centavos=18000 where id=$1', [id]);
    await db.query('update enrollments set monto_abonado=180 where id=$1', [e]);
    await db.query("update payments set estado='aprobado' where id=$1", [id]);
    await db.query("update payments set estado='aprobado' where id=$1", [id]);
  } finally {
    await db.exec('reset role');
  }
  expect(await receipts()).toEqual([
    {
      monto_centavos: 18000,
      concepto: 'Pago de matrícula · curso de conducción tipo B',
      metodo: 'kushki',
      payment_id: id,
    },
  ]);
});
it('con billing apagado registra cada abono manual y no las correcciones a la baja', async () => {
  const e = await enrollment('manual', 50);
  await db.query('update enrollments set monto_abonado=80 where id=$1', [e]);
  await db.query('update enrollments set monto_abonado=70 where id=$1', [e]);
  expect((await receipts()).map((r) => [r.monto_centavos, r.payment_id])).toEqual([
    [5000, null],
    [3000, null],
  ]);
});
it('no duplica: en línea sin origen solicitud ni con billing activo', async () => {
  const e = await enrollment('manual', 0);
  const id = uuid();
  await db.query(
    "insert into payments(id,student_id,enrollment_id,reservation_id,proveedor,estado,total_centavos,recibido_centavos) values($1,$2,$3,$4,'simulado','pendiente',9000,9000)",
    [id, student, e, uuid()],
  );
  await db.query('update enrollments set monto_abonado=90 where id=$1', [e]);
  await db.query("update payments set estado='aprobado' where id=$1", [id]);
  expect(await receipts()).toHaveLength(1);
  await db.exec('truncate payment_receipts; update flags set enabled=true;');
  await enrollment('manual', 40);
  expect(await receipts()).toHaveLength(0);
});
it('un pago rechazado no genera comprobante', async () => {
  await db.query(
    "insert into payments(id,student_id,proveedor,estado,total_centavos) values($1,$2,'kushki','rechazado',100)",
    [uuid(), student],
  );
  expect(await receipts()).toHaveLength(0);
});
