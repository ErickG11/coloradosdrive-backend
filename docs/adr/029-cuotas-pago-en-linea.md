# ADR 029: cuotas sobre el saldo y confirmación solo por webhook

Decisión del dueño: 25/12/2026. Estado: aprobado. CD-348 (RF-06).

## Decisión

- El administrador define el cronograma (monto y fecha) sobre el saldo. No hay cuotas automáticas.
- La inscripción en línea sigue cobrando el total; el ADR 023 no cambia.
- Se mantiene el descuento manual por matrícula; no hay promociones automáticas.
- El saldo de una cuota solo cambia al confirmar el webhook (o el proveedor simulado fuera de producción).
- La conciliación solo avisa: nunca cambia saldos ni estados.
- Todo abono queda repartido en cuotas por la base de datos, en la misma transacción. El pago total de la
  inscripción crea una cuota única pagada (RNF-08: ningún pago sin cuota).
- IVA 0% por servicio de educación (art. 56 LRTI), **pendiente de confirmar con el contador**. Tarifa
  configurable con `PAYMENT_VAT_PERCENT`; el precio se considera con IVA incluido.

## Diferencias con la tesis

- La versión 7.2 ya no menciona el cronograma en RF-01 ni las promociones automáticas de la versión anterior.
  El cronograma se implementa por decisión del dueño.
- El comprobante se genera en la transacción del pago, pero un fallo al generarlo no revierte el cobro
  (decisión de la migración 097).
- Un pago en revisión (dinero recibido que no se pudo aplicar) no tiene cuota hasta resolverse.
