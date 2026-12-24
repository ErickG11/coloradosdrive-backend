# RF-07: certificado digital de graduación — fase 1 backend

Implementación en `feat/certificado-backend`, únicamente en `coloradosdrive-backend-git`. La migración se entrega para aplicación manual. No se ejecutó SQL contra el proyecto Supabase ni se modificó el frontend.

## Diagnóstico previo (paso 0)

1. `certificate_eligibility_v1` no existe en las migraciones ni en los tipos anteriores: no hay contrato local que resumir; 096 crea `(p_enrollment uuid) → jsonb`.
2. El preflight detecta versiones instaladas solo en remoto; si hay una, se detiene para revisar compatibilidad, sin sobreescribirla.
3. Las materias están en `course_subjects`, enlazadas a exámenes por `subject_items`; `exams.type='definitivo'` distingue la evaluación final.
4. Aprobar es tener `exam_attempts.status='completado' AND passed=true`; se cuenta cada materia una vez, agrupando por `courses.tipo`.
5. El panel anterior consultaba definitivos por curso; RF-07 comparte ahora una definición SQL específica por materias del tipo, sin alterar ese panel.
6. `monto_total` ya es neto del descuento; el saldo es `max(0,monto_total-monto_abonado)`, sin restar descuento otra vez.
7. Los abonos manuales y los pagos confirmados en efectivo/simulación actualizan la matrícula; sumar `payments` nuevamente duplicaría importes.
8. Las prácticas cuentan minutos de `practice_slots` completados con `attended=true`, por alumno/cohorte, comparados con `horas_practica_objetivo`.
9. El objetivo actual de diez horas se conserva como dato de la matrícula; no se fija diez en el código ni se agregan cobros.
10. `practice_slots` no tiene `enrollment_id`: como el historial existente, matrículas duplicadas en una cohorte requieren revisión antes de atribuir horas.
11. Definitivos: `ExamAttemptService.gradeAndComplete`, y cierres por tiempo que devuelven `_expired_attempts` en inicio/envío/consulta de estado/imágenes.
12. Pagos: `StudentPaymentService.record`, `ManualEnrollmentDetailsService.update`, webhook Kushki y conciliación cuando el estado persistido resulta aprobado.
13. Asistencia: `PracticeSlotActionService.markAttendance`, compartido por registro y corrección mediante sus RPC existentes.
14. Correos: `EmailService(mailer)`; bandeja: `notifications`, `claim_notification_email` y `finish_notification_email`, procesados por el cron de prácticas.
15. PDFKit y sus tipos ya estaban instalados; se agregan qrcode y sus tipos. El certificado de estudios existente pertenece a inscripción, no a graduación.

## Reglas y decisiones

La matrícula debe cumplir simultáneamente los tres requisitos: definitivo aprobado de todas las materias del tipo, saldo pendiente cero y minutos asistidos suficientes. Una materia sin definitivo aprobado impide emitir, aunque esté despublicada; el catálogo se revisa con el preflight. No se exige entregar documentos ni tener una fecha de fin de curso para emitir: esas no son condiciones de RF-07.

Los valores desconocidos permanecen `null` y no habilitan emisión. Si hay varias matrículas del mismo alumno/cohorte, `practice.requiresReview=true` y sus minutos/horas son `null`; nunca se inventan cifras ni se cuentan dos veces. Los intentos académicos tampoco tienen `enrollment_id`: se reutilizan los aprobados del alumno por materia del tipo, según el modelo actual.

`CertificateService.tryIssueCertificate(enrollmentId)` consulta elegibilidad y llama a una RPC que la vuelve a comprobar bajo bloqueo de la matrícula. El índice parcial protege un vigente por matrícula. Certificado, evento y aviso de bandeja con correo pendiente se confirman o revierten juntos. Los ganchos capturan errores con `logSafeError`, sin cambiar el éxito de la operación original.

