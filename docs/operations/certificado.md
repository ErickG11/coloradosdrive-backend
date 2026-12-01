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

## Variables y dependencias

`FRONTEND_PUBLIC_URL` es la URL base pública, sin query, fragmento ni credenciales. Ejemplo ficticio: `https://escuela.example.invalid`. El QR apunta a `{FRONTEND_PUBLIC_URL}/verificar/{verification_code}`. Si falta o es inválida, la descarga responde 503, sin impedir la emisión ni el arranque del backend.

Se conserva `FRONTEND_URL` para el enlace al área del alumno en los correos y las variables existentes del mailer. No se agregan claves ni buckets. `pdfkit` y `@types/pdfkit` ya existían; solo se incorporan `qrcode` y `@types/qrcode`. Se versiona `package-lock.json` porque ya estaba seguido por Git y no está excluido.

El PDF A4 horizontal usa rojo y blanco, nombre de la escuela, nombre del alumno, curso, fecha, código visible y QR. Se produce en memoria bajo demanda. La descarga administrativa de un revocado incluye marca REVOCADO. No hay archivo en Storage.

## Contrato HTTP

Todas las respuestas llevan `Cache-Control: no-store`. En rutas privadas se usan `authenticate`, `requireRole` y las validaciones de express-validator del proyecto. Administración conserva el guard MFA global. El alumno mantiene controles de cuenta activa, identidad y cambio de contraseña; puede leer certificados aunque termine el acceso académico.

| Método y ruta                                       | Acceso                 | Respuesta                                                                                                                                          |
| --------------------------------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET `/certificates/me`                              | estudiante             | Array `{eligibility,certificate}` por matrícula; `certificate` es el vigente o null.                                                               |
| GET `/certificates/:id/pdf`                         | estudiante propietario | PDF solo si es suyo y vigente; ajeno/revocado/ausente: 404.                                                                                        |
| GET `/admin/certificates`                           | admin                  | `{items,total,page,pageSize}`. Filtros `status=vigente\|revocado`, `courseType=A\|B`, `q` por nombre; page=1, pageSize=20 por defecto; máximo 100. |
| GET `/admin/certificates/eligibility/:enrollmentId` | admin                  | Requisitos con sus cifras. Matrícula ausente: 404.                                                                                                 |
| POST `/admin/certificates/evaluate/:enrollmentId`   | admin                  | `{certificate,eligibility}`; emisión idempotente. Sin requisitos o con revocación previa: certificate=null.                                        |
| POST `/admin/certificates/:id/revoke`               | admin                  | JSON `{reason}` obligatorio; devuelve fila revocada. Repetir conserva motivo/evento original.                                                      |
| POST `/admin/certificates/:id/regenerate`           | admin                  | Devuelve nueva fila. Sin elegibilidad o con reemplazo existente: 409; no deja revocación parcial.                                                  |
| GET `/admin/certificates/:id/pdf`                   | admin                  | PDF vigente o revocado; registra `descargado_admin` antes de responder.                                                                            |
| GET `/public/certificates/:code`                    | público                | Vigente: `{estado:"válido",nombre,tipoCurso,fechaGraduacion}`; revocado: `{estado:"revocado"}`.                                                    |

Público inexistente y mal formado: HTTP 404, cuerpo idéntico `{ "message": "Certificado no encontrado" }`, sin stack, código de error distinto ni campos internos. Reutiliza `publicReadRateLimiter`: 60 solicitudes por IP en 15 minutos; 429 al superar el límite (se omite en tests como las otras lecturas públicas).

Ejemplo de requisitos, con cifras exactas para la decisión (minutos, sin redondear a horas antes de comparar):

```json
{
  "enrollmentId": "UUID",
  "eligible": true,
  "exams": { "fulfilled": true, "approved": 4, "required": 4 },
  "payments": { "fulfilled": true, "balance": 0 },
  "practice": {
    "fulfilled": true,
    "attendedMinutes": 600,
    "attendedHours": 10,
    "requiredHours": 10,
    "requiresReview": false
  }
}
```

La fila privada del certificado contiene `id`, `enrollment_id`, `student_id`, `full_name`, `course_type`, `graduation_date`, `verification_code`, `status`, `issued_at`, `revoked_at`, `revoked_by`, `revoke_reason`, `regenerated_from`. La respuesta pública se construye explícitamente y jamás reutiliza esa fila completa.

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
