# Probar el pago de Kushki (sandbox) desde tu máquina

Sin Railway. La base de datos es **compartida**: usa solo alumnos de prueba, con nombre que lo diga.

## Qué está verificado y qué no

La documentación oficial (`docs.kushki.com` y `api-docs.kushkipagos.com`) pide contraseña. El contraste del
28/12/2026 se hizo contra el SDK oficial instalado (`@kushki/js-sdk` 1.10.0).

| Punto                                                                             | Estado              |
| --------------------------------------------------------------------------------- | ------------------- |
| Hosts `api-uat.kushkipagos.com` y `api.kushkipagos.com`                           | Coincide con el SDK |
| `GET /card/v1/deferred/{bin}` con `Public-Merchant-Id`                            | Coincide con el SDK |
| Nombres `creditType`, `months`, `graceMonths`                                     | Coincide con el SDK |
| Iframes de la CSP (`uat-spa-js-inputs…` y `spa-js-inputs…`)                       | Coincide con el SDK |
| `POST /card/v1/charges`, `Private-Merchant-Id` y cuerpo del cobro                 | **No verificado**   |
| `documentType: 'CI'` y `ticketNumber` en la respuesta                             | **No verificado**   |
| Firma y formato del webhook, reintentos                                           | **No verificado**   |
| Que tu comercio tenga diferido y 3DS habilitados                                  | **No verificado**   |
| Diferido elegido fuera de los campos de Kushki (el token no sabe que es diferido) | **No verificado**   |

No se encontró ninguna diferencia comprobable con el SDK. Lo marcado como no verificado solo lo confirma
una prueba con tus llaves o la documentación con contraseña.

## 1. Variables en `coloradosdrive-backend/.env`

Ponlas tú. No las pegues en chats ni las subas (`.env` está ignorado por Git).

| Variable                | Valor o de dónde sale                                                               |
| ----------------------- | ----------------------------------------------------------------------------------- |
| `PAYMENT_PROVIDER`      | `kushki`                                                                            |
| `KUSHKI_ENVIRONMENT`    | `uat`                                                                               |
| `KUSHKI_PUBLIC_KEY`     | Consola de Kushki de **pruebas**, credenciales del comercio (clave pública)         |
| `KUSHKI_PRIVATE_KEY`    | Mismo lugar (clave privada)                                                         |
| `KUSHKI_MERCHANT_ID`    | Identificador del comercio. Debe ser igual a la cabecera `X-Kushki-Key` del webhook |
| `KUSHKI_WEBHOOK_SECRET` | Consola, sección de webhooks: la firma del webhook que creas en el paso 3           |
| `PAYMENT_VAT_PERCENT`   | `0`                                                                                 |
| `KUSHKI_RECONCILIATION` | `off`                                                                               |
| `DISABLE_CRON`          | `true`                                                                              |

Los nombres exactos de los menús de la consola no se pudieron verificar. Si no tienes cuenta de pruebas,
pídela a tu contacto de Kushki. No uses llaves de producción.

El frontend no necesita variables nuevas. Después de editar `.env`, **reinicia el backend**: no se recarga solo.

## 2. Exponer el webhook

Kushki no puede llamar a `localhost`. Instala `cloudflared` (Mac Intel, sin Homebrew):

```bash
mkdir -p ~/bin && cd ~/bin
curl -L -o cloudflared.tgz https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-amd64.tgz
tar -xzf cloudflared.tgz && ./cloudflared --version
```

Con el backend corriendo, en otra terminal:

```bash
~/bin/cloudflared tunnel --url http://localhost:3000
```

Copia la dirección `https://….trycloudflare.com` que imprime.

## 3. Registrar el webhook en la consola de pruebas

1. URL: `https://<tu-túnel>.trycloudflare.com/webhooks/kushki`.
2. Eventos: pagos con tarjeta **aprobados y rechazados**.
3. Copia la firma a `KUSHKI_WEBHOOK_SECRET` y reinicia el backend.

La dirección del túnel **cambia cada vez** que lo arrancas: actualízala en la consola.

Si un aviso responde 401, el registro del backend dice qué falló, sin datos:

