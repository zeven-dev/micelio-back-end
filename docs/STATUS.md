# Micelio — Bitácora de estado (back-end)

**Descarga de conocimiento obligatoria.** Al terminar **cada tarea** y al cerrar **cada fase**
del `ROADMAP.md`, el agente agrega una entrada **al inicio** de la sección "Entradas" con este
formato. El objetivo: que cualquiera (humano o agente) entienda en qué punto va el proyecto sin
leer el historial de git.

```

### 2026-12-13 — Fase 5: afinidad, popularidad y follows en el feed (cierre de fase, back-end)
- **Listo:** migración `20261213120000_add_ranking_affinity` (tablas `user_affinities` y `user_tag_affinities`, FKs cascade, backfill SQL desde likes/guardados/comentarios no ocultos/follows con decaimiento 90 d, sin autointeracciones ni posts en papelera). `src/ranking` (constantes, `rank.util.ts` puro, `RankingService` de lectura, `AffinityWriter` con upsert atómico decay-then-add, `RankingListener` con `safe()`). `CommentCreatedEvent.tags`. `PostsService`: `engagementByPostIds`, recolector por lotes (`collectRanked`), `buildScorer`, home v2, explore y búsqueda de posts/notas con `rankAt` (cursor `c` = `rankAt`). `SearchService`: cuentas reordenadas por afinidad dentro del nivel textual (`UsersService.searchUserMatches`, pool de 200). Boost total ≤ 96 h. Specs con fechas fijas.
- **Falta / límites conocidos:** tope de 1000 filas escaneadas por stream y petición, 10 000 si la página sigue vacía (un stream gigante con muchos posts recientes sin afinidad puede dejar fuera algo muy antiguo con boost; al llegar al tope se sigue emitiendo cursor —último ítem o última fila escaneada— para no cortar la paginación, a costa de poder saltarse ítems); la búsqueda de cuentas solo reordena las 200 primeras coincidencias de texto; `post.shared` no tiene productor (el listener está listo); `findPublicUserIds` sigue cargando todos los ids públicos para D/explore; las afinidades de cuentas borradas caen por cascada pero las de posts borrados/ocultos ya acumuladas no se restan.
- **Necesito:** correr `npx prisma migrate deploy` en producción (crea tablas y rellena). Web y app: `npm run sync:api` (el contrato no cambia de forma; la semántica del cursor de explore/búsqueda sí: `c` = `rankAt`).
- **Sigue:** C1/C2 en web y app (sync + STATUS/ROADMAP); si el home crece, materializar candidatos o denormalizar autores públicos; productor de `post.shared` al compartir por chat.

### 2026-12-12 — Script para promover ADMIN (tarea)
- **Listo:** `npm run admin:create -- --email <correo> [--role ADMIN|SUPPORT|USER]` (`scripts/set-role.ts`); cierra sus sesiones.
- **Falta:** nada. **Necesito:** `DATABASE_URL` del entorno. **Sigue:** ver `src/admin/AGENTS.md`.

### 2026-12-12 — Admin etapa 2: reportes, moderación, baja definitiva y soporte (cierre de etapa, back-end)
- **Listo:** migración `20261212171357_admin_stage2_reports_support`. `src/reports` (`POST /api/reports`: post, nota, comentario, usuario, mensaje; 1 por objetivo y reportero, 20/24 h), `src/support` (tickets del usuario, máx. 3 abiertos), `src/moderation` (cola `/api/admin/reports`, `resolve` con DISMISS/WARN/HIDE/SUSPEND/BAN, `support-grants`, bandeja `/api/admin/tickets`, `content/unhide`, `users/:id/ban|unban`, job `TeardownService`). Ocultar = `hiddenAt/hiddenReason` en `posts`, `comments`, `messages`, filtrado en feed, explore, búsqueda, perfil, notas, guardados, likes y comentarios; el autor ve `hidden`. Notificaciones de sistema (`REPORT_UPDATE`, `CONTENT_HIDDEN`, `MODERATION_WARNING`, `TICKET_REPLY`, `TICKET_CLOSED`; `actor: null`, `refId`). SUPPORT: tickets sin grant; cola solo con grant `REPORTS`; solo DISMISS/WARN; nunca ve copias de chat.
- **Falta:** ámbitos `USERS`/`CONTENT`/`LIBRARY` del `SupportGrant` (el enum solo tiene `REPORTS`), métricas, bibliotecas en solo lectura, reportes de más tipos (market, grupos). El job de desmonte no usa lock distribuido (idempotente, pero con varias instancias puede repetir el borrado en S3).
- **Necesito:** `TEARDOWN_DELAY_DAYS` (30) y `TEARDOWN_JOB_ENABLED` (true) en producción; correr `prisma migrate deploy`.
- **Sigue:** web y app consumen el contrato (`npm run sync:api`); etapa 3 (vistas de chats ya existe solo-ADMIN).
- **Revisión Opus (ronda 1):** corregido: avisos de comentario oculto se borran de Actividad (`setCommentHidden` emite `comment.deleted`), nadie resuelve reportes propios ni sanciona/advierte a un ADMIN desde la cola, `unban` solo antes de `teardownAt` (atómico) y el desmonte usa el uuid completo. Deuda anotada: `postsCount`/`notesCount` del perfil cuentan lo oculto; `resolve` no deshace efectos laterales si falla la auditoría; tope de 20 reportes/3 tickets no es atómico; un SUPPORT puede atender su propio ticket; `CONTENT_HIDDEN` dice "tu publicación" también para comentarios/mensajes.

### AAAA-MM-DD — <tarea o fase> (tarea | cierre de fase)
- **Listo:** qué quedó funcionando y dónde (módulos, endpoints, migraciones).
- **Falta:** qué quedó pendiente de esta tarea/fase y por qué.
- **Necesito:** bloqueos, decisiones pendientes del dueño, dependencias de otros repos.
- **Sigue:** cuál es el siguiente paso concreto y dónde empezar.
```

Reglas: no borrar ni editar entradas anteriores (solo agregar); escribir concreto y con rutas
de archivos; si una fase se cierra, la entrada de cierre resume la fase completa.

---

### 2026-12-12 — Fase 6 v1.1: chat con sockets (tarea, back-end)
- **Listo:** `src/chat/realtime/` (gateway socket.io `/chat`, auth JWT con `validateSession` + revalidación cada 60 s, rooms por usuario y conversación, `typing`, emisión desde `ChatService` con el DTO de cada espectador, rechazo silencioso sin fugas). Deps: `@nestjs/websockets`, `@nestjs/platform-socket.io`, `socket.io` (dev: `socket.io-client`). Pruebas: `chat.gateway.spec.ts` (socket real), `socket-auth.service.spec.ts`, `chat.service.spec.ts`.
- **Falta:** Redis adapter (documentado en `src/chat/AGENTS.md`, para varias instancias); push móvil; límite de conexiones por usuario.
- **Necesito:** el proxy/balanceador debe permitir el upgrade a WebSocket en `/socket.io`; `CORS_ORIGIN` ya se reutiliza.
- **Sigue:** clientes sin polling (app y web).

### 2026-12-12 — Fase 6 v1: chat (tarea, back-end)
- **Listo:** módulo `src/chat/` (ver su `AGENTS.md`): `conversations`, `conversation_participants`, `messages` (migración `add_chat`), REST bajo `/api/chat` (lista inbox/solicitudes, abrir, mensajes por cursor, enviar con imagen opcional, presign, leído, aceptar/rechazar, borrar propio, `unread-count`) y `/api/admin/chat/*` (solo ADMIN, audita `CHAT_VIEWED`). `StorageKeys.chatImageKey`. `AdminService.recordChatView`. Tiempo real por polling (ver `PROCESSES.md`). Pruebas: `chat.service.spec.ts`. openapi regenerado.
- **Falta:** WebSocket/push (gancho: evento `message.sent`); audio/video, compartir posts y grupales; borrado real de mensajes eliminados y limpieza S3 al cerrar cuenta; bloqueo de usuarios; vista de chats en el panel admin de los clientes.
- **Necesito:** correr `npm run prisma:deploy` en producción (la migración añade un valor al enum `AdminAuditAction`).
- **Sigue:** clientes (app y web): Mensajes desde la cabecera de Inicio.

### 2026-12-12 — Fase 7 v1: notificaciones (tarea, back-end)
- **Listo:** módulo `src/notifications/` (ver su `AGENTS.md`): tabla `notification_items` sin FKs (migración `add_notifications`), listener de eventos (`follow`/`unfollow`/`like`/`unlike`/`comment`/`comment.deleted`/`post.deleted`), `GET /api/notifications`, `/unread-count`, `POST /read-all`, `POST /:id/read`. Eventos nuevos en `src/events/domain-events.ts`; `UsersService.filterActiveUserIds`. Privacidad al leer en `adapters/notification-hydrator.ts`. Gancho de push: `channels/notification-channel.ts`. Pruebas: `notifications.*.spec.ts`, `notification-hydrator.spec.ts` y los specs de social/posts. openapi regenerado.
- **Falta:** push y sockets; `message.sent`/`post.created`; "contenido oculto" (admin etapa 2) en el hidratador; `unread-count` cuenta filas crudas (puede exceder lo visible si un actor está suspendido).
- **Necesito:** correr `npm run prisma:deploy` en producción.
- **Sigue:** clientes (app y web) pintan Actividad y el punto del menú; push cuando haya tokens de dispositivo.

### 2026-12-12 — Fase 9: búsqueda y explore (cierre de fase, back-end)
- **Listo:** módulo `src/search/` con `GET /api/search?q&type=users|posts|notes` y
  `GET /api/explore`. Cuentas: `UsersService.searchUserMatches` (SQL con `User.searchText` + índice
  trigram; migración `20261212120000_add_user_search`, **requiere `pg_trgm`**). Publicaciones y
  notas: `PostsService.search`/`explore`, siempre restringidas a `UsersService.findVisibleAuthorIds`
  (públicos activos + follow mutuo + el propio viewer). Suspendidos, baneados y sin correo
  confirmado no aparecen (tampoco en el descubrimiento del home). Pruebas en `search.service.spec.ts`,
  `users.service.spec.ts`, `posts.service.spec.ts`, `search-text.util.spec.ts`.
