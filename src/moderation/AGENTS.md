# Módulo `moderation` (admin etapa 2)

**Responsabilidad:** cola de moderación, acciones sobre contenido y cuentas, delegaciones a soporte,
bandeja de tickets del staff y baja definitiva programada. Es el único lugar que orquesta
`reports` + `posts` + `chat` + `users` + auditoría; los datos de cada dominio los escribe su servicio.

## Contrato

Fuente: `docs/API-CONTRACTS.md` ("Admin etapa 2") y `docs/PROCESSES.md`.

- `AdminReportsController` (`admin/reports`): ADMIN, o SUPPORT con grant `REPORTS` (`SupportScopeGuard`).
- `AdminModerationController`: `content/unhide`, `users/:id/ban|unban` — solo ADMIN.
- `AdminSupportGrantsController`: solo ADMIN. `AdminTicketsController`: ADMIN y SUPPORT sin grant; reabrir solo ADMIN.

## Reglas

- Los permisos finos viven en `ModerationService` (SUPPORT solo DISMISS/WARN; ban/unban solo ADMIN), no solo en decoradores.
- Un reporte se reclama antes de actuar (409 si ya no está OPEN) y vuelve a OPEN si la medida falla.
- Toda acción audita con `AdminService.recordAction`. Nada se borra al ocultar.
- `TeardownService`: job horario; S3 primero, base después; solo cuentas BANNED vencidas, nunca ADMIN.
- La copia de un reporte de chat (`snapshot`) nunca llega a SUPPORT.
