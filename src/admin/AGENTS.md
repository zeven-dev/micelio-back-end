# Módulo `admin`

**Responsabilidad:** panel de administración de la plataforma. Hoy cubre la **etapa 1**
(2026-12-04): usuarios, rol, suspensión temporal, verificado regalado por el admin, solicitudes
de tipo de usuario y auditoría. El análisis completo del módulo (etapas 2 y 3: reportes,
moderación no destructiva, baja definitiva, `SupportGrant`, chats solo ADMIN) está en el
documento de análisis enlazado desde `docs/STATUS.md`.

## Contrato
Fuente de verdad: `docs/API-CONTRACTS.md`, "Administración — etapa 1". Resumen:
- `GET /api/admin/users`, `GET /api/admin/users/:id`
- `PATCH /api/admin/users/:id/role`
- `POST /api/admin/users/:id/suspend`, `POST /api/admin/users/:id/reactivate`
- `POST /api/admin/users/:id/verification`, `POST /api/admin/users/:id/verification/revoke`
- `GET /api/admin/account-type-requests`,
  `POST /api/admin/users/:id/account-type/{approve,reject}`
- `GET /api/admin/audit`

Todo es `@Roles(Role.ADMIN)` a nivel de controlador. SUPPORT entra en la etapa 2, con grants por
ámbito y vencimiento; no abras endpoints a SUPPORT sin ese mecanismo.

## Piezas
- `admin.controller.ts` — rutas; valida ids como uuid.
- `admin.service.ts` — reglas de negocio y auditoría. **Toda acción que cambia algo escribe una
  fila en `admin_audit_logs` en la misma petición** (`audit()`); si agregas una acción, agrega su
  valor a `AdminAuditAction` en el esquema.
- `dto/admin-user.dto.ts`, `dto/admin-audit.dto.ts` — queries, cuerpos y respuestas.

## Reglas del módulo
- La única tabla propia es `admin_audit_logs` (solo inserción, sin FKs a `users`). Todo dato de
  usuario se lee y escribe por `UserAccountsService`/`UsersService` (regla 7).
- Reglas fijas: un admin no actúa sobre sí mismo desde el panel; nunca dejar la plataforma sin un
  ADMIN activo; la búsqueda incluye correo y cédula (decisión del dueño) pero esos datos solo
  salen en respuestas de este módulo.
- Moderación **no destructiva** (decisión del dueño): cuando llegue ocultar contenido, se oculta,
  no se borra.

## Etapa 2
Reportes, moderación, soporte y baja definitiva viven en `src/moderation`, `src/reports` y `src/support`. Este módulo solo expone `AdminService.recordAction()` (auditoría genérica) y mantiene `admin_audit_logs`.

## Crear el primer ADMIN
`PATCH /admin/users/:id/role` exige ser ADMIN, así que el primero se promueve por script contra la BD del entorno: `npm run admin:create -- --email persona@correo.com` (opcional `--role SUPPORT|USER`). El usuario debe existir (registrado y verificado) y debe volver a iniciar sesión. Código: `scripts/set-role.ts`.
