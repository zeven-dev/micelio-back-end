# Módulo `auth`

**Responsabilidad:** registro, login, refresh y logout; emisión y verificación de JWT.

## Contrato actual
- `POST /api/auth/register` (público) — `email, password, name, username, cedula`. **No inicia
  sesión** (desde 2026-12-04): crea la cuenta, envía el código de verificación y responde
  `{ email, verificationRequired: true }`. Verifica que
  email, username y cedula estén libres antes de crear el usuario (`409` con el mensaje del
  campo). Esa verificación previa es solo para el mensaje: la garantía real es el índice único,
  cuyo `P2002` se traduce al mismo `409` (`createUserOrConflict`), de modo que dos registros
  simultáneos con el mismo dato dan `409` y no `500`.
- `POST /api/auth/login` (público) — devuelve `accessToken` + refresh (cookie httpOnly para web
  **y** en el body para móvil).
- Si el correo no está confirmado, `login` responde `403` con `code: "EMAIL_NOT_VERIFIED"`
  (después de validar la contraseña, antes de emitir tokens) y envía un código.
- `POST /api/auth/verify-email` (código → sesión), `verify-email/resend`, `password/forgot`,
  `password/reset` y `password/change` (con sesión): contrato en `docs/API-CONTRACTS.md`
  ("Cuenta: verificación de correo y contraseñas").
- `POST /api/auth/refresh` — acepta cookie o refresh token en body (`jwt-refresh.strategy`).
- `POST /api/auth/logout` — limpia la cookie.

`auth` solo maneja el ciclo de vida de los tokens. El perfil de la sesión es `GET /api/users/me`
(módulo `users`); el antiguo `GET /api/auth/me` se eliminó en la revisión de la Fase 0 por
devolver una forma anterior al contrato — ver "Procesos eliminados" en `docs/PROCESSES.md`.

## Piezas
- `strategies/jwt-access.strategy.ts` — valida el access token (guard global).
- `strategies/jwt-refresh.strategy.ts` — valida el refresh (cookie o body).
- `guards/` — `JwtAuthGuard` (global, respeta `@Public()`), `JwtRefreshAuthGuard`.
- `auth.service.ts` — lógica de credenciales y emisión de tokens (bcrypt + `@nestjs/jwt`).
- `email-codes.service.ts` — códigos de 6 dígitos por correo (tabla `email_codes`, propiedad de
  este módulo): emitir con espera de 60 s, consumir con 15 min de vigencia y 5 intentos. Solo
  guarda el HMAC. Envía con `MailService` (`src/mail`); la plantilla está en `email-templates.ts`.
- `resetPassword` y `changePassword` llaman `UserAccountsService.bumpTokenVersion`: se cierran
  las demás sesiones (`changePassword` emite los tokens de la sesión actual con la versión nueva).
  `verifyEmail` aplica `assertAccountUsable` igual que `login`.

## Reglas del módulo
- El access token vive poco y nunca se persiste en el servidor; el refresh nunca viaja en
  respuestas JSON para la web (solo cookie httpOnly) pero sí para móvil.
- El `JwtPayload` incluye `role` desde la Fase 0, pero desde la etapa 1 del admin
  `AuthenticatedUser.role` sale de la base en cada petición: un cambio de rol surte efecto al
  instante (ver la sección final).
- `RolesGuard` se registra en `auth.module.ts` como segundo `APP_GUARD`, justo después de
  `JwtAuthGuard` (ver `src/common/AGENTS.md`).
- Todo cambio de contrato aquí afecta a los DOS clientes (web y app): anotar en
  `docs/PROCESSES.md` y avisar en la descripción de la tarea.
- Cambios de credenciales/campos de registro exigen actualizar `docs/DATA-MODEL.md`.

## Estado de cuenta y `tokenVersion` (etapa 1 del admin, 2026-12-04)
- Access y refresh llevan `tv` = `User.tokenVersion`. `strategies/validate-session.ts` lo compara
  con la base en **cada** petición y en cada refresh (`401` si no coincide; ausente = `0`), y lee
  el rol de la base, no del token.
- `utils/account-access.util.ts` (`assertAccountUsable`) rechaza cuentas suspendidas (vigentes) o
  dadas de baja con `403` y `code` `ACCOUNT_SUSPENDED`/`ACCOUNT_BANNED`. En el login va
  **después** de la contraseña y antes de emitir tokens.
- **Cierre de cuenta:** `POST /api/auth/close-account` (contraseña) → `AccountClosureService.close`. `login` reactiva una cuenta `CLOSED` dentro de la gracia (`reactivated: true`) y la rechaza (`401`) vencida; el resto de rutas dan `403 ACCOUNT_CLOSED`.
- Para cerrar todas las sesiones de alguien: `UserAccountsService.bumpTokenVersion(userId)`.