- **Falta:** orden por afinidad y por `rankAt` v2 (Fase 5: hoy es recencia, `createdAt` desc);
  `type=market` (Fase 8); popularidad en Explore; trigram en descripciones/notas (hoy `ILIKE`
  sin índice, con el filtro de autores); `findPublicUserIds` carga todos los ids públicos
  (límite conocido del home, ahora también de Explore/búsqueda). No existe "contenido oculto" ni
  privacidad por nota todavía: cuando lleguen (admin etapa 2, notas con audiencia) hay que
  sumarlos a `listRecent`/`findVisibleAuthorIds`.
- **Límites conocidos (revisión Opus):** `searchUserMatches` cuenta seguidores por fila antes del LIMIT (con `q` de 1–2 letras recorre casi todo); búsqueda de obra/notas distingue acentos.
- **Necesito:** correr `prisma migrate deploy`; el usuario de BD debe poder `CREATE EXTENSION
  pg_trgm` (en RDS es posible con rds_superuser; si no, crear la extensión a mano antes).
- **Sigue:** clientes (web y app) consumen el contrato; después Notificaciones y Chat.

### 2026-12-12 — Cambiar username cada 15 días (tarea)
- **Listo:** `PATCH /api/users/me/username` (`UsersService.changeUsername`), columna
  `User.usernameChangedAt` (migración `20261212060000_add_username_changed_at`), `Me` expone
  `usernameChangeAvailableAt`. Errores con `code`: `USERNAME_CHANGE_COOLDOWN` (403, trae
  `availableAt`) y `USERNAME_TAKEN` (409). Pruebas en `users.service.spec.ts`; openapi exportado.
- **Falta:** redirección de `/u/<viejo>` al nuevo (no se guardan usernames anteriores).
- **Necesito:** nada.
- **Sigue:** web y app lo consumen en Editar perfil (rama `claude/project-thread-h1csj0`).

### 2026-12-12 — Publicar sin carpeta y fuera MinIO (tarea)
- **Listo:** `FileAsset.ownerId` + `folderId` opcional (migración
  `20261212040057_file_owner_optional_folder`, con backfill). `POST /api/files/presign` y
  `/files/confirm` suben sin carpeta (`users/{id}/uploads/…`); `findOwnedByUser` valida por
  `ownerId`; borrar un post borra sus archivos sueltos sin otro uso. MinIO fuera de
  `docker-compose.yml` y `.env.example`; `AWS_S3_PUBLIC_ENDPOINT` eliminado (ya no hace falta).
- **Falta:** mover un archivo suelto a una carpeta (no hay endpoint; no lo pidió nadie aún).
- **Necesito:** bucket de desarrollo en AWS (`micelio-dev`) con la CORS/IAM de `STORAGE.md`.
- **Sigue:** web y app publican eligiendo el archivo del dispositivo, carpeta opcional.

### 2026-12-12 — Imágenes S3: home con lo propio, URLs estables y keys por usuario (tarea)
- **Listo:** `getHomeFeed` mete al propio viewer en el stream S (lo publicado aparece en el home
  al instante). Lectura con `StorageService.getSignedDownload` → `{url, expiresAt}`: TTL
  `AWS_S3_DOWNLOAD_URL_EXPIRES_IN` (6 h) firmado por ventanas de TTL/2, así que la URL es
  estable y cacheable (antes: URL nueva de 5 min en cada respuesta → re-descargas y `403`).
  `AWS_S3_PUBLIC_ENDPOINT` opcional para MinIO con la app en teléfono. Keys centralizadas en
  `src/storage/storage-keys.ts`, todo bajo `users/{userId}/` y extensión desde el `mimeType`.
  Doc nueva `docs/STORAGE.md` (esquema, CORS, IAM, diagnóstico). Specs nuevos en `src/storage`.
- **Falta:** no se probó contra un bucket real (sin acceso desde este entorno). Borrar
  `users/{id}/` al cerrar una cuenta queda para el flujo de cierre de cuenta.
- **Necesito:** que el bucket de producción tenga la CORS y la política IAM de `STORAGE.md` y
  que `AWS_REGION` sea la región real del bucket.
- **Sigue:** web y app invalidan el home al publicar (misma rama en sus repos).

### 2026-12-04 — Cuenta: verificación de correo y contraseñas (tarea, etapa 1 del flujo de usuario)
- **Listo:** módulo `src/mail` (`MailService`: Brevo por HTTP, consola sin clave);
  `EmailCodesService` y tabla `email_codes` en `auth`; `User.emailVerifiedAt`. `register` ya no
  inicia sesión; `login` responde `403 EMAIL_NOT_VERIFIED` sin correo confirmado; endpoints
  `verify-email`, `verify-email/resend`, `password/forgot`, `password/reset`, `password/change`.
  `HttpExceptionFilter` copia `code`/`details` al envelope de error. Cambiar o restablecer la
  contraseña cierra las demás sesiones (`bumpTokenVersion`, de la etapa 1 de admin). Specs nuevas en
  `src/auth/*.spec.ts`; probado de punta a punta contra el servidor con Postgres local.
- **Falta:** clientes web y app (pantallas de verificación,
  recuperar y cambiar contraseña) tras `sync:api`.
- **Necesito:** que el dueño ponga `BREVO_API_KEY`, `MAIL_FROM` y `MAIL_FROM_NAME` en el
  entorno de producción, con el dominio autenticado en Brevo.
- **Sigue:** `sync:api` en web y app y las pantallas del flujo. Plan completo:
  https://claude.ai/artifact/EagaSZ2k6rsDyVtf5ycoAE

### 2026-09-03 — Deshacer el ciclo de tres módulos (tarea, refactor puro)
- **Listo:** like/guardar/comentar movidos de `social` a `posts`
  (`src/posts/post-interactions.{service,controller}.ts` nuevos, DTOs movidos a `src/posts/dto/`).
  `social` ya no importa `PostsModule`; ninguno de los dos necesita `forwardRef` en ese borde —
  confirmado arrancando el `AppModule` real. El único ciclo que queda es `users`↔`social`
  (Fase 3, sin cambios). **Cero cambio de contrato HTTP**: verificado por el propio hijo con un
  diff estructural del `openapi.json` (ignorando `tags`/`operationId`, que sí cambian porque el
  handler ahora vive en otro controlador) y, de forma independiente por mí, comparando
  `paths`/`components.schemas` byte a byte antes/después — idénticos. 154 tests (mismos de
  antes, migrados sin agregar cobertura nueva), lint/build en verde.
