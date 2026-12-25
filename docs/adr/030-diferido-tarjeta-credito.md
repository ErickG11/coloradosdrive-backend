# ADR 030: diferido con tarjeta de crédito (control de cambios)

Decisión del dueño: 25/12/2026. Estado: aprobado. CD-348.

La tesis contempla pago con tarjeta sin diferido. Este cambio lo añade en la inscripción y en las cuotas.

## Decisión

- El backend consulta `GET /card/v1/deferred/{bin}` con la clave pública y solo ofrece lo que devuelva Kushki.
- La elección se valida de nuevo en el servidor antes de enviar el cargo con el objeto `deferred`.
- Se guardan plazo, gracia y tipo en el pago; el comprobante los muestra. El saldo se abona completo.

## BIN

El SDK de Kushki no entrega el BIN a la aplicación en pagos de una sola vez. El alumno escribe los primeros
6 dígitos, que no se guardan ni identifican la tarjeta. Si no coinciden con la tarjeta tokenizada, decide
Kushki al cobrar.

## Pendiente de verificar en UAT

La documentación oficial de Kushki está protegida con contraseña. No se verificó la forma exacta de la
respuesta de diferido ni que el comercio tenga diferido habilitado.
