# Módulo `reports`

**Responsabilidad:** crear reportes de usuarios (`POST /api/reports`) y ser dueño de la tabla `reports`
(lectura de la cola y cierre atómico para `moderation`). No ejecuta medidas.

- Objetivos: POST (incluye notas), COMMENT, USER, MESSAGE; se validan con `PostsService`,
  `PostInteractionsService`, `UsersService` y `ChatService` (el reportero debe poder ver el objetivo).
- Un reporte por (reportero, objetivo): `409`. Tope `REPORTS_PER_DAY` = 20 → `429`. No se reporta lo propio.
- `snapshot` guarda la copia del contenido; en `MESSAGE` solo la ve ADMIN.