- **Necesito:** nada bloqueante. `docs/ARCHITECTURE.md` y `docs/PROCESSES.md` quedaron
  actualizados contando qué pasó (la entrada anterior de `ARCHITECTURE.md` que decía "pendiente
  de decidir con el dueño" ahora cuenta la decisión y el resultado, sin borrar el historial).
- **Falta:** nada de esta tarea.
- **Sigue:** Fase 5 del `ROADMAP.md` (afinidad y ranking, módulo `ranking`) — con la deuda
  técnica de Fase 4 despejada (DTOs completos, tokens unificados, ciclo deshecho), no hay nada
  pendiente entre repos antes de arrancarla.

### 2026-09-03 — Completar DTOs de respuesta faltantes (tarea, deuda técnica)
- **Listo:** `docs/openapi.json` ya cubre las 8 rutas que faltaban: `folders` completo
  (`FolderResponseDto`/`FolderDetailResponseDto`/`FolderCountDto`/`FolderPathItemDto`), `GET
  /api/health`, `POST /api/auth/logout`, `PATCH /api/admin/users/:id/role`. Verificado por mí de
  forma independiente: lint/build/test (154/154)/api:export en verde.
- **Necesito — dos discrepancias reales encontradas al confirmar las formas contra el código
  (no corregidas, son tuyas para decidir):**
  1. `API-CONTRACTS.md` dice que `Folder._count` siempre viene, pero `POST /api/folders` y
     `PATCH /api/folders/:id` devuelven la fila cruda de Prisma **sin** ese agregado (no usan
     `include`). El DTO quedó fiel al código real (`_count` opcional en la base, requerido solo
     en el detalle) en vez de mentir sobre lo que el contrato prometía. ¿La prosa del contrato es
     aspiracional y hay que corregirla, o `create`/`update` deberían empezar a incluir `_count`
     para ser consistentes con el resto?
  2. `DELETE /api/folders/:id` documenta `204` pero el handler no tiene `@HttpCode(204)` (a
     diferencia de sus equivalentes en `posts`/`social`, que sí lo tienen) — hoy responde `200`
     por defecto de Nest. Bug preexistente, no introducido por esta tarea; se dejó igual porque
     corregirlo cambia comportamiento real de la API y no era el alcance pedido.
- **Falta:** nada de esta tarea.
- **Sigue:** el refactor del ciclo de tres módulos (`users`↔`social`↔`posts`) que decidiste
  hacer ahora, en una tarea aparte.

### 2026-09-03 — Fase 4: likes, guardados y comentarios (cierre de fase, back-end)
- **Listo:**
  - **`Like`, `SavedPost`, `Comment`** en `prisma/schema.prisma` exactos a `DATA-MODEL.md`;
    migración `20260903002142_add_likes_saves_comments`.
  - **Likes**: `POST/DELETE /api/posts/:id/like` (idempotentes, mismo criterio que `follow`:
    reintento no reemite `post.liked`/`post.unliked`); `GET /api/posts/:id/likes` (`403` si el
    viewer no es el autor).
  - **Guardados**: `POST/DELETE /api/posts/:id/save`, `GET /api/me/saved` (post completo +
    `savedAt`). Mismo criterio de idempotencia.
  - **Comentarios**: `POST/GET /api/posts/:id/comments`, `GET /api/comments/:id/replies`,
    `PATCH/DELETE /api/comments/:id`. **Anidados desde el inicio** con un solo nivel real:
    responder a una respuesta cuelga del mismo raíz (`parentId = parent.parentId ?? parent.id`).
    Borrar un raíz cascada sus respuestas (a nivel de base de datos).
  - `PostResponseDto.viewerHasLiked/viewerHasSaved/likeCount/commentCount` ya no son `0`/`false`
    fijos — `SocialService.getInteractionInfoFor` los agrega en una sola pasada, sin que `posts`
    consulte `Like`/`SavedPost`/`Comment` con Prisma (regla 7 respetada).
  - Todo endpoint nuevo con DTO de respuesta decorado desde el inicio (no backfill posterior) —
    `docs/openapi.json` regenerado, 7 rutas y 8 schemas nuevos verificados.
  - `docs/DATA-MODEL.md`, `docs/PROCESSES.md`, `src/social/AGENTS.md`, `src/posts/AGENTS.md`,
    `docs/ROADMAP.md` (3 casillas) actualizados. Verificado por mí de forma independiente:
    lint/build/test (154/154)/api:export en verde, además de leer a mano la lógica de
    idempotencia y de anidamiento de comentarios.
- **Falta:** nada de las 3 tareas de la fase. Fase 5 (afinidad/ranking) es la siguiente del back
  — ya tiene consumidores listos para escuchar (`post.liked/unliked/saved/unsaved`,
  `comment.created`), no implementados aquí a propósito (fuera de alcance de esta fase).
- **Necesito — dos cosas para que revises:**
  1. **Hallazgo arquitectónico real, no una decisión mía:** implementar like/guardar/
     comentar en `social` (como indica su propio `AGENTS.md`) hizo que el ciclo `users` ↔
     `social`, ya documentado en `ARCHITECTURE.md`, se volviera de **tres módulos**
     (`users` ↔ `social` ↔ `posts`). Se resolvió con `forwardRef` en los tres módulos —sigue sin
     haber acceso cruzado a tablas ajenas, el cruce sigue siendo por servicio público— pero
     `ARCHITECTURE.md` quedó actualizado con esto marcado explícitamente "a revisar por el
     dueño": ¿un ciclo de tres módulos es arquitectura estable, o en una fase futura conviene
     mover like/guardar/comentar a `posts` (donde ya vive el resto del contenido) para
     deshacerlo? No se decidió, solo se resolvió lo mínimo para que la fase cerrara.
  2. Ambigüedades menores resueltas con la opción más simple, sin bloquear: límite de
     `Comment.body` en 1000 caracteres (el contrato solo pedía "razonable"); `commentCount`
     cuenta raíces + respuestas (no solo raíces); un post guardado sigue apareciendo en
     `GET /api/me/saved` aunque el autor se vuelva privado después de guardarlo (se trata como
     marcador, no se revalida visibilidad en cada lectura); la regla `403`/`404` de visibilidad
     se aplicó también a like/unlike aunque esa sub-sección del contrato no la repetía
     explícitamente (sí lo hacen las de guardados/comentarios, y es el criterio consistente en
     todo el módulo).
- **Sigue:** Fase 5 del `ROADMAP.md` (afinidad y ranking personalizado, módulo `ranking`) usando
  este mismo protocolo de orquestación.

## Entradas

### 2026-12-12 — Cierre del flujo del usuario normal (cierre de fase)
- **Listo:** privacidad por nota (`PostAccessService`, `visibility`/`PostAudience`, aplicada en perfil, detalle, búsqueda, Explore, home, guardados, notificaciones y conteos); papelera de 30 días (módulo `trash`, soft delete de posts/notas/carpetas, restaurar, borrar definitivo, job de purga 03:00 con limpieza S3); cierre de cuenta con gracia (`POST /api/auth/close-account`, `CLOSED`, reactivación al iniciar sesión, job 03:30, `user.deleted`); `fileAssetId` en imágenes de notas y medios; migración `flow_privacy_trash_closure` (limpia en BD vacía, sin drift). Envs nuevas: `TRASH_RETENTION_DAYS`, `ACCOUNT_DELETION_GRACE_DAYS` (ambas 30).
- **Falta:** comentarios y archivos sueltos de biblioteca siguen con borrado inmediato (decisión: efímeros / ya bloqueados si están en uso). Aviso por correo al cerrar la cuenta (con la fecha) no se envió. Los chats con una cuenta cerrada siguen listados hasta que se borre. La gracia reserva correo/username/cédula.
- **Límites conocidos (revisión):** comentarios, likes y conteos de seguidores aún muestran cuentas CLOSED; contenido de una cuenta cerrada responde 403 en vez de 404 en algunas rutas; `restore` de carpeta prueba 5 sufijos de nombre; las purgas diarias procesan un lote por corrida (200 posts/carpetas, 50 cuentas); `notification_items` de otros sobre posts de una cuenta borrada quedan huérfanos (no se ven). Un miembro de un GROUP sigue viendo la nota si deja de ser mutuo.
- **Necesito:** correr `prisma migrate deploy` en producción; los jobs usan `@nestjs/schedule` (un solo proceso por réplica: son idempotentes, varias réplicas solo repiten trabajo).
- **Sigue:** admin etapa 2 (usa `CLOSED` como un estado más; la baja del admin sigue siendo `BANNED`).


### 2026-12-04 — Etapa 1 del admin: usuarios, verificado y auditoría (tarea, back-end)
- **Contexto:** alcance y decisiones del dueño en el análisis del módulo admin
  (https://claude.ai/artifact/Rj7wR1YPtHUVazxofMnj54): etapas, permisos, modelo y preguntas.
- **Listo:**
  - **Roles vs. tipos** (decisión del dueño): `Role` = `USER|ADMIN|SUPPORT` (permisos);
    `AccountType` = `STUDENT|TEACHER|DIRECTIVE|COLLECTIVE|INSTITUTION|COMMUNITY` (identidad
    pública, un tipo por cuenta). Migración `20261204234500_admin_stage1_accounts` **migra
    datos** (`role TEACHER` → `USER` + `accountType TEACHER`) antes de recrear el enum;
    verificada contra Postgres real con un profesor sembrado y sin drift
    (`prisma migrate diff --exit-code`).
  - **Tipo de usuario**: `PATCH /api/users/me/account-type`; `TEACHER`, `DIRECTIVE` e
    `INSTITUTION` esperan aprobación en `requestedAccountType`. `UserPublic` gana `accountType`
    e `isVerified`; `Me` gana `requestedAccountType`.
  - **Sesiones**: `tokenVersion` en `User` y `tv` en los JWT; `validate-session.ts` relee estado,
    versión y **rol** de la base en cada petición y refresh (antes el rol venía del token). Login
    rechaza cuentas suspendidas/dadas de baja con `403` + `code` después de la contraseña.
  - **Panel** (`src/admin`): listado con búsqueda (nombre, username, correo, cédula exacta) y
    filtros, ficha, cambio de rol, suspensión/reactivación, regalo y revocación de verificado,
    cola de solicitudes de tipo, auditoría. Todo solo ADMIN, todo auditado.
  - `HttpExceptionFilter` copia `code`/`details` al envelope (mismo cambio, con las mismas
    líneas, que la rama del flujo de cuenta para que el merge sea trivial).
  - Verificado: lint, build, **15 suites / 229 tests** (38 nuevos), `api:export`, y prueba de
    punta a punta contra el API real (registro, búsqueda por cédula, 403 a no-admin, solicitud y
    aprobación de tipo, verificado visible en el perfil público, suspensión que invalida el token
    viejo con 401 y da 403 `ACCOUNT_SUSPENDED` con motivo y fecha en el login, reactivación,
    400 al cambiarse el propio rol, auditoría con usernames).
- **Falta:** clientes (panel web, check de verificado con color por tipo en web y app, elegir
  tipo en el perfil). Etapa 2 (reportes, ocultar, baja definitiva, `SupportGrant`). Cobro del
  verificado (depende de pagos).
- **Necesito:** el tipo "Grupo" pasó a `COMMUNITY` ("Comunidad") para no chocar con la Fase 10 (reversible); confirmar la
  anonimización a 30 días de la baja definitiva (etapa 2).
- **Coordinación:** la rama del flujo de cuenta (`claude/project-thread-m03f63`) agrega
  `emailVerifiedAt`/`EmailCode` y llamará a `UserAccountsService.bumpTokenVersion` al cambiar la
  contraseña. Quien fusione segundo rehace su migración sobre `main` si `schema.prisma` choca.
- **Sigue:** clientes de la etapa 1 (`npm run sync:api` en web y app).

### 2026-09-07 — Hueco de contrato encontrado por front-end: `fileAssetId` de bloques IMAGE (tarea, anotación entre repos)
- **Listo:** nada de código; es la traslación de un hallazgo real de `micelio-front-end` al
  cerrar su parte de la Fase 4.6 (ver su `docs/STATUS.md`), como pide `ORCHESTRATION.md` cuando
  un cliente encuentra un hueco de contrato en vez de improvisar una forma ad-hoc.
- **Necesito — decisión del dueño del producto:** `PostBlockResponseDto` (un bloque `IMAGE` de
  una nota ya guardada) solo devuelve `image: { url, expiresAt, width, height }` — nunca el
  `fileAssetId` de origen. Como `PATCH /api/posts/notes/:id` reemplaza `blocks` completo (sin
  deltas, por diseño), un cliente que edite una nota existente **no puede** reenviar un bloque
  `IMAGE` preexistente tal cual: no tiene el id para reconstruir el body. Los dos clientes lo
  resolvieron obligando a re-elegir la imagen de cada bloque `IMAGE` preexistente antes de
  guardar una edición (fricción de UX real, no un bug). La corrección de fondo —agregar
  `fileAssetId` a `PostBlockResponseDto.image` (y a `cover`)— es un cambio de contrato: toca
  `src/posts/dto/post-response.dto.ts` y `PostsService.buildAssetView`/`buildBlockView`, y
  requiere `sync:api` en los dos clientes después.
- **Falta:** decidir si se justifica (dispara el disparador 1 de `ORCHESTRATION.md`: cambia una
  forma que consumen los tres repos) antes de tocar código.
- **Sigue:** si el dueño confirma, es una tarea corta de back-end (bloque D breve porque es
  agregar un campo a una forma ya decidida, no diseñarla desde cero) antes de la Fase 6.

### 2026-09-07 — Fase 4.6: notas (cierre de fase, back-end)
- **Listo:**
  - **Esquema**: `PostKind (MEDIA|NOTE)`, `PostBlockType (PARAGRAPH|HEADING|QUOTE|IMAGE)`,
    `Post.title`/`Post.coverFileAssetId` y tabla `post_blocks` — migración
    `20260907162743_add_notes` (el `DEFAULT 'MEDIA'` de la columna `NOT NULL` rellenó las filas
    existentes; sin backfill manual). Generada con `npx prisma migrate dev` contra un Postgres
    real (instalado en este sandbox — `apt-get install postgresql`, sin Docker disponible aquí),
    no a mano.
  - **Endpoints**: `POST /api/posts/notes`, `PATCH /api/posts/notes/:id`,
    `GET /api/users/:username/notes` (`src/posts/posts.controller.ts`/`posts.service.ts`).
    `GET /api/posts/:id` y `DELETE /api/posts/:id` sirven ambos `kind` sin cambios;
    `PATCH /api/posts/:id` responde `400` si manda `media` sobre una nota.
    `PATCH /api/posts/reorder` limita `owned` a `kind: MEDIA`, así que el id de una nota nunca
    calza con el conjunto esperado y cae en el mismo `400` — sin código especial para rechazarla.
  - **Validación por tipo de bloque y derivación del `excerpt`** en
    `src/posts/utils/note-blocks.util.ts` (`assertBlocksAreValid`, `deriveExcerpt`,
    `noteTextForTags`), con su propio spec (`note-blocks.util.spec.ts`) — igual que
    `tags.util.ts`. Se valida en el servicio, no encadenando `@ValidateIf` en el DTO: la regla
    depende de un campo hermano (`type`) y un `BadRequestException` explícito es más simple y
    más difícil de romper por accidente que varios `@ValidateIf` compitiendo por la misma
    propiedad.
  - **`notesCount` en `UserPublic`**: `PostsService.countByAuthorIds` ganó un parámetro `kind`
    (antes contaba todo); `users` lo llama dos veces (`MEDIA`/`NOTE`) en paralelo, mismo patrón
    que ya usaba para `postsCount`. `GET /api/users/:username/posts` ahora filtra `kind: MEDIA`.
  - **Home feed**: `fetchRanked` no filtra por `kind` (sin cambios); se verificó a mano que
    ninguna de sus consultas lo hiciera antes de cerrar la fase.
  - **`docs/openapi.json` regenerado**: 3 rutas nuevas (`/posts/notes`, `/posts/notes/{id}`,
    `/users/{username}/notes`) y 4 schemas nuevos (`CreateNoteDto`, `UpdateNoteDto`,
    `NoteBlockInputDto`, `PostBlockResponseDto`), `PostResponseDto` con `kind`/`title`/`excerpt`/
    `cover`/`blocks` (opcionales, según `kind`) y `UserPublicView` con `notesCount` — verificado
    leyendo el JSON resultante, no asumido.
  - **Verificado por mí, no reportado por un hijo** (sesión única, sin delegar esta fase):
    `npm run lint`, `npm run build` y `npm test` (**11 suites, 191 tests**, 27 nuevos) en verde,
    y `npm run api:export` con el resultado inspeccionado. Sin entorno con Postgres/Docker
    preinstalado en este sandbox: se instaló `postgresql-16` localmente y se aplicaron las 8
    migraciones previas más la nueva contra una base real — no solo contra mocks.
- **Falta:** la **revisión final en Opus 5** que pide la cabecera de esta fase (disparador 6:
  cambia el contrato que consumen los dos clientes) — no se ejecutó en esta tarea porque esta
  sesión corrió en Sonnet 5 de punta a punta; queda pendiente antes de dar la fase por cerrada
  del todo según `ORCHESTRATION.md`.
- **Necesito:** nada bloqueante para los clientes — el contrato está cerrado y exportado. La
  revisión en Opus 5 de arriba es lo único que falta del lado de back-end.
- **Sigue:** la parte de clientes de la Fase 4.6 (`micelio-front-end`, `micelio-app`): tab Notas
  en el perfil, lector, editor y tarjeta de nota en el home, todo sobre este contrato ya cerrado
  (`npm run sync:api` puede correrse ya).

### 2026-09-07 — Política de modelos por fase y tarea (tarea, proceso entre repos)
- **Listo:** `ORCHESTRATION.md` reemplaza la tabla abstracta de "Modelos por rol" (que decía
  "razonamiento alto"/"balanceado", sin nombres) por una política concreta, pedida por el dueño
  del producto: **la regla base es Sonnet 5** y Opus 5 queda restringido a una **lista cerrada de
  seis disparadores** — decidir una forma de contrato que consumen los tres repos, matemática
  exacta (feed, afinidad, orden de búsqueda), frontera de permisos/privacidad, tocar
  `ARCHITECTURE.md`, un gate que falla o una ambigüedad real, y la revisión final de una fase que
  tocó back-end.
- **La parte que de verdad ahorra no es la elección, es el agrupamiento.** Alternar modelos
  dentro de una fase obliga a recargar el contexto del repo cada vez, así que una fase se ejecuta
  en **dos bloques con un solo handoff**: bloque D (Opus 5, corto, **no escribe código** — deja la
  forma exacta escrita en `API-CONTRACTS.md`/`DATA-MODEL.md`) y bloque I (Sonnet 5, todo el resto,
  **no decide formas de datos**). El criterio de salida del bloque D es que un agente que no
  participó en la decisión pueda implementarla sin volver a decidir nada — que es justamente lo
  que hace barato el bloque I.
- **No se cambia de modelo en caliente:** si aparece un disparador a mitad del bloque I, se anota
  y se junta para un bloque D corto al final o en la fase siguiente. **Única excepción:** los
  permisos y la privacidad, que sí paran la implementación en el acto — seguir construyendo sobre
  una frontera mal puesta cuesta más que perder el agrupamiento.
- **Asignación por fase** (línea "**Modelo**" en cada fase del `ROADMAP.md`): 4.6 notas → Sonnet 5
  completa (su diseño ya quedó cerrado hoy; solo la revisión final es Opus 5); 5 ranking, 6 chat,
  7 notificaciones, 9 búsqueda, 10 grupos y 11 admin → bloque D + bloque I; 8 market → Sonnet 5
  completa (contrato ya escrito, sin pagos); 12 futuro → Opus 5 con el dueño presente;
  transversales → Sonnet 5 salvo rate limiting y auditoría.
- **Falta:** nada de esta tarea. Es documentación de proceso; no se tocó código.
- **Necesito:** que el dueño confirme la lista de seis disparadores, sobre todo dos decisiones
  discutibles: (1) la Fase 8 (market) quedó **entera** en Sonnet 5 porque `MarketItem` ya tiene su
  forma exacta escrita y los pagos están fuera de alcance — si quiere revisión de Opus ahí, es una
  línea; (2) la Fase 4.6 arranca directo en Sonnet 5 apoyándose en que el diseño de las notas ya
  está cerrado, lo cual es cierto **si** valida ese diseño (ver la entrada anterior).
- **Sigue:** Fase 4.6 (notas) en este repo, en Sonnet 5.

### 2026-09-07 — Notas y rediseño de perfil: planeación + Fase 4.5 (cierre de fase)
- **Listo (planeación, tres repos):** el dueño del producto pidió tres cosas — notas tipo
  columna de opinión, cabecera de perfil rediseñada (banner + contadores) y paleta nueva — y las
  tres quedaron **especificadas antes de tocar código**:
  - `PRODUCT.md` (canónico + las dos copias, sincronizadas y verificadas por diff): decisiones
    **#13** (notas), **#14** (cabecera de perfil) y **#15** (paleta), más la sección de notas en
    "Funcionalidades" y la tabla de la paleta con sus Pantone.
  - `ROADMAP.md` de los tres repos: **Fase 4.5** (paleta + perfil) y **Fase 4.6** (notas), en ese
    orden y no al revés — el tab Notas vive en la cabecera nueva, así que construir las notas
    primero obligaría a rehacer su UI en la 4.5. Se usaron fases fraccionarias en vez de
    renumerar: "Fase 5 = ranking" está referenciada en decenas de sitios y el precedente de la
    Fase 0.5 ya existía.
  - `API-CONTRACTS.md`: `bannerUrl`/`postsCount`/`notesCount` en `UserPublic`, presign+confirm
    del banner, `kind` en `Post`, la forma completa de una nota (`title`, `excerpt`, `cover`,
    `blocks`) y sus tres endpoints, notas en el home feed y `type=notes` en la búsqueda.
  - `DATA-MODEL.md` y `ARCHITECTURE.md`: `User.bannerKey`, `PostKind`, `PostBlock`,
    `Post.title`/`coverFileAssetId`, y la **desviación 4** con las dos alternativas descartadas
    para las notas.
- **Decisión de diseño de las notas (la que más importa revisar):** una nota **no** es una
  entidad nueva, es un `Post` con `kind: NOTE`. El dueño las pidió "tal cual como si fueran una
  publicación" (comentar, like, guardar, compartir, home, búsqueda); con una entidad aparte, cada
  una de esas mecánicas necesitaría tablas espejo o volver polimórficas las tres tablas de la
  Fase 4, y `ranking`, `notifications` y `search` cargarían con dos formas para siempre. El costo
  aceptado —columnas nulas según el `kind`— está acotado en la capa de servicio. Todo el
  razonamiento, en `ARCHITECTURE.md` (desviación 4).
- **Listo (Fase 4.5, back-end):**
  - `bannerKey` en `User` (migración `20260907153925_add_user_banner_key`) +
    `POST /api/users/me/banner/presign`, `PATCH /api/users/me/banner`,
    `DELETE /api/users/me/banner`. Avatar y portada **dejaron de estar escritos dos veces**:
    comparten `presignProfileImage`/`confirmProfileImage` parametrizados por un
    `ProfileImageSpec` (prefijo, columna, tope, etiqueta). Los mensajes de error del avatar no
    cambiaron.
  - `bannerUrl` y `postsCount` en `UserPublic`. El conteo lo aporta
    `PostsService.countByAuthorIds` (un `groupBy`, batched por página) — `users` no cuenta la
    tabla `posts` por su cuenta. Ambos campos se devuelven también en la vista limitada de un
    perfil privado: dicen cuánto hay, no qué hay.
  - `UPLOAD_MAX_BANNER_MB` (10 MB) en `env.validation.ts`, `configuration.ts` y `.env.example`.
  - `docs/openapi.json` regenerado con las dos rutas nuevas y los dos campos nuevos.
  - Verificación corrida por mí, no reportada por un hijo: `npm run lint`, `npm run build`,
    `npm test` (**10 suites, 164 tests**, 12 nuevos entre portada y `postsCount`) y
    `npm run api:export`, con `paths` y `components.schemas.UserPublicView` inspeccionados en el
    JSON resultante. Las migraciones se generaron contra un Postgres real, no a mano.
- **Desviación arquitectónica que hay que revisar:** `users` ↔ `posts` volvió a ser un ciclo
  (`forwardRef` en tres puntos de inyección), porque el perfil ahora agrega un dato de `posts`.
  **No** es el ciclo de tres módulos que se deshizo el 2026-09-03: `social` sigue sin depender de
  `posts`, y este es exactamente la misma forma del ciclo `users` ↔ `social` que la desviación 2
  ya acepta. La alternativa sin ciclo era un contador denormalizado en `User`, descartada porque
  un contador que se desincroniza le miente al usuario. Anotada como **desviación 5** en
  `ARCHITECTURE.md`.
- **Trampa encontrada y documentada:** `npm run api:export` bootea el `AppModule` real, así que
  **necesita `.env`**; sin él muere sin imprimir nada (`logger: false` + promesa sin `catch`) y
  deja `docs/openapi.json` viejo. Pasó en esta misma tarea y costó un rato de desconcierto — ya
  está en `PROCESSES.md` ("Exportación del contrato"). Vale la pena arreglar el script para que
  falle ruidosamente; no se hizo aquí para no mezclarlo con la fase.
- **Falta:** la Fase 4.6 completa (notas) en este repo, y la parte de clientes de la 4.5
  (cabecera de perfil, subida de banner) en `micelio-front-end` y `micelio-app`.
- **Necesito:** que el dueño del producto confirme dos cosas antes de la 4.6 — (1) el diseño de
  notas como `Post` con `kind` en vez de entidad propia, y (2) que el orden 4.5 → 4.6 (perfil
  antes que notas) es el que quiere; si prefiere las notas primero, hay retrabajo de UI.
- **Sigue:** la parte de clientes de la Fase 4.5 (`sync:api` ya puede correrse: el contrato está
  exportado). Después, Fase 4.6 en este repo.

### 2026-09-02 — Protocolo de orquestación jefe+hijos (tarea, proceso entre repos)
- **Listo:** `docs/ORCHESTRATION.md` — protocolo para ejecutar una fase en los tres repos con
  supervisión mínima del dueño: back-end siempre primero (contrato cerrado y exportado antes de
  que front/app empiecen), un gate mecánico que el jefe verifica corriendo los comandos de
  calidad él mismo (nunca confía en el reporte de un hijo), delegación a subagentes con alcance
  explícito y prohibición de inventar forma de contrato ante ambigüedad, tabla de qué modelo usar
  según el rol, y una lista cerrada de los únicos tres casos donde el jefe debe pausar y
  preguntar en vez de ejecutar. Enlazado desde el `AGENTS.md` de los tres repos.
- **Falta:** unificar los tokens de `DESIGN-SYSTEM.md` de front-end y app en un archivo fuente
  único verificable por diff (hoy siguen siendo prosa duplicada) — queda anotado en el propio
  `ORCHESTRATION.md` como pendiente, no se hizo en esta tarea.
- **Necesito:** que el dueño del producto revise el protocolo una vez, ya que cambios futuros a
  este documento requieren su acuerdo explícito (misma regla que `ARCHITECTURE.md`).
- **Sigue:** usar este protocolo para ejecutar la Fase 4 (`Interacciones`) en los tres repos.

### 2026-09-02 — Contrato exportable a OpenAPI (tarea, preparación Fase 4)
- **Listo:** `docs/API-CONTRACTS.md` sigue siendo la fuente de reglas de negocio y algoritmos,
  pero las formas exactas de petición/respuesta ahora también se exportan como OpenAPI real:
  `UserPublicView`/`MeView`/`FeedSettingsView` (antes `interface`, ahora clases decoradas en
  `src/users/users.service.ts`), DTOs de respuesta de `posts`, `files`, `social` y `auth`
  completados con `@ApiProperty`/`@ApiPropertyOptional`, decorador reutilizable
  `ApiCursorPaginatedResponse` para listas paginadas (`src/common/dto/cursor-pagination.dto.ts`),
  y las rutas de los 8 controladores con `@ApiOkResponse`/`@ApiCreatedResponse` donde existe un
  DTO real. Nuevo `npm run api:export` (`scripts/export-openapi.ts`) → `docs/openapi.json`
  (committeado; se regenera con ese comando, no se edita a mano). `micelio-front-end` y
  `micelio-app` generan sus tipos desde ese archivo (`npm run sync:api`) en vez de retipar a mano
  leyendo la prosa de `API-CONTRACTS.md`.
- **Falta:** 3 rutas sueltas y el módulo `folders` completo no tienen DTO de respuesta, así que
  quedan fuera del OpenAPI exportado: `GET /api/health`, `PATCH /api/admin/users/:id/role`,
  `POST /api/auth/logout`, y las 5 rutas de `src/folders/folders.controller.ts` (el servicio
  devuelve el `Folder` de Prisma más extensiones ad-hoc `_count`/`path`, sin DTO). No se inventó
  un DTO para no fijar una forma que nadie decidió.
- **Necesito:** que el dueño del producto decida la forma exacta de respuesta de `folders` (hoy
  expone el modelo de Prisma tal cual) para poder darle DTO y sumarlo al contrato exportado;
  igual para las 3 rutas sueltas (formas simples, bajo riesgo, pero deben decidirse antes de
  tiparlas para no tener que romperlas después).
- **Sigue:** Fase 4 del `ROADMAP.md` (`Interacciones`: likes, guardados, comentarios) — todo
  endpoint nuevo debe llevar sus DTOs de respuesta decorados desde el inicio, no como backfill
  posterior.

### 2026-09-02 — Fase 3: grafo social, privacidad y home feed (cierre de fase, back-end)
- **Listo:**
  - **Módulo `social`** (`src/social/`, con su `AGENTS.md`): `POST/DELETE/PATCH
    /api/users/:username/follow`, `GET /api/me/following`, `GET /api/me/followers`. Seguir y
    dejar de seguir son **idempotentes**; seguirse a uno mismo es `400`; marcar favorito sin
    seguir, `404`. Emite `user.followed` **solo** al crear la arista (un reintento del cliente no
    debe volver a notificar).
  - **Entidad `Follow`** (`isFavorite`, único por par, cascade a `User`); migración
    `20260902100000_add_follows`.
  - **Regla de visibilidad única** en `SocialService.canView` / `canViewWithGraph`: el dueño, un
    perfil público, o **follow mutuo**. La usan `users` (para abrir `bio`/`feedSettings`) y
    `posts` (detalle, feed de perfil y home). Nadie más la reimplementa.
  - **`UserPublic` con datos reales**: `followersCount`, `followingCount`, `viewerFollows` y
    `followsViewer` los aporta el grafo en **una sola pasada agregada** por página de perfiles
    (`getGraphInfoFor`), no cuatro consultas por usuario. Cierra la ambigüedad #3 de la Fase 0.
  - **Home feed v1** — `GET /api/feed` (`PostsService.getHomeFeed`), con el algoritmo exacto del
    contrato: stream S (seguidos visibles) con `rankAt = createdAt + 12 h` si el autor es
    favorito, stream D (públicos no seguidos) con `rankAt = createdAt`, orden `rankAt` desc y
    desempate `id` desc, **mezcla 4:1** (cada posición múltiplo de 5 sale de D; si un stream se
    agota, el otro llena) y **cursor doble** `{ s, d }`. Determinista, sin aleatoriedad. Si un
    stream no aporta en una página, su marca se conserva para no reiniciarlo.
  - **Pruebas:** `social.service.spec.ts` (15 casos: idempotencia, 400/404, la regla de
    visibilidad en sus dos variantes, agregación del grafo, listados y mutuos) y 8 casos nuevos
    en `posts.service.spec.ts` que traducen la especificación del feed una por una (mezcla 4:1,
    boost de favorito, privado sin/con mutuo, exclusiones del descubrimiento, reanudación por
    cursor, página corta, cursor inválido).
  - **Verificación:** `npm run lint`, `npm run build` y `npm test` (9 suites, **131 tests**).
- **Decisiones de arquitectura (a revisar por el dueño; anotadas en `ARCHITECTURE.md`):**
  1. **El home feed vive en `posts`, no en `social`**, aunque el `AGENTS.md` raíz decía lo
     contrario: el home necesita leer publicaciones y `posts` necesita la regla de visibilidad,
     así que ponerlo en `social` habría creado una dependencia circular entre dos dominios. Con
     el feed en `posts`, las dependencias van en una sola dirección (`posts → social → users`).
  2. **`users` y `social` se inyectan con `forwardRef`**: es un ciclo real del dominio (el perfil
     muestra conteos del grafo; el grafo resuelve usernames y arma vistas de usuario). El cruce
     sigue siendo por servicio público — ninguno toca las tablas del otro.
- **Falta:**
  - **Límite conocido del stream de descubrimiento:** `findPublicUserIds` trae **todos** los ids
    de perfiles públicos para poder filtrar sin unir `posts` con `users` (regla 7). Sirve de
    sobra hoy; a partir de unos miles de usuarios públicos habrá que denormalizar `isPublic` en
    `Post` o materializar el stream. No se optimizó por adelantado.
  - Likes, guardados y comentarios (Fase 4): `viewerHasLiked`, `viewerHasSaved`, `likeCount` y
    `commentCount` siguen en `0`/`false` porque hoy ese **es** el valor real.
  - Sin base de datos en este entorno: el feed está verificado con pruebas unitarias sobre mocks
    (incluida la traducción literal del algoritmo), no contra Postgres. Un smoke test con datos
    reales —dos usuarios, uno favorito, uno público ajeno— es lo primero cuando haya entorno.
- **Necesito:** que el dueño revise las dos decisiones de arquitectura de arriba, en especial
  dónde debe vivir el home feed a largo plazo.
- **Sigue:** los clientes (web y app) con su Fase 3: seguir/favoritos, privacidad en la UI y el
  home real consumiendo `GET /api/feed` con dedupe por `id`.

### 2026-09-02 — Decisiones del dueño sobre la Fase 2 (tarea)
- **Listo:**
  - **Dimensiones en la biblioteca.** `FileAsset` gana `width`/`height` (`Int?`), migración
    `20260902000000_add_file_asset_dimensions`. `POST .../files/confirm` los acepta
    **opcionales** y `FileAsset` los devuelve; `Post.media` los **hereda** del archivo y lo que
    el cliente mande al publicar los pisa (decisión: "archivo, con override del cliente").
    Con esto web y app pintan igual el mismo archivo, que era el problema del video en móvil.
  - **Huérfanos de S3 resueltos por evento** (hueco abierto desde la Fase 1). `folders` emite
    `folder.deleted` (`{ userId, folderIds }`) con el subárbol recogido **antes** de borrar, y
    `files` lo escucha (`files-cleanup.listener.ts`) para barrer S3 **por prefijo** con el nuevo
    `StorageService.deleteByPrefix` (lista y borra por páginas de 1000). Va por evento porque la
    llamada directa sería circular (`files` ya importa a `folders`), y por prefijo porque cuando
    el listener corre las filas ya no existen. Un fallo de S3 se registra y no se propaga: la
    carpeta ya se borró. `folder.deleted` quedó anotado en `ARCHITECTURE.md` con su porqué.
  - **Borrado bloqueado confirmado** por el dueño: un archivo publicado no se borra (`409`), y
    tampoco la carpeta que lo contiene. Sin cambios de código; la decisión quedó fechada en
    `DATA-MODEL.md`.
  - **Pruebas nuevas:** `files-cleanup.listener.spec.ts` (barrido por prefijo y tolerancia a
    fallos de S3), emisión de `folder.deleted` con el subárbol y **no** emisión cuando el
    borrado se bloquea, dimensiones en `confirm`, y herencia + override en `posts`.
  - **Verificación:** `npm run lint`, `npm run build` y `npm test` (8 suites, **106 tests**).
- **Falta:**
  - Que los clientes manden las dimensiones en el `confirm` (tarea siguiente en web y app) y que
    dejen de medirlas al publicar. Los archivos ya subidos quedan con `null` — se ven cuadrados
    en masonry hasta que se vuelvan a subir; no hay backfill posible sin leer los binarios.
  - Sin base de datos ni S3 en este entorno: la limpieza por prefijo está verificada con mocks,
    no contra MinIO real. Es lo primero que hay que probar cuando haya entorno
    (`docker compose up -d` + borrar una carpeta con archivos).
- **Necesito:** nada bloqueante. El dueño pidió edición de publicaciones **solo de descripción y
  etiquetas** en los clientes: el back ya lo soporta con `PATCH /api/posts/:id` (acepta también
  `media`, que los clientes simplemente no van a mandar).
- **Sigue:** los clientes (web y app): medir al subir, heredar dimensiones al publicar y la
  edición ligera. Después, Fase 3 del `ROADMAP.md`.

### 2026-09-01 — Fase 2: publicaciones y feed propio (cierre de fase)
- **Listo:**
  - **Módulo `posts`** (`src/posts/`, con su `AGENTS.md`): `POST /api/posts`,
    `GET /api/posts/:id`, `PATCH /api/posts/:id`, `DELETE /api/posts/:id`,
    `GET /api/users/:username/posts` (paginado por cursor) y `PATCH /api/posts/reorder`.
    Formas exactas en `docs/API-CONTRACTS.md` ("Publicaciones — Fase 2" + "Post"). Emite
    `post.created` — primer productor real de eventos de dominio del proyecto.
  - **Entidades** `Post` y `PostMedia` + `feedLayout/feedColumns/feedGap` en `User`; enum
    `FeedLayout`; migración `20260901120000_add_posts_and_feed_settings` (incluye el índice
    **GIN** sobre `tags` que la búsqueda de la Fase 9 y la afinidad de la Fase 5 van a usar).
  - **Etiquetas** en `src/posts/utils/tags.util.ts`, un solo lugar: explícitas del cliente +
    `#hashtags` de la descripción, minúsculas, sin `#`, solo `[a-z0-9_áéíóúñü-]`, 30 caracteres
    por etiqueta, sin duplicadas y en orden de aparición; más de 10 → `400`. Al editar la
    descripción se recalculan aunque el cliente no mande `tags`.
  - **Orden curado:** `position` asc con desempate por `id`. La publicación nueva entra
    **primera** (`position: 0`, las demás suben un puesto en la misma transacción). `reorder`
    exige la lista **completa** de ids del autor (misma cantidad, sin repetidos, todos suyos) y
    persiste el índice del arreglo.
  - **Ajustes de feed:** `PATCH /api/users/me` acepta `{ feedSettings: { layout?, columns?, gap? } }`
    (parcial dentro de parcial) y `feedSettings` viaja en todo `UserPublic` **extendido**; en la
    vista limitada de un perfil privado se omite, igual que `bio`. Cierra la ambigüedad #4 de la
    Fase 0, que quedaba esperando estas columnas.
  - **Frontera de dominios respetada** (regla 7 / `ARCHITECTURE.md`): `posts` no consulta
    `users`, `folders` ni `file_assets` con Prisma. Para eso `UsersService` expone
    `canViewContentOf` y `getPublicViewsByIds`, y `FilesService` expone `findOwnedByUser` y
    `findManyByIds` (`FilesModule` ahora exporta su servicio).
  - **Piezas transversales nuevas en `src/common`:** `dto/cursor-pagination.dto.ts`
    (`CursorPaginationDto` + `CursorPage<T>`, default 20 / máx 50) y `pagination/cursor.util.ts`
    (cursor base64 opaco; uno corrupto es `400`, no `500`). Las reusarán el home feed (Fase 3),
    los likes (Fase 4) y la búsqueda (Fase 9).
  - **Borrado bloqueado:** `post_media` → `file_assets` con `onDelete: Restrict`. `DELETE
    /api/files/:id` responde `409` si el archivo está publicado (y **la fila se borra antes que
    el binario**, para no dejar una publicación apuntando a un objeto inexistente);
    `DELETE /api/folders/:id` responde `409` si algún archivo del subárbol está publicado.
  - **Pruebas:** `src/posts/posts.service.spec.ts` (28 casos: etiquetas, orden de medios,
    posiciones, cursor, visibilidad, reorder, edición y borrado) y `src/posts/utils/tags.util.spec.ts`;
    casos nuevos en `users.service.spec.ts` (feedSettings y `canViewContentOf`),
    `files.service.spec.ts` y `folders.service.spec.ts` (el `409` y el orden fila → S3).
  - **Verificación:** `npm run lint`, `npm run build` y `npm test` (7 suites, 98 tests) en verde.
- **Ambigüedades reales resueltas (opción más simple compatible con las specs — revisar):**
  1. **De dónde salen `width`/`height` de un medio.** El contrato los exige para el masonry,
     pero el binario nunca pasa por el backend (subida directa a S3), así que el servidor no
     puede medirlos. Elegido: los **declara el cliente** al publicar y se guardan en
     `PostMedia` (no en `FileAsset`, que además cambiaría una respuesta que los dos clientes ya
     consumen); se devuelven como `number | null` — nulos en audio/texto. Anotado en
     `API-CONTRACTS.md` y `DATA-MODEL.md`.
  2. **Qué pasa al borrar un archivo publicado.** `DATA-MODEL.md` decía "bloquearse o marcarse".
     Elegido **bloquear** con FK `Restrict` (→ `409`), incluido el borrado de carpetas: una
     publicación sin medio es una publicación rota, y el usuario tiene la salida a mano.
  3. **Dónde viven los ajustes de feed.** `DATA-MODEL.md` dejaba abierto "User o tabla 1–1".
     Elegido **columnas en `User`**: siempre se leen junto al perfil.
  4. **Dónde entra una publicación nueva.** Nadie lo especifica. Elegido `position: 0`
     (primera, como Instagram), empujando las demás en la misma transacción.
  5. **Endpoints del CRUD.** `API-CONTRACTS.md` definía la forma de `Post`, `reorder` y
     `feedSettings`, pero no cómo se crea/edita/lista/borra. Se agregaron con la forma mínima
     coherente con el resto (sección "Publicaciones — Fase 2"), sin inventar campos nuevos.
  6. **Topes sin especificar:** 1–10 medios por publicación y 2200 caracteres de descripción
     (validación de DTO). Son topes de cordura, no reglas de producto: cambiarlos es una línea.
  7. **Visibilidad del listado ajeno:** perfil privado → `403` (no una lista vacía), para que el
     cliente distinga "no puedo ver esto" de "no hay publicaciones".
  8. **Borrar deja huecos en `position`** a propósito (renumerar sería escritura masiva inútil).
- **Falta:**
  - Likes, guardados y comentarios: `likeCount` (solo para el autor), `commentCount`,
    `viewerHasLiked` y `viewerHasSaved` responden `0`/`false` porque hoy ese **es** el valor
    real; se llenan en la Fase 4.
  - `GET /api/feed` (home) y la regla de visibilidad por **follow mutuo**: Fase 3. Hoy la regla
    vive centralizada en `UsersService.canViewContentOf`, lista para mudarse al helper de
    `social` sin tocar `posts`.
  - **Objetos huérfanos en S3** al borrar carpetas: sigue igual que en la Fase 1 (el `409` nuevo
    solo cubre los archivos publicados, no el hueco de fondo).
  - Sin verificación end-to-end contra Postgres/MinIO reales: no hay base de datos en este
    entorno. Verificado por lint, build, tipos y pruebas unitarias, y la migración se generó con
    `prisma migrate diff` (no a mano) para que coincida exactamente con el esquema.
- **Necesito:** que el dueño revise las 8 ambigüedades de arriba, sobre todo la #1 (dimensiones
  declaradas por el cliente), la #2 (bloquear el borrado de archivos publicados, que también
  frena borrar carpetas) y la #4 (publicación nueva primera). Sigue pendiente de decisión el
  hueco de los huérfanos en S3 (evento `folder.deleted` vs. barrido por prefijo).