| Línea                                    | Revisar                                               |
| ---------------------------------------- | ----------------------------------------------------- |
| `kushki_webhook_rechazado_configuracion` | Falta secreto o comercio en `.env`                    |
| `kushki_webhook_rechazado_cabeceras`     | Kushki manda otro formato de cabeceras: avisa         |
| `kushki_webhook_rechazado_comercio`      | `KUSHKI_MERCHANT_ID` no coincide con `X-Kushki-Key`   |
| `kushki_webhook_rechazado_hora`          | Reloj de tu máquina o reenvío de más de 185 minutos   |
| `kushki_webhook_rechazado_firma`         | Secreto equivocado o fórmula de firma distinta: avisa |

## 4. Tarjetas de prueba

| Caso               | Tarjeta                                                   | Confianza                                                                                                                                                                |
| ------------------ | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Aprobada           | `5451 9515 7492 5480`, cualquier CVV y vencimiento futuro | Aparece en un extracto de búsqueda de la [página oficial de datos de prueba](https://docs.kushki.com/ec/getting-started/testing-your-integration/), que no se pudo abrir |
| Rechazada          | Tomarla de esa misma página o de tu consola               | **No verificada**: no se encontró una oficial para Ecuador                                                                                                               |
| Diferido y 3DS/OTP | Tomarlas de la misma página                               | **No verificadas**                                                                                                                                                       |

No uses nunca una tarjeta real.

## 5. Preparar el alumno de prueba

1. Cohorte de prueba con **matrícula abierta** (cierra 5 días antes del «Fin de matrícula»).
2. Alumno de prueba aprobado, que elige horario en «Mi inscripción» y llega al pago.
3. Los intentos creados con el proveedor simulado siguen siendo simulados: usa una reserva nueva.

Para las cuotas: matricula manualmente a otro alumno de prueba dejando saldo y define sus cuotas en su ficha
(fechas de hoy en adelante, que sumen exactamente el saldo).

## 6. Casos

| #   | Caso             | Pasos                                                 | Resultado esperado                                                                               |
| --- | ---------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 1   | Aprobado         | Pagar con la tarjeta aprobada, túnel activo           | Pendiente unos segundos y luego aprobado. Un comprobante                                         |
| 2   | Rechazado        | Pagar con una tarjeta rechazada                       | Rechazado. Sin comprobante. Si se queda pendiente, anótalo: Kushki no está avisando los rechazos |
| 3   | Pendiente        | Detener `cloudflared` y pagar con la aprobada         | Queda pendiente y **no** permite cobrar otra vez                                                 |
| 4   | Diferido         | Escribir los 6 primeros dígitos, elegir plazo y pagar | El comprobante muestra plazo y tipo; el saldo se abona completo                                  |
| 5   | Cuota            | «Mis cuotas» → pagar una                              | Solo esa cuota queda pagada, con su comprobante                                                  |
| 6   | Webhook repetido | Ver abajo                                             | 200 las dos veces, sin segundo comprobante ni abono                                              |
| 7   | Firma inválida   | Ver abajo                                             | 401 y nada cambia                                                                                |

Script para los casos 6 y 7, desde `coloradosdrive-backend`. El total va en dólares. El identificador y el
ticket salen de la tabla `payments` (consulta de abajo).

```bash
# 6. Repetir el aviso de un pago YA aprobado
node --env-file=.env scripts/kushki-webhook-local.mjs --pago <uuid> --total <dólares> --ticket <ticket> --veces 2

# 7. Firma inválida
node --env-file=.env scripts/kushki-webhook-local.mjs --pago <uuid> --total <dólares> --ticket <ticket> --firma-invalida
```

El script firma con tu secreto igual que nuestro código: sirve para probar repeticiones, **no** para validar
el formato de Kushki. Sin `--firma-invalida`, sobre un pago pendiente **sí lo aprueba** en la base: úsalo solo
con alumnos de prueba.

## 7. Comprobar que no hay doble cobro

1. En la consola de Kushki: **una** transacción aprobada por intento.
2. En el editor SQL de Supabase (solo lectura), con el correo del alumno de prueba:

```sql
select p.id, p.estado, p.proveedor, p.referencia, p.total_centavos,
       (select count(*) from public.payment_receipts r where r.payment_id = p.id) as comprobantes
from public.payments p
join auth.users u on u.id = p.student_id
where u.email = 'correo-del-alumno-de-prueba'
order by p.created_at desc;
```

Cada pago aprobado debe tener exactamente un comprobante y una referencia distinta.

## 8. Al terminar

Detén `cloudflared`, vuelve a `PAYMENT_PROVIDER=simulado` y reinicia el backend. Quita el webhook de prueba
de la consola.
