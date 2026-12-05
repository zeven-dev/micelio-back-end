# Módulo `mail`

**Responsabilidad:** enviar correo transaccional. Nada más: no decide qué se envía ni a quién.

## Contrato
- `MAIL_SERVICE` (token) → `MailService.send({ to, subject, text, html })`.
- Quien envía inyecta `@Inject(MAIL_SERVICE)`; nunca importa una implementación concreta.

## Implementaciones
- `BrevoMailService` — API HTTP de Brevo (`POST https://api.brevo.com/v3/smtp/email`) con
  `fetch`, sin SDK. Un fallo del proveedor se registra y sale como `503` genérico.
- `ConsoleMailService` — modo local: escribe el correo (y su código) en el log del servidor.
- `mail.module.ts` elige por configuración: con `BREVO_API_KEY` usa Brevo; sin ella, consola.
  En producción `BREVO_API_KEY` y `MAIL_FROM` son obligatorias (`env.validation.ts`).

## Configuración
`BREVO_API_KEY`, `MAIL_FROM` (dirección del dominio autenticado en Brevo), `MAIL_FROM_NAME`
(default `Micelio`). Pasos manuales en Brevo (cuenta, clave, autenticar dominio con los
registros DNS que da Brevo): los hace el dueño del producto.

## Por qué una interfaz
Brevo es la elección inicial por su plan gratis (300 correos/día, decisión del dueño
2026-12-04). Cambiar a SES u otro es escribir otra implementación y tocar solo `mail.module.ts`.
