# Módulo `trash`

**Responsabilidad:** papelera de 30 días del usuario. **Solo orquesta**: cada dominio es dueño de sus filas borradas (`PostsService`, `FoldersService`); aquí se juntan en un listado, se restauran o se purgan.

## Contrato
- `GET /api/me/trash` · `POST /api/me/trash/{posts|folders}/:id/restore` · `DELETE /api/me/trash/{posts|folders}/:id` (definitivo). Todo JWT, solo el dueño.
- `TrashPurgeJob`: cron diario 03:00 → `TrashService.purgeExpired` (publicaciones primero, luego carpetas). Idempotente y tolerante a fallos por ítem. Retención: `TRASH_RETENTION_DAYS` (30).
- Qué entra: publicaciones, notas y carpetas (con su subárbol). **No** entran comentarios ni archivos de biblioteca sueltos.

## Reglas
- No consultar `posts`/`folders` con Prisma desde aquí (regla 7): usar sus servicios.
- Un dominio nuevo con papelera expone `listTrashed`/`restore`/`purgeOwned`/`purgeExpired` y se suma a `TrashService`.