El correo se entrega de forma asíncrona por el worker existente (cron de prácticas, cada minuto), con el mismo Message-ID y hasta tres intentos. Debe estar activo el cron (`DISABLE_CRON` desactivado) y configurado el mailer. Un fallo SMTP no pierde el certificado ni el aviso. Una caída antes de invocar la evaluación se recupera mediante el endpoint administrativo; no se agrega otro cron ni un barrido masivo de certificados históricos.

Una revocación requiere motivo de 10 a 500 caracteres. Cambiar después pagos o asistencia no revoca. Otro evento automático tampoco deshace la revocación del administrador. Para reemplazar un certificado se usa regeneración: exige elegibilidad actual, crea otro código, revoca el anterior si seguía vigente con motivo fijo «Regeneración administrativa del certificado», enlaza ambas filas y conserva la fecha original de graduación. Una segunda regeneración del mismo origen devuelve 409; debe usarse el último reemplazo.

Los códigos usan 32 bytes aleatorios (256 bits) en base64url, 43 caracteres. La verificación pública acepta ese formato y no diferencia mediante el cuerpo HTTP entre ausentes y mal formados. Las tablas y RPC solo están disponibles para `service_role`; RLS está activado sin políticas de cliente. Referencias de revisión: [RLS de Supabase](https://supabase.com/docs/guides/database/postgres/row-level-security) y [representación singular de PostgREST](https://docs.postgrest.org/en/stable/references/api/resource_representation.html).

Las instantáneas no cambian cuando se edita el perfil. Las FK restrictivas conservan certificados y auditoría: eliminar físicamente una matrícula o usuario con certificados requiere una decisión de retención, no un borrado en cascada.

El PDF muestra, bajo el nombre, el documento de identidad del alumno (`users`), leído al generarlo
(CD-365). No se guarda en `certificates` y la verificación pública nunca lo devuelve.

## Variables y dependencias

`FRONTEND_PUBLIC_URL` es la URL base pública, sin query, fragmento ni credenciales. Ejemplo ficticio: `https://escuela.example.invalid`. El QR apunta a `{FRONTEND_PUBLIC_URL}/verificar/{verification_code}`. Si falta o es inválida, la descarga responde 503, sin impedir la emisión ni el arranque del backend.

Se conserva `FRONTEND_URL` para el enlace al área del alumno en los correos y las variables existentes del mailer. No se agregan claves ni buckets. `pdfkit` y `@types/pdfkit` ya existían; solo se incorporan `qrcode` y `@types/qrcode`. Se versiona `package-lock.json` porque ya estaba seguido por Git y no está excluido.

El PDF A4 horizontal usa rojo y blanco, nombre de la escuela, nombre del alumno, curso, fecha, código visible y QR. Se produce en memoria bajo demanda. La descarga administrativa de un revocado incluye marca REVOCADO. No hay archivo en Storage.

## Contrato de endpoints

Todas las respuestas llevan Cache-Control: no-store. Los UUID de ejemplo son ficticios.
Autenticación privada: Authorization: Bearer <token>. Admin exige rol admin y el guard MFA global cuando está habilitado. Alumno exige rol estudiante, cuenta activa, identidad habilitada y contraseña actualizada. Los certificados siguen accesibles al terminar el acceso académico.

Tipos compartidos (definen exactamente los objetos anidados de las respuestas):

Eligibility, ejemplo completo:
{"enrollmentId":"20000000-0000-4000-8000-000000000001","eligible":true,"exams":{"fulfilled":true,"approved":4,"required":4},"payments":{"fulfilled":true,"balance":0},"practice":{"fulfilled":true,"attendedMinutes":600,"attendedHours":10,"requiredHours":10,"requiresReview":false}}

Certificate, ejemplo completo vigente:
{"id":"10000000-0000-4000-8000-000000000001","enrollment_id":"20000000-0000-4000-8000-000000000001","student_id":"30000000-0000-4000-8000-000000000001","full_name":"María Pérez","course_type":"B","graduation_date":"2026-12-01","verification_code":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","status":"vigente","issued_at":"2026-12-01T15:00:00+00:00","revoked_at":null,"revoked_by":null,"revoke_reason":null,"regenerated_from":null}

Certificate revocado conserva todos esos campos y cambia:
status="revocado", revoked_at=fecha ISO, revoked_by=UUID del admin y revoke_reason=motivo.
Certificate regenerado es una fila vigente con id/código/issued_at nuevos y regenerated_from=UUID del anterior; conserva graduation_date y toma el perfil actual.
Los tipos A/B son cadenas; fechas de graduación YYYY-MM-DD; fechas de auditoría ISO; importes en dólares y horas/minutos numéricos.

1. GET /certificates/me
   Rol: estudiante. Entrada: sin cuerpo ni parámetros.
   200: array de objetos {"eligibility":Eligibility,"certificate":Certificate|null}, uno por matrícula. Sin matrículas: [].
   Ejemplo JSON exacto con matrícula pendiente:
   [{"eligibility":{"enrollmentId":"20000000-0000-4000-8000-000000000001","eligible":false,"exams":{"fulfilled":false,"approved":3,"required":4},"payments":{"fulfilled":true,"balance":0},"practice":{"fulfilled":true,"attendedMinutes":600,"attendedHours":10,"requiredHours":10,"requiresReview":false}},"certificate":null}]
   Errores: 401, 403, 503. Un certificado vigente puede seguir presente aunque los requisitos actuales ya no se cumplan.
   certificate es el más reciente de la matrícula: el vigente o, si no queda ninguno, el revocado, con revoked_by y revoke_reason en null.

2. GET /certificates/:id/pdf
   Rol: estudiante propietario. Entrada: id UUID; sin cuerpo.
   200: binario application/pdf, Content-Disposition: attachment; filename="certificado-<id>.pdf". No es JSON.
   Errores: 400 id inválido; 401/403 autenticación o cuenta; 404 ausente, ajeno o revocado; 503 consulta o FRONTEND_PUBLIC_URL inválida/ausente.

3. GET /admin/certificates
   Rol: admin. Sin cuerpo. Query opcional: status=vigente|revocado, courseType=A|B, q=nombre (máximo 120 caracteres), page=1..100000, pageSize=1..100. Valores por defecto: page=1, pageSize=20.
   200: {"items":Certificate[],"total":número,"page":número,"pageSize":número}.
   Ejemplo JSON exacto sin resultados: {"items":[],"total":0,"page":1,"pageSize":20}
   Errores: 400 filtro/paginación inválidos; 401, 403, 503.

4. GET /admin/certificates/eligibility/:enrollmentId
   Rol: admin. Entrada: enrollmentId UUID; sin cuerpo.
   200: objeto Eligibility completo definido arriba.
   Errores: 400 UUID inválido; 401, 403; 404 matrícula ausente; 503 consulta.

5. POST /admin/certificates/evaluate/:enrollmentId
   Rol: admin. Entrada: enrollmentId UUID; sin cuerpo obligatorio.
   200: {"certificate":Certificate|null,"eligibility":Eligibility}.
   Ejemplo JSON exacto cuando falta saldo:
   {"certificate":null,"eligibility":{"enrollmentId":"20000000-0000-4000-8000-000000000001","eligible":false,"exams":{"fulfilled":true,"approved":4,"required":4},"payments":{"fulfilled":false,"balance":20},"practice":{"fulfilled":true,"attendedMinutes":600,"attendedHours":10,"requiredHours":10,"requiresReview":false}}}
   Si cumple emite o devuelve el vigente de forma idempotente. Si hubo revocación y no hay vigente, certificate=null; debe regenerarse administrativamente. No cumplir requisitos no es un error en este endpoint.
   Errores: 400 UUID inválido; 401, 403; 404 matrícula ausente; 409 conflicto único; 503 consulta/emisión.

6. POST /admin/certificates/:id/revoke
   Rol: admin. Entrada: id UUID y cuerpo JSON {"reason":"Corrección administrativa del certificado"}; reason es texto obligatorio de 10 a 500 caracteres tras trim.
   200: objeto Certificate completo con status="revocado", revoked_at, revoked_by y revoke_reason informados. Ejemplo:
   {"id":"10000000-0000-4000-8000-000000000001","enrollment_id":"20000000-0000-4000-8000-000000000001","student_id":"30000000-0000-4000-8000-000000000001","full_name":"María Pérez","course_type":"B","graduation_date":"2026-12-01","verification_code":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","status":"revocado","issued_at":"2026-12-01T15:00:00+00:00","revoked_at":"2026-12-02T15:00:00+00:00","revoked_by":"40000000-0000-4000-8000-000000000001","revoke_reason":"Corrección administrativa del certificado","regenerated_from":null}
   Repetir conserva el motivo/evento original.
   Errores: 400 UUID/motivo inválido; 401, 403; 404 certificado ausente; 503 escritura.

7. POST /admin/certificates/:id/regenerate
   Rol: admin. Entrada: id UUID; sin cuerpo obligatorio.
   200: objeto Certificate completo del reemplazo. Ejemplo:
   {"id":"10000000-0000-4000-8000-000000000002","enrollment_id":"20000000-0000-4000-8000-000000000001","student_id":"30000000-0000-4000-8000-000000000001","full_name":"María Pérez","course_type":"B","graduation_date":"2026-12-01","verification_code":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","status":"vigente","issued_at":"2026-12-02T15:00:00+00:00","revoked_at":null,"revoked_by":null,"revoke_reason":null,"regenerated_from":"10000000-0000-4000-8000-000000000001"}
   409 si la RPC devuelve null o una fila con id=null: mensaje "La matrícula aún no cumple los tres requisitos". Nunca responde 200 vacío.
   409 si el origen ya tiene reemplazo o existe otro vigente: "El certificado ya fue regenerado". No revoca parcialmente si falla la nueva emisión.
   Otros errores: 400 UUID inválido; 401, 403; 404 origen ausente; 503 consulta/escritura.

8. GET /admin/certificates/:id/pdf
   Rol: admin. Entrada: id UUID; sin cuerpo.
   200: binario application/pdf, Content-Disposition: attachment; filename="certificado-<id>.pdf". Admite revocados con marca REVOCADO y registra descargado_admin antes de responder.
   Errores: 400 UUID inválido; 401, 403; 404 ausente; 503 consulta, auditoría o FRONTEND_PUBLIC_URL inválida/ausente.

9. GET /public/certificates/:code
   Rol: público, sin token. Entrada: code base64url de 43 caracteres; sin cuerpo.
   200 vigente, JSON exacto: {"estado":"válido","nombre":"María Pérez","tipoCurso":"B","fechaGraduacion":"2026-12-01"}
   200 revocado, JSON exacto: {"estado":"revocado"}
   404 inexistente o mal formado, mismo JSON exacto: {"message":"Certificado no encontrado"}
   429: más de 60 consultas por IP en 15 minutos (limitador existente; omitido en NODE_ENV=test).
   503: consulta no disponible. No se devuelven cédula, correo, notas, UUID internos ni motivo de revocación.

Errores comunes y metadatos:
En producción el manejador global devuelve {"status":"error","message":"mensaje","correlationId":"UUID de la petición"}.
Ejemplo 409 de regeneración para un admin:
{"status":"error","message":"La matrícula aún no cumple los tres requisitos","correlationId":"50000000-0000-4000-8000-000000000001","detalles":{"entityIds":{"id":"10000000-0000-4000-8000-000000000001"}}}
Para admin, detalles.entityIds incluye los parámetros/campos UUID admitidos presentes (id, studentId, enrollmentId, cohortId, reservationId); si no hay ninguno se omite detalles. Fuera de producción se agrega stack. El middleware de privacidad retira stack para alumnos. Los guards de autenticación/MFA pueden agregar code/field según su error. El 429 incorpora code="LIMITE_PETICIONES". Un error interno no controlado puede devolver 500 con message="Internal server error".
El 404 público anterior se construye directamente, sin estos metadatos ni stack.

requiresReview (mismo contrato para alumno y admin):
Solo es true si existe otra matrícula, de cualquier estado o tipo, del mismo alumno con el mismo cohort_id no nulo. Incluye duplicados históricos; no compara fechas ni distingue cuál consumió las horas. Dos cohortes distintas o cohort_id=null no activan esta bandera.
Con true: practice.fulfilled=false, attendedMinutes=null, attendedHours=null, requiredHours conserva el objetivo y eligible=false. Ejemplo exacto de practice:
{"fulfilled":false,"attendedMinutes":null,"attendedHours":null,"requiredHours":10,"requiresReview":true}
El alumno lo recibe dentro de GET /certificates/me; el admin en eligibility y evaluate. No existe una nueva pantalla backend: ambos consumidores reciben JSON, sin horas inventadas. Un vigente previo sigue visible y descargable; no se revoca automáticamente. El admin debe revisar la atribución de matrículas; evaluar no emite y regenerar responde 409.
Objetivo desconocido, horas insuficientes, faltas, saldo o exámenes pendientes NO activan requiresReview por sí solos: únicamente incumplen sus respectivos requisitos.

## Revision de borrado y validacion

Revisión de borrado: 026 fue ampliada por 030/035/060/066b y envuelta por permisos en 081. El cuerpo vigente elimina matrículas antes de users; las cuatro cascadas retiran certificados y eventos sin agregar DELETE explícitos ni debilitar guards. Se conserva el bloqueo IP423 por pagos pendientes/aprobados/en revisión y los permisos administrativos. No hace falta SQL adicional ni 097. Prueba aislada: cuerpo de 060 con ampliación 066b sobre fixtures; no sustituye una prueba remota del conjunto de triggers.

Validación de esta revisión: tsc --noEmit correcto; 36 pruebas correctas en certificateSql.test.ts y certificateRoutes.test.ts (incluye borrado con cadena regenerada y guards, y dos formas de respuesta nula en regeneración). No se aplicó SQL remoto.

## Aplicación y prueba manual

1. Revisar y ejecutar **a mano** `certificado-096-preflight.sql`. Si hay funciones remotas desconocidas, detener y revisar el contrato antes de aplicar 096. Revisar materias sin definitivo, importes/objetivos desconocidos y matrículas ambiguas.
2. Aplicar manualmente `migrations/096_certificados_graduacion.sql`, después de 095. No se emiten certificados por el mero hecho de aplicar la migración.
3. Ejecutar `certificado-096-verificacion.sql` en el SQL Editor. Sus cambios de ensayo terminan con ROLLBACK. Sin matrícula elegible/admin activo avisa y omite el ensayo de emisión. No se consulta ningún secreto.
4. Configurar FRONTEND_PUBLIC_URL y levantar solo backend con `cd coloradosdrive-backend-git; npm run dev`. Mantener el worker de correo activo en el entorno de prueba.
5. Con cuentas de prueba, dejar pendiente cada requisito por separado y comprobar GET `/certificates/me`. Al completar el último requisito mediante definitivo, pago o asistencia, debe aparecer un certificado y un único aviso; comprobar el correo tras el siguiente ciclo del cron.
6. Repetir POST evaluate dos veces, también desde dos clientes simultáneos: mismo id/código, una sola fila vigente, evento emitido y aviso. El PDF no es condición para emitir.
7. Descargar como propietario y admin; abrir el A4 horizontal, revisar nombres extensos y escanear el QR. Intentar con otro alumno: 404. Sin login: 401; estudiante/instructor en admin: 403.
8. Consultar el código vigente sin token: solo los cuatro campos públicos. Revocar con motivo inválido: 400; con motivo válido: 200. Consultar revocado: solo estado. Código aleatorio ausente y corto: mismo 404. Probar el límite desde una IP en entorno sin NODE_ENV=test.
9. Regenerar y verificar nuevo código/enlace; el anterior continúa revocado. Repetir con el mismo origen: 409. Cambiar pago/asistencia después de emitir: la fila sigue vigente hasta acción del administrador.
10. Si hay que retirar 096, revisar `certificado-096-rollback.sql`. Se niega a eliminar certificados/auditoría reales; requiere planificar su conservación. Restaura la expresión original de tipos de notificación cuando no hay datos.

La pantalla frontend `/verificar/:code` y la interfaz del alumno/admin se implementarán en la fase posterior. El backend y el QR ya utilizan ese contrato; por ahora se verifica directamente el endpoint público.

## Validación automatizada acotada

Se ejecutan únicamente TypeScript y pruebas de archivos nuevos o afectados; no suite ni lint completos. Los tests SQL usan el helper PostgreSQL en memoria existente, con datos sintéticos: no se conectan al proyecto Supabase. Cubren límites, idempotencia, llamadas simultáneas, motivo, actor, regeneración, transacción fallida, privilegios, RLS y scripts operativos. Este motor serializa consultas; la carrera entre conexiones reales debe completarse con la prueba manual de dos clientes indicada arriba.

```powershell
npx.cmd tsc --noEmit
node node_modules/jest/bin/jest.js --runInBand --runTestsByPath tests/unit/certificateSql.test.ts tests/unit/certificateRoutes.test.ts tests/unit/certificatePdf.test.ts tests/unit/notificationEmail.service.test.ts --modulePathIgnorePatterns '<rootDir>/.claude/'
```

Los avisos TS151002 de ts-jest sobre la configuración NodeNext preexistente no se corrigen cambiando la configuración general en esta fase.

Resultado de esta entrega: `npx.cmd tsc --noEmit` correcto; 9 archivos de prueba, 125 pruebas correctas. De ellas, 38 están en los tres archivos nuevos de certificados; además se agregó un caso de entrega de certificado al archivo existente de notificaciones. Los 47 casos de certificados/notificaciones pasan, junto con 78 de exámenes, asistencia, detalles de matrícula y acceso de alumnos. `git diff --check` correcto. No se ejecutó la suite completa ni el lint completo. No se verificaron correo real, QR con cámara ni concurrencia entre dos conexiones remotas; los pasos manuales anteriores cubren esos puntos.

## Inventario de cambios

Nuevos: `migrations/096_certificados_graduacion.sql`; `src/models/certificate.model.ts`; `src/services/certificate.service.ts`; `src/services/certificatePdf.service.ts`; `src/routes/certificate.routes.ts`; `tests/unit/certificateSql.test.ts`; `tests/unit/certificateRoutes.test.ts`; `tests/unit/certificatePdf.test.ts`; `docs/operations/certificado.md`; `docs/operations/certificado-096-preflight.sql`; `docs/operations/certificado-096-verificacion.sql`; `docs/operations/certificado-096-rollback.sql`; `docs/adr/028-certificado-graduacion.md`.

Modificados: `.env.example`; `package.json`; `package-lock.json`; `src/config/database.types.ts`; `src/config/env.ts`; `src/models/notification.model.ts`; `src/routes/index.ts`; `src/routes/kushkiWebhook.routes.ts`; `src/services/email.service.ts`; `src/services/examAttempt.service.ts`; `src/services/manualEnrollmentDetails.service.ts`; `src/services/notificationEmail.service.ts`; `src/services/paymentReconciliation.service.ts`; `src/services/practiceSlotAction.service.ts`; `src/services/studentEnrollmentAccess.ts`; `src/services/studentPayment.service.ts`; `tests/unit/notificationEmail.service.test.ts`.
