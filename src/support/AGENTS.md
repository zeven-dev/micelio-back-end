# Módulo `support`

**Responsabilidad:** tickets de soporte. El usuario (`/api/support/tickets`) abre, responde y cierra los
suyos (máx. `MAX_OPEN_TICKETS` = 3 abiertos). El staff los atiende vía `moderation` (`/api/admin/tickets`)
usando los métodos `*ForStaff`/`*AsStaff` de `SupportService`.

- Propiedad: un usuario solo ve sus tickets (`404` si no). El cliente nunca ve quién del staff respondió.
- Responder y cerrar emiten `ticket.replied` / `ticket.closed` → avisos de sistema en `notifications`.
