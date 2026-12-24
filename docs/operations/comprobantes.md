# Comprobantes de pago (CD-347)

El comprobante es un respaldo interno de la escuela. **No es una factura ni un documento tributario.**

## Cuándo se genera

Los crea la base de datos (migración 097), en la misma transacción que el cobro:

- al aprobarse un pago (en línea, simulado, efectivo o webhook);
- al registrar un abono en una matrícula manual, aunque la regla `billing` esté apagada.

Cada comprobante guarda número correlativo, monto, concepto, método y fecha. El número puede tener
saltos. Corregir a la baja un abono no anula el comprobante ya emitido.

## Endpoints

| Método y ruta | Rol |
|---|---|
| `GET /estudiantes/comprobantes` | estudiante (solo los propios) |
| `GET /estudiantes/comprobantes/:id/pdf` | estudiante (ajeno o inexistente: 404) |
| `GET /admin/comprobantes/alumnos/:id` | admin con `view_payments_invoices` |
| `GET /admin/comprobantes/:id/pdf` | admin con `view_payments_invoices` |

## Aplicación manual

1. Respaldar la base.
2. Ejecutar `comprobantes-097-preflight.sql`.
3. Ejecutar `migrations/097_comprobantes_pago.sql` una sola vez. Crea también los comprobantes de los
   pagos ya aprobados. Los abonos antiguos que no tienen fila en `payments` no se reconstruyen.
4. Ejecutar `comprobantes-097-verificacion.sql`.
5. Desplegar backend y frontend. Antes de 097, las pantallas muestran un error al listar comprobantes.

Retiro: `comprobantes-097-rollback.sql`.
