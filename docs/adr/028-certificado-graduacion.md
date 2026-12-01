# ADR 028: certificado digital de graduación

Estado: borrador. Fecha: 2026-12-01.

**Observación que amplía la tesis; no se edita el documento de tesis.**

RF-07 emite automáticamente por matrícula al aprobar el definitivo de cada materia del tipo de curso, saldar el importe neto y completar las horas objetivo. Solo suman minutos de sesiones completadas con asistencia afirmativa. No se cobra ni se presupone pago por horas adicionales.

La función `certificate_eligibility_v1(uuid)` no existe en las fuentes anteriores a 096. Se crea con un resultado JSON que comparte el servicio y las consultas de requisitos. Si existe solo en la instalación remota, el preflight y la guarda detienen la migración para revisar compatibilidad.

La emisión bloquea la matrícula y usa un índice único parcial por vigente. Certificado, auditoría y aviso con correo pendiente se guardan juntos; el worker de notificaciones usa el mailer y sus reintentos. Un error adicional se registra sin revertir el examen, pago o asistencia. Los cambios posteriores no revocan automáticamente. Una revocación administrativa no se deshace por otro evento; solo la regeneración administrativa puede crear el reemplazo. La regeneración vuelve a exigir los tres requisitos, conserva la fecha original, toma una nueva instantánea del perfil y enlaza al anterior. La revocación por regeneración usa un motivo fijo auditable.

El código usa 32 bytes aleatorios (256 bits, mayor al mínimo de 128), codificados en base64url. La consulta pública limita peticiones por IP, usa `no-store`, devuelve solo nombre, tipo y fecha para vigentes y únicamente estado para revocados. Ausentes y mal formados devuelven el mismo 404 sin stack.

PDFKit y qrcode generan A4 horizontal bajo demanda en memoria, sin Storage. El QR usa `FRONTEND_PUBLIC_URL/verificar/{code}`. Los administradores pueden descargar revocados con marca visible y cada descarga registra auditoría antes de responder. El alumno solo puede descargar sus certificados vigentes, aun cuando haya terminado el acceso al curso; conserva los controles de cuenta activa, identidad y contraseña.

Se reutiliza la contabilidad neta de `monto_total - monto_abonado` y la relación alumno/cohorte para las horas, igual que el historial existente. Los intentos no tienen `enrollment_id`; se reutilizan definitivos aprobados del alumno por materia del tipo. Una futura regla que exija repetir definitivos en una segunda matrícula necesita un contrato académico distinto.

Corrección posterior de 096: matrícula, alumno, origen regenerado y certificado del evento usan ON DELETE CASCADE para el borrado definitivo. Las referencias revoked_by y actor_id conservan RESTRICT.