- **Sigue:** Fase 3 del `ROADMAP.md` (módulo `social`: `Follow` con favoritos, helper único de
  visibilidad y `GET /api/feed` v1). Los clientes ya pueden consumir toda la Fase 2: crear
  publicaciones desde la biblioteca, ver el feed de un perfil, reordenarlo y configurar
  layout/columnas/espaciado.

### 2026-09-01 — Fase 1: biblioteca completa (cierre de fase)
- **Listo:**
  - **Sub-carpetas.** `Folder.parentId` (FK autorreferente `ON DELETE CASCADE`), migración
    `20260901000000_add_subfolders_and_audio`. Contrato en `docs/API-CONTRACTS.md`
    ("Carpetas y sub-carpetas"): `GET /api/folders[?parentId=]` lista **un solo nivel** (sin
    `parentId`, la raíz); `GET /api/folders/:id` agrega `path`, el breadcrumb desde la raíz;
    `POST` acepta `parentId`; `PATCH` renombra y/o mueve (**`parentId` ausente = no mover;
    `parentId: null` = mover a la raíz**). Cada carpeta trae `_count: { files, children }`.
  - **Invariantes del árbol** en `src/folders/folders.service.ts`: nombre único **entre
    hermanos** (→ `409`, validado en el servicio antes de escribir) y **sin ciclos**
    (`assertMoveIsLegal` sube por los ancestros del nuevo padre → `400`). Los recorridos están
    topeados con `MAX_TREE_DEPTH` para que un ciclo dejado por una escritura externa no cuelgue
    el proceso.
  - **Unicidad de las carpetas raíz.** En Postgres dos `NULL` son distintos, así que
    `@@unique([userId, parentId, name])` no cubre la raíz: la migración crea a mano el índice
    parcial `folders_userId_name_root_key` (`UNIQUE (userId, name) WHERE parentId IS NULL`).
    Anotado en el schema y en `docs/DATA-MODEL.md` — es el detalle que más fácil se pierde.
  - **Audio.** `AUDIO` en `FileType` + 8 mimeTypes en `ALLOWED_MIME_TYPES`, con
    `UPLOAD_MAX_AUDIO_MB` (50) en los tres sitios de rigor. Validado **solo por peso, nunca por
    duración** (decisión #11 de `PRODUCT.md`).
  - **Correcciones de procesos rotos que venían de la Fase 0.5** (`main` estaba con `npm run
    lint` y `npm test` en rojo, contra la regla 11 de `AGENTS.md`):
    1. Los límites de subida estaban **hardcodeados** (`MAX_FILE_SIZE_BYTES`: imagen 15, video
       **100**, texto 5 MB) y `UPLOAD_MAX_*_MB` no se leía en ningún lado, pese a que la doc y
       el `.env.example` prometían lo contrario. Efecto real: un video de 150 MB se rechazaba
       aunque `UPLOAD_MAX_VIDEO_MB=250`. Ahora `FilesService.maxBytesFor()` lee la
       configuración vía `MAX_SIZE_CONFIG_KEY`, y la constante hardcodeada desapareció.
    2. El **avatar** usaba el límite de las imágenes de biblioteca (15 MB) con un mensaje que
       decía "5 MB", y `uploads.maxAvatarMb` no se usaba. Era el test que fallaba en `main`.
       Ahora usa su propia variable y el mensaje sale del valor vigente.
    3. `confirm` (biblioteca y avatar) confiaba en el `size` **declarado por el cliente**. La
       URL prefirmada no impone tamaño, así que se podía declarar 1 byte y subir 500 MB. Ahora
       se revalida el `ContentLength` real de `HeadObject`, se persiste **ese** en
       `FileAsset.size` y, si excede, el objeto se borra del bucket y responde `413`.
    4. Restos de Multer: `MulterModule` seguía registrado en `files.module.ts` y
       `users.module.ts` con su `UPLOAD_CEILING_HEADROOM_BYTES`, aunque desde la Fase 0.5 ningún
       binario pasa por la API. Eliminados.
  - **Pruebas.** Nuevo `src/files/files.service.spec.ts` (no existía, y era justo el servicio
    donde estaban los bugs): límites por configuración, audio, y el tamaño real de S3.
    `folders.service.spec.ts` reescrito para el árbol (listado por nivel, breadcrumb, ciclos,
    unicidad entre hermanos). `users.service.spec.ts`: mock de `ConfigService` **por clave** —
    el mock plano que devolvía `300` para todo era lo que escondía el bug del avatar.
  - **Verificación:** `npm run lint`, `npm run build` y `npm test` (5 suites, 58 tests) en
    verde. Además smoke test end-to-end contra Postgres real: árbol de 3 niveles, listado por
    nivel, breadcrumb correcto, `409` por nombre repetido entre hermanos, mismo nombre permitido
    en ramas distintas, `400` en ciclo y en auto-referencia, mover a la raíz con
    `parentId: null`, y borrado en cascada del subárbol.
- **Falta:**
  - **Objetos huérfanos en S3 al borrar una carpeta** (hueco que ya existía antes de esta fase,
    pero que las sub-carpetas agrandan: un borrado se lleva un subárbol entero). La cascada de
    la base borra las filas `FileAsset`; los binarios quedan en el bucket para siempre.
    Arreglarlo cruza dominios —`folders` no puede consultar datos de `files` (regla 7), y
    `files` ya importa a `folders`, así que la dependencia inversa sería circular— y por eso
    **necesita decisión de arquitectura** antes de tocarlo: evento de dominio `folder.deleted`
    con listener en `files`, o un barrido por prefijo en `storage`. No se improvisó.
  - Mover/copiar **archivos** entre carpetas: no está en el `ROADMAP.md` y nadie lo pidió; hoy
    un archivo solo se sube a la carpeta donde se creó.
- **Necesito:** que el dueño elija cómo resolver los huérfanos de S3 (evento vs. barrido). Nada
  más bloquea la Fase 2.
- **Sigue:** Fase 2 del `ROADMAP.md` (módulo `posts`: `Post` + `PostMedia`, etiquetas,
  `PATCH /api/posts/reorder`, y los campos `feedLayout/feedColumns/feedGap` en `User`). Los
  clientes ya tienen las sub-carpetas consumidas, así que no quedan dependencias abiertas de la
  Fase 1.

### 2026-09-01 — Fase 0.5: subida directa a S3 (cierre de fase, solo back-end)
- **Listo:**
  - `StorageService` cambia su interfaz: se quita `upload(buffer)` (ya no tiene llamadores) y se
    agregan `getSignedUploadUrl(key, contentType, expiresInSeconds?)` (URL firmada de escritura,
    `PutObjectCommand`) y `headObject(key)` (`HeadObjectCommand`, `null` si el objeto no existe
    todavía) — `src/storage/storage.service.ts`, `src/storage/s3-storage.service.ts`.
  - `src/files`: `POST /api/folders/:id/files` (multipart) se reemplaza por
    `POST .../files/presign` (valida carpeta + mimeType/tamaño, devuelve
    `{ key, uploadUrl, expiresIn }`) y `POST .../files/confirm` (valida prefijo de `key` +
    `HeadObject`, crea el `FileAsset`). Se quitó `FileInterceptor`/Multer del controlador; el
    backend ya no recibe binarios de biblioteca. DTOs nuevos en `src/files/dto/`
    (`presign-file.dto.ts`, `confirm-file.dto.ts`, `presign-response.dto.ts`).
  - `src/users`: mismo patrón para el avatar. `POST /api/users/me/avatar/presign` (JSON
    `{ mimeType, size }`) + `PATCH /api/users/me/avatar` ahora JSON `{ key }` (antes multipart).
    DTOs nuevos en `src/users/dto/` (`presign-avatar.dto.ts`, `confirm-avatar.dto.ts`,
    `presign-avatar-response.dto.ts`).
  - `docs/API-CONTRACTS.md`, `docs/PROCESSES.md`, `src/storage/AGENTS.md`,
    `src/files/AGENTS.md`, `src/users/AGENTS.md` actualizados con el contrato de dos pasos
    (presign → `PUT` directo del cliente a S3 → confirm) y la nota de infraestructura: el
    bucket necesita su propia política **CORS** que permita `PUT` con `Content-Type` desde los
    orígenes de la web y la app — no es algo configurable desde este repo.
  - `src/users/users.service.spec.ts` reescrito para el nuevo flujo (`presignAvatar`,
    `updateAvatar` con `ForbiddenException`/`NotFoundException`); `npm run lint`, `npm run
    build` y `npm test` (4 suites, 26 tests) en verde.
- **Falta:** nada de la parte de back-end de esta fase. El resto de la Fase 0.5 (quitar sidebar,
  navegación tipo Instagram, perfil rediseñado, Home preparado, Carpetas migradas al perfil) es
  rediseño visual puro y no toca este repo — ver `docs/ROADMAP.md`.
- **Necesito:**
  - **CORS del bucket S3**, fuera de este repo: sin esa política, el `PUT` directo del navegador
    falla aunque el backend esté perfecto. No hay bandera de entorno para esto — se configura en
    AWS directamente.
  - No hay `.env` real en este sandbox (solo `.env.example`, con credenciales de MinIO); el
    dueño confirmó que las variables de AWS reales ya están seteadas en el entorno de destino.
    No se pudo hacer una verificación end-to-end contra S3/MinIO real en esta tarea —
    verificado por lectura de código, tipos, lint, build y tests unitarios únicamente.
- **Sigue:** cuando la web y la app integren el nuevo flujo (presign → PUT directo → confirm),
  probar con un bucket real o MinIO local (`docker compose up -d`) antes de dar por cerrado el
  camino feliz de subida.

### 2026-08-31 — Fase 0: identidad, roles y arquitectura (cierre de fase)
- **Listo:**
  - `User` ampliado en `prisma/schema.prisma` con `cedula`, `username`, `role` (enum `Role`),
    `bio`, `avatarKey`, `isPublic`; migración `20260831000000_extend_user_identity_roles`
    aplicada. `docs/DATA-MODEL.md` actualizado.
  - `POST /api/auth/register` ahora exige `cedula`, `username` además de `name` (antes
    opcional); valida unicidad de los tres campos con `409` específico por campo
    (`src/auth/dto/register.dto.ts`, `src/auth/auth.service.ts`).
  - `@Roles(...)` + `RolesGuard` en `src/common` (`decorators/roles.decorator.ts`,
    `guards/roles.guard.ts`), registrado como `APP_GUARD` global en
    `src/auth/auth.module.ts` justo después de `JwtAuthGuard`. El rol viaja en el JWT
    (`JwtPayload`/`AuthenticatedUser` ganan `role`) para no consultar la base de datos en cada
    request.
  - `PATCH /api/admin/users/:id/role` (`@Roles(ADMIN)`) — módulo nuevo `src/admin` (germen,
    ver su `AGENTS.md`).
  - `@nestjs/event-emitter` instalado y registrado global (`EventEmitterModule.forRoot()` en
    `AppModule`); `src/events/domain-events.ts` con nombres y payloads de los 9 eventos de
    `ARCHITECTURE.md`. Sin productores/consumidores todavía (scaffold puro).
  - `GET/PATCH /api/users/me`, `PATCH /api/users/me/avatar` (multipart, S3 vía
    `StorageService`), `GET /api/users/:username` — módulo `users` (`users.controller.ts`,
    `users.service.ts`).
  - Verificación: `npm run lint` (sin errores), `npm run build` (sin errores),
    `npm test` (4 suites, 24 tests, todos en verde). Además smoke test manual end-to-end con el
    servidor corriendo contra Postgres real: registro de 2 usuarios, colisión de email/username
    (`409`), perfil privado por defecto (oculta `bio` a terceros), `PATCH /users/me`
    (`isPublic:true`) revela `bio` a terceros, `RolesGuard` responde `403` a un no-ADMIN, y un
    ADMIN promueve a otro usuario a `TEACHER` correctamente.
- **Ambigüedades reales resueltas (elegida la opción más simple compatible con las specs):**
  1. **Formato de `username`:** ninguna doc fijaba el patrón exacto. Elegido
     `^[a-z0-9_.]{3,30}$` (minúsculas, dígitos, `_`, `.`). Si el dueño del producto quiere otro
     formato (mayúsculas visibles, guiones, longitud distinta), es un cambio de una sola
     validación en `register.dto.ts`.
  2. **Formato de `cedula`:** la spec solo pide "formato básico de dígitos". Elegido
     `^[0-9]{6,10}$` (rango típico de cédulas colombianas, sin dígito de verificación).
  3. **`UserPublic.followersCount/followingCount/viewerFollows/followsViewer`:** el contrato ya
     los define, pero `Follow` no existe hasta la Fase 3. Se devuelven `0`/`false` — es el valor
     real hoy (no hay follows), no un placeholder inventado. Se actualizará solo cuando exista
     `social`.
  4. **`UserPublic.feedSettings`:** depende de columnas que llegan en la Fase 2
     (`feedLayout/feedColumns/feedGap`). Se **omite** del todo en vez de inventar valores por
     defecto no persistidos, para no mentir sobre datos que el usuario no ha configurado.
  5. **`GET /api/users/:username`, ¿público o autenticado?** Ninguna doc lo especifica. Elegido
     autenticado (no `@Public()`), consistente con la regla "todo endpoint es privado por
     defecto" de `AGENTS.md`. Fácil de revertir si el producto quiere perfiles públicos
     navegables sin sesión.
  6. **`PATCH /api/users/me/avatar` vs. avatar dentro de `PATCH /api/users/me`:** el `ROADMAP.md`
     decía "avatar vía StorageService" dentro de la tarea de perfil, pero `API-CONTRACTS.md` ya
     especifica el endpoint separado (`PATCH /api/users/me/avatar`, multipart) — se implementó
     el contrato exacto, no la redacción suelta del roadmap.
- **Falta:** nada de la Fase 0. Fase 1 (sub-carpetas, `AUDIO`) no ha empezado.
- **Necesito:** que el dueño del producto revise las 6 ambigüedades resueltas arriba,
  especialmente el formato de `username`/`cedula` y si el perfil público debe ser navegable sin
  sesión.
- **Sigue:** Fase 1 del `ROADMAP.md` (`src/folders`: `parentId` para sub-carpetas; `AUDIO` en
  `FileType`). El front-end y la app pueden empezar su propia Fase 0 ya mismo: login/registro
  con los campos nuevos, pantalla de perfil (`GET/PATCH /api/users/me`, avatar, toggle
  público/privado) y perfil público limitado.

### 2026-08-31 — Ranking personalizado y etiquetas especificados (tarea)
- **Listo:** decisión del dueño incorporada: afinidad usuario→usuario y usuario→etiqueta con
  pesos fijos (like +1, comentario +2, guardado +3, compartido +2) y vida media de 90 días,
  feed v2, `GET /api/explore` y orden de búsqueda por afinidad — todo exacto en
  `API-CONTRACTS.md`. Nuevo módulo `ranking` en `ARCHITECTURE.md` y `DATA-MODEL.md`
  (`UserAffinity`, `UserTagAffinity`); `tags` en Post. Nueva Fase 5 en `ROADMAP.md`; fases
  posteriores renumeradas (chat 6, notificaciones 7, market 8, búsqueda/explore 9, grupos 10,
  admin 11, futuro 12).
- **Falta:** nada de esta tarea; el desarrollo sigue sin empezar (Fase 0).
- **Necesito:** nada nuevo.
- **Sigue:** Fase 0 del `ROADMAP.md`.

### 2026-08-31 — Cierre de huecos de especificación (tarea)
- **Listo:** `docs/API-CONTRACTS.md` nuevo: convenciones (envelope, cursor, ISO), formas
  exactas de UserPublic/Me/Post/Comment/Notification/MarketItem/Conversation/Message,
  contratos finos (reorder, feedSettings, likes, follows, search) y el **algoritmo determinista
  del home feed** (streams S/D, boost 12 h a favoritos, mezcla 4:1, cursor doble). ROADMAP,
  DATA-MODEL y AGENTS.md enlazados a él.
- **Falta:** nada de esta tarea; el desarrollo sigue sin empezar (Fase 0).
- **Necesito:** nada; las preguntas abiertas de `PRODUCT.md` siguen sin bloquear Fases 0–8.
- **Sigue:** Fase 0 del `ROADMAP.md`. Todo endpoint nuevo debe implementar la forma exacta de
  `API-CONTRACTS.md`.

### 2026-08-31 — Documentación y decisiones de producto (cierre de preparación)
- **Listo:** `AGENTS.md` raíz y por módulo; `docs/PRODUCT.md` (canónico, con decisiones del
  dueño), `docs/DATA-MODEL.md` (modelo actual + objetivo por fases), `docs/PROCESSES.md`
  (flujos existentes), `docs/ARCHITECTURE.md` (monolito modular + eventos + notificaciones
  extraíbles), `docs/ROADMAP.md` (Fases 0–11 detalladas).
- **Falta:** todo el desarrollo desde la Fase 0; no hay código nuevo, solo documentación.
- **Necesito:** respuestas a las "Preguntas abiertas" de `PRODUCT.md` (límites de video/audio,
  comentarios anidados, chats grupales, alcance admin/soporte) — no bloquean las Fases 0–2.
- **Sigue:** Fase 0 del `ROADMAP.md`: ampliar `User` (cédula, username, rol, isPublic) en
  `prisma/schema.prisma` + DTO de registro, guard de roles y `src/events/`.
