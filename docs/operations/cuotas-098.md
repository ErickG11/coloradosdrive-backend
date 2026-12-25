# Migración 098: cuotas, pago en línea, diferido e IVA (CD-348)

No se ha aplicado en ninguna base. Aplicación manual en este orden:

1. Respaldo de la base.
2. `cuotas-098-preflight.sql`.
3. `migrations/098_cuotas_pago_en_linea.sql`.
4. `cuotas-098-verificacion.sql`.
5. Desplegar backend y después frontend.

Reversión: `cuotas-098-rollback.sql` (conserva el historial).

Sin 098 el backend nuevo sigue cobrando la inscripción; las pantallas de cuotas responden error.
No activar `KUSHKI_RECONCILIATION=analytics`, un IVA mayor que 0 ni diferido en producción antes de aplicarla.

## Reglas

- El administrador define las cuotas sobre el saldo (máximo 36, fecha de hoy en adelante). Deben sumar
  exactamente el saldo. Las cuotas con algún abono no se modifican. Cada cambio queda en
  `payment_installment_events` con quién, antes y después.
- **Efectivo:** se aplica a la cuota pendiente con vencimiento más antiguo y el sobrante pasa a la siguiente
  (admite abonos parciales). Si no hay cuotas pendientes, se registra como cuota pagada de origen `abono`.
- Una corrección del abono a la baja se revierte desde el vencimiento más reciente.
- Si cambian el precio o el descuento, el cronograma queda desactualizado y el pago en línea se bloquea
  hasta que el administrador lo ajuste.
- Si llega efectivo mientras hay un pago en línea enviado, y la cuota ya quedó cubierta, el pago en línea
  queda **en revisión**: no se descarta el dinero.
- El pago total de la inscripción genera una cuota pagada única, para que no exista pago sin cuota.
- El recargo (`PAYMENT_SURCHARGE_CENTS`) se cobra aparte y no abona saldo.
- Aviso de vencidas: cada día a las 08:15 (America/Guayaquil), un aviso abierto por cuota para
  administradores con permiso de pagos. Requiere `DISABLE_CRON` distinto de `true`.

## Webhook y conciliación

Solo el webhook firmado confirma un pago de Kushki. La conciliación (apagada por defecto) únicamente marca
el pago como `REQUIERE_WEBHOOK` y avisa al administrador.

Requiere además el indicador `payments` en `enrollment_rule_flags` y que Kushki habilite Analytics.

### Cómo recuperar un webhook perdido

Kushki reintenta solo cuando la respuesta no es 200/201 (durante unas 3 horas). **No está confirmado que la
consola permita reenviar manualmente webhooks de pagos en línea**: la documentación pública de reenvío que se
localizó es de pagos presenciales (Desarrolladores → Webhooks → registro de eventos).

1. Buscar el ticket en la consola de Kushki y comprobar su estado.
2. Si la consola ofrece reenviar en el detalle de la notificación, usarlo. El backend rechaza firmas con más
   de 185 minutos de antigüedad: un reenvío que conserve la marca de tiempo original y sea posterior será rechazado.
3. Si no se puede reenviar, pedir el reenvío a soporte de Kushki indicando el ticket.
4. No registrar el cobro como efectivo ni repetirlo.
