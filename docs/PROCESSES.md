# Micelio — Registro de procesos (back-end)

Todo proceso/flujo de la API se registra aquí: **qué hace, dónde vive, por qué existe**. Si un
agente crea, modifica, ajusta o elimina un proceso, actualiza este documento en la misma tarea.
La meta: que el siguiente agente sepa dónde buscar, qué buscar y por qué, sin leer todo el
código.

Formato de cada entrada: nombre, módulo(s), disparador, pasos clave, notas. Al eliminar un
proceso, no borres la entrada: muévela a "Procesos eliminados" con el motivo.

---

## Procesos activos

### Exportación del contrato (OpenAPI)
- **Módulos:** todos los que exponen un controlador; el propio `SwaggerModule` (bootstrapeado en
  `src/main.ts`) y `scripts/export-openapi.ts`.
- **Disparador:** `npm run api:export`, manual — se corre al cerrar cualquier tarea que cambie un
  contrato (DTO de respuesta nuevo/modificado, ruta nueva).
- **Pasos:** el script bootea `AppModule` sin `listen()`, construye el mismo `DocumentBuilder` que
  `main.ts` (debe mantenerse idéntico a mano — no hay un solo lugar de config todavía), genera el
  documento con `SwaggerModule.createDocument` y lo escribe en `docs/openapi.json`.
- **Notas:** `docs/openapi.json` se committea (no está en `.gitignore`): es el artefacto que
  `micelio-front-end` y `micelio-app` leen con su propio `npm run sync:api` para generar tipos
  TypeScript (`openapi-typescript`), en vez de retipar a mano contra la prosa de
  `docs/API-CONTRACTS.md`. Un endpoint sin DTO de respuesta decorado con `@ApiProperty` **no**
  aparece bien formado en el export — por eso `docs/API-CONTRACTS.md` sigue siendo la fuente para
  reglas de negocio y algoritmos, pero las *formas* de petición/respuesta deben mantenerse en
  sincronía con los decoradores Swagger, no solo con la prosa. Endpoints sin DTO de respuesta hoy
  (ver `STATUS.md` — `folders`, `/health`, `/auth/logout`, `/admin/users/:id/role`): quedan fuera
  del export hasta que se les dé DTO.
- **Trampa conocida (2026-09-07):** el script bootea el `AppModule` real, así que **necesita un
  `.env` válido** (`DATABASE_URL`, secretos JWT, config de S3); sin él, `ConfigModule` aborta.
  Como `main()` no captura la promesa, el script muere **sin imprimir nada** —`logger: false`— y
  deja `docs/openapi.json` con el contenido viejo. Si el export "corre bien" pero el JSON no
  cambia, es esto: revisa que exista `.env` (copia de `.env.example`) antes de sospechar del
  contrato. El mismo booteo real es, de paso, la verificación de que el grafo de módulos arranca.

### Registro de usuario
- **Módulos:** `src/auth`, `src/users`
- **Disparador:** `POST /api/auth/register` (público)
- **Pasos:** valida DTO (email, password, name, username, cedula) → verifica email, username y
  cedula libres → hashea contraseña (bcrypt) → crea User (`role` default `USER`, `isPublic`
  default `false`, `emailVerifiedAt` nulo) → envía el código de verificación →
  `{ email, verificationRequired: true }`. **No emite tokens** desde el 2026-12-04: la sesión
  llega con `POST /api/auth/verify-email` (ver "Verificación de correo y contraseñas").
- **Notas:** la cédula nunca se devuelve en ninguna respuesta. Las tres verificaciones previas son solo para
  dar el mensaje exacto por campo: entre consultar y insertar cabe otro registro, así que
  `createUserOrConflict` traduce además el `P2002` de Prisma (violación del índice único) al
  mismo `409` por campo. Sin eso, dos registros simultáneos con el mismo username daban `500`.

### Roles y autorización (Fase 0)
- **Módulos:** `src/common` (decorador `@Roles` y `RolesGuard`), `src/auth` (registra el guard)
- **Disparador:** toda petición que no sea a una ruta `@Public()`
- **Pasos:** `JwtAuthGuard` puebla `request.user` (incluye `role`, viaja en el JWT) →
  `RolesGuard` mira primero si la ruta es `@Public()` (pasa sin más); si no lo es, exige que
  declare `@Roles(...)` y que `user.role` esté en la lista, o responde `403`.
- **Autenticación opcional (`@OptionalAuth()`):** para rutas que responden con o sin sesión.
  `JwtAuthGuard.handleRequest` deja pasar como anónimo (`request.user` = `undefined`) **solo** si
  la petición no trae cabecera `Authorization`; si la trae y el token es inválido o expiró, se
  deja fallar con `401` para que el cliente dispare su refresco en vez de recibir en silencio la
  vista de anónimo. `RolesGuard` acepta al anónimo en esas rutas (la visibilidad la aplica el
  servicio) pero sigue exigiendo el rol cuando **sí** hay sesión, y sigue exigiendo que la ruta
  declare `@Roles(...)`. Hoy la usa solo `GET /api/users/:username`. Distinto de `@Public()`,
  que ignora el token aunque venga.
- **Fail-closed:** una ruta que no sea `@Public()` **y** no declare `@Roles(...)` se considera
  un error de programación y responde `500` con el nombre del controlador y del handler. Así la
  regla 8 de `AGENTS.md` ("todo endpoint declara explícitamente qué roles pueden usarlo") se
  hace cumplir sola en vez de depender de la memoria del siguiente agente. Los endpoints
  abiertos a cualquier sesión (`users`, `folders`, `files`, `auth/logout`) declaran
  `@Roles(...ALL_ROLES)`, constante exportada por `src/common/decorators/roles.decorator.ts`.
- **Notas:** ambos guards se registran como `APP_GUARD` en `src/auth/auth.module.ts`, en ese
  orden (JWT primero). **Cambio de diseño en la etapa 1 del admin (2026-12-04):** el rol ya
  **sí** se relee de la base en cada petición (ver "Validación de sesión y estado de cuenta"):
  una consulta por clave primaria es el precio de que suspender a alguien o quitarle el rol de
  ADMIN surta efecto al instante y no a los 15 minutos.

### Validación de sesión y estado de cuenta (etapa 1 del admin, 2026-12-04)
- **Módulos:** `src/auth` (`strategies/validate-session.ts`, `utils/account-access.util.ts`),
  `src/users` (`UserAccountsService.getAuthState`/`touchLastSeen`)
- **Disparador:** toda petición con access token y todo refresh; el login aplica la misma regla.
- **Pasos:** firma válida (passport) → `getAuthState(sub)` → si el usuario no existe o
  `tokenVersion !== payload.tv ?? 0` → `401` → si la cuenta está suspendida (vigente) o dada de
  baja → `403` con `code` → marca `lastSeenAt` (como mucho cada 5 minutos, sin bloquear la
  petición) → `request.user = { id, email, role }` con el **rol de la base**.
- **Quién sube `tokenVersion`:** suspensión, cambio de rol y (flujo de cuenta) cambio o
  restablecimiento de contraseña, con `UserAccountsService.bumpTokenVersion`. Subirlo invalida a
  la vez access y refresh: el cliente recibe `401`, su refresh también falla, y en el login ve el
  `403` con el motivo.
- **Suspensión vencida:** no hay job; `effectiveStatus` la trata como `ACTIVE` en cuanto pasa la
  fecha (login, sesión y panel usan la misma función).

### Panel de administración — etapa 1 (germen ampliado del módulo `admin`)
- **Módulos:** `src/admin` (`AdminService`, tabla propia `admin_audit_logs`), `src/users`
  (`UserAccountsService` para todo dato de usuario, `UsersService.getPublicViewsByIds` para los
  contadores de la ficha)
- **Disparadores:** los endpoints de `/api/admin` listados en `API-CONTRACTS.md`
  ("Administración — etapa 1"), todos `@Roles(ADMIN)`.
- **Pasos de toda acción:** carga la fila (`404`) → reglas (no sobre uno mismo; nunca dejar la
  plataforma sin ADMIN activo; estado coherente) → cambio vía `UserAccountsService` → **una fila
  en `admin_audit_logs`** con motivo y antes/después → devuelve la ficha actualizada.
- **Solicitudes de tipo:** el usuario elige con `PATCH /api/users/me/account-type`; los tipos
  que requieren aprobación esperan en `requestedAccountType` y el panel los aprueba o rechaza.
- **Verificado:** regalo del admin con vencimiento (`ADMIN_GRANT`). La vía de pago
  (`SUBSCRIPTION`) se conecta cuando existan pagos; el modelo ya la soporta.
- **Notas:** la regla 7 se respeta: `admin` no consulta `users` ni `verifications` con Prisma.
  La automatización con la Universidad de Antioquia (Fase 12) aprobaría `TEACHER` sola en vez
  de la cola manual.

### Eventos de dominio (scaffold, Fase 0)
- **Módulos:** `src/events`
- **Qué:** `@nestjs/event-emitter` instalado y registrado globalmente
  (`EventEmitterModule.forRoot()` en `AppModule`). `src/events/domain-events.ts` define los
  nombres (`DOMAIN_EVENTS`) y las formas (interfaces) de los eventos de dominio ya nombrados en
  `ARCHITECTURE.md` (`post.created`, `post.liked`, `post.unliked`, `post.saved`, `post.unsaved`,
  `post.shared`, `comment.created`, `message.sent`, `user.followed`).
- **Notas:** desde la Fase 2 hay productores y un consumidor reales: `posts` emite
  `post.created`, `social` emite `user.followed` (Fase 3; nadie los escucha aún) y `folders`
  emite `folder.deleted`, que **sí** consume `files` para limpiar S3. `folder.deleted` no estaba en la lista original de
  `ARCHITECTURE.md`: se agregó al resolver los huérfanos de S3 sin romper la frontera entre
  módulos. El resto sigue siendo scaffold — sus productores llegan con `social`/`chat`
  (Fases 3, 4 y 6).

### Perfil de usuario (Fase 0; avatar a subida directa en 0.5; portada y `postsCount` en 4.5)
- **Módulos:** `src/users`, `src/storage`, `src/posts` (solo para el conteo)
- **Disparadores:** `GET /api/users/me`, `PATCH /api/users/me`,
  `POST /api/users/me/avatar/presign`, `PATCH /api/users/me/avatar` (JSON `{ key }`),
  `POST /api/users/me/banner/presign`, `PATCH /api/users/me/banner`,
  `DELETE /api/users/me/banner`, `GET /api/users/:username`
- **Pasos:** `GET/PATCH /me` operan sobre el propio usuario del token; el avatar sube **directo
  a S3** desde el cliente (ver "Subida directa a S3" abajo) — `presign` valida tipo/tamaño
  (`image/jpeg|png|webp`, tope propio `UPLOAD_MAX_AVATAR_MB`, 5 MB por defecto) y devuelve una
  URL firmada de escritura con prefijo `users/{userId}/profile/avatar/` (antes `avatars/{userId}/`); `PATCH /me/avatar` confirma con
  `HeadObject`, **revalida el tamaño real que reporta S3** (si se pasó, borra el objeto y
  responde `413`), actualiza `avatarKey` y borra la key anterior si existía;
  `GET /:username` busca por username y aplica visibilidad:
  dueño o perfil público → `UserPublic` completo (con `bio`); en cualquier otro caso,
  `UserPublic` limitado (sin `bio`, sin `feedSettings`).
- **Notas (desviaciones documentadas, ver `STATUS.md`):** `followersCount`, `followingCount`,
  `viewerFollows`, `followsViewer` son **reales desde la Fase 3** (los aporta `social`), y la
  vista extendida de un perfil privado se abre con follow mutuo; `feedSettings` se devuelve
  desde la Fase 2 (ver "Ajustes de presentación del feed"). `GET /api/users/:username` es
  `@OptionalAuth()` desde la decisión #10 de `PRODUCT.md` (perfiles públicos navegables por
  link); el resto de la API sigue exigiendo sesión.
- **Portada (Fase 4.5):** mismo camino exacto del avatar (presign → `PUT` a S3 → confirm con
  `HeadObject` y revalidación del tamaño real), con prefijo `users/{userId}/profile/banner/` (antes `banners/{userId}/`) y tope propio
  `UPLOAD_MAX_BANNER_MB` (10 MB). Los dos caminos ya no están escritos dos veces: viven en
  `presignProfileImage`/`confirmProfileImage` de `UsersService`, parametrizados por un
  `ProfileImageSpec` (prefijo, columna, clave de tope, etiqueta del mensaje de error) — tenerlos
  duplicados era la forma segura de que se desviaran. `DELETE /me/banner` es idempotente: sin
  portada no escribe ni borra nada.
- **`postsCount` (Fase 4.5):** lo pide `UsersService` a `PostsService.countByAuthorIds` (un
  `groupBy` por autor, batched para toda la página cuando se arman varias vistas de usuario).
  Se devuelve **también** en la vista limitada de un perfil privado: dice cuánto hay, no qué hay.
  El ciclo `users` ↔ `posts` que introduce está documentado en `ARCHITECTURE.md` (desviación 5).

### Verificación de correo y contraseñas (2026-12-04)
- **Módulos:** `src/auth` (`EmailCodesService`, tabla `email_codes`), `src/mail` (`MailService`),
  `src/users` (`markEmailVerified`, `updatePasswordHash`)
- **Disparadores:** `POST /api/auth/verify-email`, `.../verify-email/resend`,
  `.../password/forgot`, `.../password/reset`, `.../password/change`; además `register` y `login`
  emiten códigos de verificación.
- **Pasos:** emitir = si el último código del propósito tiene menos de 60 s no hace nada; si no,
  invalida los vigentes, guarda el HMAC de uno nuevo (vence en 15 min) y lo envía con
  `MailService`. Consumir = toma el más reciente sin usar; si venció, agotó 5 intentos o no
  coincide responde `400` con un solo mensaje (y suma un intento si no coincidía); si coincide,
  lo marca usado. `verify-email` confirma el correo e inicia sesión; `password/reset` cambia el
  hash y confirma el correo; `password/change` exige la contraseña actual y devuelve tokens.
- **Notas:** `resend` y `forgot` responden siempre `{ ok: true }` para no revelar qué correos
  existen. Throttling de 10/min por IP en estos endpoints. Cambiar o restablecer la contraseña
  llama `bumpTokenVersion` y cierra las demás sesiones.

### Login / Refresh / Logout
- **Módulos:** `src/auth`
- **Disparadores:** `POST /api/auth/login`, `POST /api/auth/refresh`, `POST /api/auth/logout`
- **Pasos:** login valida credenciales; si el correo no está confirmado responde `403`
  `EMAIL_NOT_VERIFIED` y envía un código; si lo está, emite par de tokens; refresh acepta cookie httpOnly
  (web) o refresh token en body (móvil) vía `jwt-refresh.strategy`; logout limpia la cookie.
- **Notas:** access token corto vivido, solo en memoria del cliente. Guard JWT global: todo
  endpoint es privado salvo `@Public()`. Desde la etapa 1 del admin los dos tokens llevan `tv`
  (`tokenVersion`) y el login rechaza cuentas suspendidas o dadas de baja **después** de validar
  la contraseña (ver "Validación de sesión y estado de cuenta").

### CRUD de carpetas y navegación del árbol (sub-carpetas desde la Fase 1)
- **Módulos:** `src/folders`
- **Disparadores:** `GET /api/folders[?parentId=]`, `POST /api/folders`,
  `GET/PATCH/DELETE /api/folders/:id`
- **Pasos:** toda operación filtra por `userId` del token (un usuario nunca ve ni mueve carpetas
  ajenas). El listado devuelve **un solo nivel**: sin `parentId`, las carpetas raíz; con él, las
  hijas directas (validando antes que esa madre sea del viewer). `GET /:id` agrega `path`, el
  breadcrumb desde la raíz, construido subiendo por `parentId` (`buildPath`). `POST` y `PATCH`
  validan el nombre entre hermanos antes de escribir (→ `409`), y `PATCH` corre además
  `assertMoveIsLegal`, que sube por los ancestros del nuevo padre para rechazar ciclos
  (→ `400`). Borrar cascadea por FK a las sub-carpetas y a las filas `FileAsset` del subárbol.
- **Notas:** en `PATCH`, `parentId` ausente = no mover; `parentId: null` = mover a la raíz.
  Desde el 2026-09-02 el borrado emite `folder.deleted` y `files` limpia los objetos de S3 del
  subárbol (ver "Limpieza de S3 al borrar una carpeta"): el hueco de los huérfanos que venía de
  la Fase 1 quedó cerrado.

### Subida y gestión de archivos de biblioteca (subida directa a S3 desde Fase 0.5)
- **Módulos:** `src/files`, `src/storage`
- **Disparadores:** `POST /api/folders/:id/files/presign`, `POST /api/folders/:id/files/confirm`,
  `GET /api/folders/:id/files`, `DELETE /api/files/:id`
- **Dimensiones (desde 2026-09-02):** `confirm` acepta `width`/`height` **opcionales** en
  píxeles y los persiste en `FileAsset`; las publicaciones los heredan (`Post.media`), así que
  web y app pintan igual el mismo archivo. El servidor no puede medirlos —el binario nunca pasa
  por él— y por eso son opcionales: un fallo midiendo en el cliente no puede impedir una subida
  (queda `null` y ese medio se dibuja cuadrado).
- **Pasos:** el backend **ya no recibe binarios** (se quitó `FileInterceptor`/Multer de este
  módulo y el registro de `MulterModule` que había quedado suelto). `presign` valida propiedad de
  la carpeta + mimeType y el tamaño declarado contra el tope configurado del tipo
  (`UPLOAD_MAX_*_MB`, leído con `ConfigService`), y devuelve `{ key, uploadUrl, expiresIn }`
  (`PutObjectCommand` firmado); el cliente hace `PUT` directo a S3; `confirm` valida el prefijo
  de la `key` (pertenece a esa carpeta/usuario), comprueba con `HeadObject` que el objeto ya
  llegó a S3, **revalida el tamaño real que reporta S3** (la URL firmada no impone tamaño: si se
  pasó, borra el objeto y responde `413`) y recién ahí registra el `FileAsset` con ese tamaño
  real. Las lecturas devuelven URLs firmadas de descarga con expiración
  (`AWS_S3_SIGNED_URL_EXPIRES_IN`). Desde la Fase 1 se acepta también `AUDIO`
  (`UPLOAD_MAX_AUDIO_MB`), validado solo por peso.
- **Notas:** MinIO en local (docker-compose) o S3 real en producción, sin cambio de código (la
  URL firmada la genera el mismo `S3StorageService`). Estos archivos son la **biblioteca de
  publicaciones**; los adjuntos de chat serán otro flujo. El bucket necesita CORS habilitado
  para `PUT` desde los orígenes de los clientes (infra, fuera de este repo) — ver
  `docs/API-CONTRACTS.md`.

### Subida sin carpeta para publicar (2026-12-12)
- **Qué hace:** `POST /api/files/presign` → `PUT` a S3 → `POST /api/files/confirm` crea un
  `FileAsset` suelto (`folderId: null`, `ownerId` = usuario, key `users/{id}/uploads/…`). El
  cliente pasa ese `id` a `POST /api/posts` como cualquier archivo de biblioteca.
- **Dónde:** `FilesController.presignLoose`/`confirmLoose`, `FilesService.presign`/`confirm` con
  `folderId = null`. Al borrar un post, `PostsService.remove` llama a
  `FilesService.removeUnusedLoose`, que borra fila y objeto de los sueltos que ya nadie usa.
- **Por qué:** decisión de Juan: publicar no debe obligar a crear ni elegir carpeta; la carpeta
  es una opción, como en Instagram.

### Publicaciones y feed propio (Fase 2)
- **Módulos:** `src/posts` (+ `src/users` y `src/files` por sus servicios públicos, `src/storage`)
- **Disparadores:** `POST /api/posts`, `GET /api/posts/:id`, `PATCH /api/posts/:id`,
  `DELETE /api/posts/:id`, `GET /api/users/:username/posts`, `PATCH /api/posts/reorder`
- **Pasos (crear):** normaliza las etiquetas (`utils/tags.util.ts`: explícitas + `#hashtags` de
  la descripción, minúsculas, sin `#`, solo `[a-z0-9_áéíóúñü-]`, 30 caracteres por etiqueta, sin
  duplicadas; más de 10 → `400`) → valida que los medios sean archivos de la biblioteca del autor
  y no se repitan (`FilesService.findOwnedByUser`) → en una transacción, empuja las posiciones
  existentes (`position + 1`) y crea la publicación en `position: 0` con sus `post_media` →
  emite `post.created` (`{ postId, authorId, tags }`).
- **Pasos (leer):** `GET /api/posts/:id` y el listado por perfil aplican la visibilidad con
  `UsersService.canViewContentOf` (`403` si el perfil es privado para el viewer) y arman la
  respuesta con el autor (`UsersService.getPublicViewsByIds`, una consulta para todos) y los
  archivos (`FilesService.findManyByIds`), firmando cada medio con `StorageService`
  (`url` + `expiresAt`). El listado pagina por cursor sobre `(position, id)`.
- **Pasos (reordenar):** compara el conjunto de `orderedIds` con las publicaciones del autor
  (misma cantidad, sin repetidos, todos suyos; si no, `400`) y persiste `position` = índice del
  arreglo en una transacción → `{ reordered: true }`.
- **Notas:** `posts` **no** consulta `users`, `folders`, `file_assets`, `likes`, `saved_posts`
  ni `comments` con Prisma (regla 7); todo cruce va por el servicio público del otro módulo. Los
  contadores sociales (`likeCount`/`commentCount`/`viewerHasLiked`/`viewerHasSaved`) son reales
  desde la Fase 4 (ver "Likes y guardados (Fase 4)" abajo) — y `likeCount` solo se incluye si el
  viewer es el autor. Borrar una publicación no borra archivos: la biblioteca es independiente
  del feed.

### Ajustes de presentación del feed (Fase 2)
- **Módulos:** `src/users`
- **Disparador:** `PATCH /api/users/me` con `{ feedSettings: { layout?, columns?, gap? } }`
- **Pasos:** valida el DTO anidado (`layout` ∈ {GRID, MASONRY}, `columns` 1–6, `gap` 0–5) y
  escribe solo las claves presentes en `feedLayout`/`feedColumns`/`feedGap` de `User`. Los tres
  valores viajan de vuelta en `feedSettings` de todo `UserPublic` **extendido** (dueño o perfil
  público); en la vista limitada de un perfil privado se omiten, igual que `bio`.
- **Notas:** `gap` es el **índice** de la escala de espaciado del design system (0–5), no
  píxeles: la traducción a píxeles es de cada cliente. Los visitantes ven el feed exactamente
  como lo curó el dueño.

### Limpieza de S3 al borrar una carpeta (evento `folder.deleted`)
- **Módulos:** `src/folders` (emite), `src/files` (consume), `src/storage`
- **Disparador:** `DELETE /api/folders/:id` exitoso
- **Pasos:** `FoldersService.remove` recoge los ids del **subárbol completo antes de borrar**
  (`collectSubtreeIds`, por niveles y topeado con `MAX_TREE_DEPTH`) → borra la carpeta (la
  cascada se lleva sub-carpetas y filas de archivos) → emite `folder.deleted`
  (`{ userId, folderIds }`). `FilesCleanupListener` (`src/files/files-cleanup.listener.ts`)
  escucha y, por cada carpeta, borra en S3 **por prefijo**
  (`users/{userId}/folders/{folderId}/`, `StorageService.deleteByPrefix`, que lista y borra por
  páginas de 1000).
- **Notas:** cierra el hueco de los objetos huérfanos que venía desde la Fase 1. Va por evento y
  no por llamada directa porque `folders` no puede consultar `file_assets` (regla 7) y `files`
  ya importa a `folders` — la dependencia inversa sería circular. Se barre **por prefijo** y no
  por lista de keys porque, cuando el listener corre, las filas ya no existen: el prefijo es el
  único rastro. El esquema de keys vive en `src/storage/storage-keys.ts` (desde 2026-12-12;
  antes `src/files/utils/library-key.util.ts`). Un fallo de S3 se registra y **no** se propaga: la carpeta ya se borró
  y el usuario ya recibió su `204`. Si el borrado se bloquea con `409`, no se emite nada.

### Borrado de archivos y carpetas con contenido publicado (Fase 2)
- **Módulos:** `src/files`, `src/folders`
- **Disparadores:** `DELETE /api/files/:id`, `DELETE /api/folders/:id`
- **Pasos:** `post_media` referencia `file_assets` con `onDelete: Restrict`. En `files` se borra
  **primero la fila** y después el objeto de S3: si la publicación lo está usando, Postgres
  responde `P2003`, se traduce a `409` y el binario queda intacto. En `folders`, la cascada
  carpeta → sub-carpetas → archivos se detiene por la misma FK y aborta el borrado completo:
  también `409`.
- **Notas:** decisión registrada en `docs/DATA-MODEL.md` y confirmada por el dueño el
  2026-09-02 (bloquear, no cascadear ni marcar). Los binarios huérfanos al borrar una carpeta ya
  no son un hueco: los limpia el listener de `folder.deleted` (arriba).

### Grafo social: seguir, favoritos y visibilidad (Fase 3)
- **Módulos:** `src/social` (+ `src/users` por su servicio público)
- **Disparadores:** `POST/DELETE/PATCH /api/users/:username/follow`, `GET /api/me/following`,
  `GET /api/me/followers`
- **Pasos:** resuelve el username con `UsersService` → valida que no sea uno mismo (`400`) →
  crea/borra/actualiza la arista `Follow`. Seguir es **idempotente** (si ya existe, devuelve el
  estado y **no** reemite el evento); dejar de seguir a quien no sigues tampoco es error; marcar
  favorito exige seguir antes (`404`). Al crear una arista nueva emite `user.followed`. Los
  listados paginan por cursor `(createdAt, id)` y arman cada `UserPublic` con
  `UsersService.getPublicViewsByIds`.
- **Regla de visibilidad (única en el proyecto):** `SocialService.canView` /
  `canViewWithGraph` — el dueño, un perfil público, o **follow mutuo**. La usan `users` (para
  decidir si un perfil muestra `bio`/`feedSettings`) y `posts` (para `GET /api/posts/:id`, el
  feed de un perfil y el home). Nadie más la reimplementa.
- **Notas:** `social` y `users` se inyectan con `forwardRef` porque se necesitan mutuamente por
  definición (el perfil muestra conteos del grafo; el grafo resuelve usernames y arma vistas de
  usuario). El cruce sigue siendo por servicio público: ninguno consulta las tablas del otro.
  Los cuatro campos sociales de `UserPublic` se calculan en **una** pasada agregada
  (`getGraphInfoFor`), no con cuatro consultas por usuario.

### Home feed v1 (Fase 3; reemplazado por v2 el 2026-12-13, ver la sección siguiente)
- **Módulos:** `src/posts` (+ `src/social` y `src/users` por sus servicios públicos)
- **Disparador:** `GET /api/feed?cursor=&limit=`
- **Pasos:** pide al grafo los seguidos, los favoritos y los mutuos → filtra los seguidos
  visibles (públicos + mutuos, regla de `social`) → arma dos streams: **S** (seguidos, con
  `rankAt = createdAt + 12 h` si el autor es favorito) y **D** (perfiles públicos que no sigue,
  `rankAt = createdAt`) → ordena cada uno por `rankAt` desc con desempate `id` desc → los mezcla
  **4:1** (cada posición múltiplo de 5 sale de D; si un stream se agota, el otro llena) →
  devuelve el paginado estándar con un **cursor doble** (`{ s, d }`), donde cada marca es la
  última entrada consumida de ese stream.
- **Notas:** algoritmo exacto en `docs/API-CONTRACTS.md`; es determinista y sin aleatoriedad.
  Vive en `posts` y no en `social` para no crear una dependencia circular — ver
  `docs/ARCHITECTURE.md`. El stream D pide a `users` la lista de ids públicos: **límite
  conocido** documentado en `STATUS.md` (a partir de unos miles de usuarios públicos habrá que
  denormalizar o materializar, porque `posts` no puede unir con la tabla `users`).

### Home feed v2 y ranking (Fase 5, 2026-12-13)
- **Módulos:** `src/ranking` (afinidad), `src/posts` (home, explore, búsqueda de posts/notas),
  `src/search` (cuentas)
- **Disparadores:** `GET /api/feed`, `GET /api/explore`, `GET /api/search`; y, para escribir,
  los eventos `post.liked/unliked/saved/unsaved/shared`, `comment.created`,
  `user.followed/unfollowed` (listener `RankingListener`, errores solo al log).
- **Pasos (lectura):** mismo grafo y filtros de visibilidad que v1 → por stream, el recolector
  lee por `createdAt` desc en lotes de 100 (tope 1000 filas; 10 000 mientras no haya ningún ítem) → por lote pide afinidades de
  autores/etiquetas (`RankingService`) y popularidad (`engagementByPostIds`) → `rankAt` =
  `createdAt` + boosts (≤ 96 h) → descarta lo no posterior a la marca del cursor → para cuando
  nada sin leer puede superar `limit + 1` ítems → ordena `rankAt` desc, `id` desc → mezcla 4:1
  (solo home).
- **Pasos (escritura):** el listener aplica el delta (like +1, comentario +2, guardar +3,
  compartir +2, seguir +5; inversos restan, piso 0; lo propio no cuenta) con un upsert SQL
  atómico decay-then-add sobre `user_affinities` y, salvo seguir, `user_tag_affinities`.
- **Notas:** fórmulas en `API-CONTRACTS.md` ("Afinidad y ranking"); constantes en
  `src/ranking/ranking.constants.ts`. La búsqueda de cuentas reordena hasta 200 coincidencias
  por afinidad dentro de cada nivel textual. La migración rellena las tablas desde datos
  existentes: correr `prisma migrate deploy` en producción.

### Likes y guardados (Fase 4; movido de `social` a `posts` el 2026-09-03 — ver más abajo)
- **Módulos:** `src/posts` (`PostInteractionsService`/`PostInteractionsController` para like/
  save; `PostsService`/`PostsController` para `listSaved`/`GET /api/me/saved`) + `src/users` por
  su servicio público
- **Disparadores:** `POST/DELETE /api/posts/:id/like`, `GET /api/posts/:id/likes`,
  `POST/DELETE /api/posts/:id/save`, `GET /api/me/saved`
- **Pasos:** pide el post directo con Prisma (propio dominio desde el refactor; `404` si no
  existe) → valida visibilidad con `UsersService.canViewContentOf` (`403` si no, misma regla que
  `GET /api/posts/:id`) → crea/borra la fila `Like`/`SavedPost`. **Idempotente** igual que
  `follow`: dar like o guardar dos veces no duplica la fila (único `(postId, userId)`) ni vuelve
  a emitir el evento; quitar algo que no existía tampoco es error y tampoco emite. Al crear,
  emite `post.liked`/`post.saved`; al borrar una fila que sí existía, `post.unliked`/
  `post.unsaved` — los cuatro eventos llevan `{ postId, postAuthorId, userId, tags }` (las
  etiquetas del post, para la afinidad por temas de la Fase 5). `GET /api/posts/:id/likes` es
  **solo del autor** (`403` para cualquier otro viewer, sin pasar por la regla de visibilidad
  general) y devuelve además `total`. `GET /api/me/saved` trae el `Post` completo embebido — lo
  arma `PostsService.findManyByIdsForViewer` (mismo método de siempre, ya no cruza módulos).
- **Contador agregado para `posts`:** `PostInteractionsService.getInteractionInfoFor(postIds,
  viewerId)` arma `viewerHasLiked/viewerHasSaved/likeCount/commentCount` de una página completa
  en una sola pasada (cuatro consultas agregadas, no cuatro por post) — mismo criterio que
  `UsersService.getPublicViewsByIds`. `PostsService.toResponseList` la consume como una llamada
  interna del mismo módulo (antes cruzaba a `social`).
- **Notas:** `commentCount` cuenta **todos** los comentarios del post (raíces + respuestas), no
  solo los raíz. El proceso "Ciclo `posts` ↔ `social`" que documentaba por qué esto vivía en
  `social` se movió a "Procesos eliminados": el refactor del 2026-09-03 lo dejó sin objeto.

### Comentarios anidados (Fase 4; movido de `social` a `posts` el 2026-09-03)
- **Módulos:** `src/posts` (`PostInteractionsService`/`PostInteractionsController`) + `src/users`
  por su servicio público
- **Disparadores:** `POST /api/posts/:id/comments`, `GET /api/posts/:id/comments`,
  `GET /api/comments/:id/replies`, `PATCH /api/comments/:id`, `DELETE /api/comments/:id`
- **Pasos (crear):** valida visibilidad del post (`403`/`404`, igual que arriba) → si viene
  `parentId`, lo busca (`404` si no existe o es de otro post) y **cuelga la respuesta nueva del
  mismo raíz**: si el padre ya es una respuesta (`parent.parentId` no nulo), usa ese
  `parent.parentId` en vez del id del padre — así la profundidad nunca pasa de un nivel
  (decisión #12 de `PRODUCT.md`, la regla vive en el servicio, no en el schema) → crea el
  `Comment` → emite `comment.created` (`{ commentId, postId, postAuthorId, authorId }`).
- **Pasos (leer):** el listado de un post trae los **raíz** (`parentId: null`), orden
  `createdAt` asc, con `replyCount` calculado en una sola consulta agregada
  (`groupBy` por `parentId`) para toda la página. `GET /api/comments/:id/replies` primero valida
  que `:id` exista y que el post siga siendo visible, y solo entonces que sea un raíz
  (`parentId: null`) — si no, `404` en cualquiera de los dos casos, sin distinguir cuál para no
  filtrar más de lo necesario a quien no debería ver el post. Las respuestas nunca llevan
  `replyCount` (ver "Comment" en `API-CONTRACTS.md`).
- **Pasos (editar/borrar):** ambos exigen visibilidad del post **y** ser el autor del comentario
  (`403` si no). Borrar un comentario raíz se lleva sus respuestas por la cascada de la base
  (`onDelete: Cascade` en `Comment.parentId`, ver `DATA-MODEL.md`) — el servicio no las borra a
  mano ni las recorre. Sin evento propio de edición/borrado; solo `comment.created` alimenta
  afinidad (Fase 5).
- **Notas:** `body` tope en 1000 caracteres (`MAX_COMMENT_LENGTH`,
  `src/posts/dto/create-comment.dto.ts`) — `API-CONTRACTS.md` solo pedía un límite "razonable"
  y no fijaba el número; se eligió bastante menor al de la descripción de un post (2200) porque
  un comentario es una respuesta corta, no una pieza de contenido.

### Notas: columnas de opinión (Fase 4.6)
- **Módulos:** `src/posts` (+ `src/users`/`src/files` por sus servicios públicos, `src/storage`)
- **Disparadores:** `POST /api/posts/notes`, `PATCH /api/posts/notes/:id`,
  `GET /api/users/:username/notes`. `GET /api/posts/:id` y `DELETE /api/posts/:id` (ya
  existentes) sirven ambos `kind` sin cambios.
- **Pasos (crear):** `assertBlocksAreValid` (`src/posts/utils/note-blocks.util.ts`) valida las
  reglas por tipo de bloque (PARAGRAPH/QUOTE/HEADING exigen `text`, prohíben `fileAssetId`;
  IMAGE exige `fileAssetId`, prohíbe `text`) → `assertNoteAssetsAreUsable` valida que la portada
  y las imágenes de bloques sean archivos **de tipo IMAGE** de la biblioteca del autor
  (`FilesService.findOwnedByUser` resuelve 404/403; el tipo se valida aquí) → las etiquetas se
  normalizan igual que en publicaciones, pero el texto de entrada es título + todos los bloques
  de texto (`noteTextForTags`), no solo un campo → crea el `Post` (`kind: NOTE`) con sus
  `post_blocks` (el índice del arreglo es `position`) → emite `post.created`. **No** toca el
  contador de `position` de `MEDIA`: una nota no empuja ni es empujada por el feed curado.
- **Pasos (editar):** mismo patrón que `PATCH /api/posts/:id` con `media` — `blocks` presente
  reemplaza la lista completa (borra y recrea `post_blocks` en la misma transacción). Si cambia
  `title` o `blocks`, las etiquetas se recalculan aunque no venga `tags`, igual que la
  descripción en publicaciones. `400` si se llama sobre un post que no es `kind: NOTE`, y el
  `PATCH /api/posts/:id` genérico responde `400` si manda `media` sobre una nota (cuerpos
  incompatibles, cada uno tiene su endpoint).
- **Pasos (leer):** la forma de `Post` se arma igual para ambos `kind`
  (`PostsService.buildPostView`): `kind: MEDIA` incluye `position`/`media`; `kind: NOTE` los
  omite y agrega `title`/`excerpt`/`cover`/`blocks`. `excerpt` se **deriva en cada lectura**
  (`deriveExcerpt`, no se persiste): los primeros 200 caracteres del primer bloque `PARAGRAPH`,
  cortados en palabra completa. `GET /api/users/:username/notes` pagina por `createdAt` desc
  (no por `position`, que las notas no usan) con el mismo cursor opaco que el resto de listas.
  `findByUsername` (tab Publicaciones) filtra `kind: MEDIA` para no mezclar notas.
- **Reorder:** `PATCH /api/posts/reorder` ahora limita `owned` a `kind: MEDIA`; si `orderedIds`
  trae el id de una nota, no calza con ese conjunto y cae en el mismo `400` de siempre — sin
  código especial para rechazar notas.
- **Home feed:** `GET /api/feed` no filtra por `kind` en ningún punto de la consulta de
  candidatos (`fetchRanked`): una nota es un post más para el algoritmo, con su `createdAt` y su
  autor. `notesCount` en `UserPublic` sale de `PostsService.countByAuthorIds(ids, 'NOTE')`,
  hermano de `postsCount` (`'MEDIA'`) — mismo método, ahora con el `kind` como parámetro.
- **Notas:** una nota **es** un `Post` (`kind: NOTE`); comparte tabla, likes, guardados,
  comentarios y visibilidad sin código nuevo — ver la decisión y las alternativas descartadas en
  `ARCHITECTURE.md` (desviación 4). `PostBlock.fileAssetId` y `Post.coverFileAssetId` usan
  `onDelete: Restrict`, igual que `PostMedia`.

### Búsqueda y Explore (Fase 9)
- **Dónde:** `src/search/` (controller + `SearchService`, solo orquesta), `UsersService.searchUserMatches`
  / `findVisibleAuthorIds`, `PostsService.search` / `explore` / `listRecent`.
- **`GET /api/search?q&type=users|posts|notes&cursor&limit`:** `q` 1–60 caracteres. `users`:
  SQL crudo sobre `users."searchText"` (normalizado: minúsculas, sin acentos), orden username
  exacto > prefijo de username > prefijo de nombre/palabra > contiene, luego más seguidores y
  username; cursor = offset. `posts` (descripción y etiquetas, `MEDIA`) y `notes` (título, texto
  de bloques y etiquetas, `NOTE`): `#etiqueta` busca solo la etiqueta; orden `createdAt` desc, `id`
  desc, cursor keyset.
- **`GET /api/explore`:** `MEDIA` con medios de perfiles públicos activos, sin el viewer ni sus
  seguidos; mismo orden y cursor que posts.
- **Privacidad (por qué importa):** toda consulta de contenido pasa por `findVisibleAuthorIds`
  (públicos activos, follow mutuo activo, el propio viewer) o `findPublicUserIds` (Explore).
  Cuentas suspendidas vigentes, baneadas o sin correo confirmado quedan fuera. Los perfiles
  privados salen en la búsqueda de **cuentas** con su vista limitada (nombre, username, avatar),
  como en Instagram; su contenido no.
- **Mantenimiento de `searchText`:** `UsersService.create`, `updateMe` (name) y `changeUsername`.
  Cualquier ruta nueva que cambie esos campos debe actualizarlo (si no, la cuenta no se encuentra).
- **Límite:** tope de 180 peticiones/min por cliente en estos dos endpoints (el global es 100).

### Chat v1 (Fase 6)
- **Qué:** `src/chat/` — conversaciones 1 a 1, mensajes con imagen opcional, solicitudes de mensaje, no leídos, borrado propio y lectura admin auditada. Contrato en `API-CONTRACTS.md` ("Chat") y reglas en `src/chat/AGENTS.md`.
- **Tiempo real (actualizado 2026-12-12): sockets** — ver `src/chat/AGENTS.md` y "Chat en tiempo real" en `API-CONTRACTS.md`. Cliente: socket conectado = sin polling; con el socket caído, fallback de 10 s (conversación) / 30 s (lista y contador) y resincronización por REST al reconectar. *Decisión anterior (reemplazada):* polling corto, no WebSocket. *Por qué:* el producto no tiene sockets todavía; un gateway exige adaptador, handshake JWT propio y sticky sessions/Redis para escalar, y el polling reutiliza los guards y el JWT sin riesgo. Los clientes piden la primera página de mensajes cada 4 s con la conversación abierta (primer plano), la lista cada 15 s y `unread-count` cada 30 s y al enfocar. `message.sent` se emite en cada envío: es el gancho para un gateway/push posterior sin cambiar endpoints.
- **Privacidad:** acceso por participante (404 si no); lectura ajena solo por `/api/admin/chat/*` (rol ADMIN, auditada como `CHAT_VIEWED`).

### Reportes, moderación, baja definitiva y soporte (admin etapa 2)
- **Qué:** `src/reports` (crear reporte), `src/support` (tickets), `src/moderation` (cola, acciones, grants, bandeja de staff, job de desmonte). Contrato en `API-CONTRACTS.md` ("Admin etapa 2").
- **Permisos:** ADMIN todo. SUPPORT: tickets siempre (`/admin/tickets`, sin grant); cola `/admin/reports` solo con un `SupportGrant` REPORTS vigente (`SupportScopeGuard`, fail-closed) y solo DISMISS/WARN (`ModerationService.resolve` lo re-verifica). HIDE/SUSPEND/BAN, `unhide`, `ban/unban`, grants y reabrir tickets: solo ADMIN. La copia de un reporte de chat se omite para SUPPORT.
- **Resolver:** se reclama el reporte (`UPDATE … WHERE status = OPEN`, 409 si ya no), se ejecuta la medida en el dominio dueño (`posts`/`chat`/`users`), se cierran los reportes hermanos del mismo objetivo, se avisa a cada reportero (sin detalle de la sanción) y al dueño (`CONTENT_HIDDEN`/`MODERATION_WARNING`), y se audita. Si la medida falla, el reporte vuelve a OPEN.
- **Baja definitiva:** `BANNED` + `teardownAt` (+30 d). `TeardownService` (cada hora, `TEARDOWN_JOB_ENABLED`) borra S3 (`users/{id}/`), luego en una transacción el contenido y anonimiza; idempotente; `unban` solo antes de `teardownAt` (409 si venció); nadie resuelve un reporte propio (403) ni sanciona a un ADMIN desde la cola (400). *Por qué diferido:* poder revertir un error y no bloquear la petición.
- **Ocultar:** nunca borra; todo listado de posts/comentarios filtra `hiddenAt` salvo para el autor.

### Privacidad por nota (2026-12-12)
- **Módulos:** `src/posts` (`PostAccessService`), `src/search`, `src/notifications`
- **Qué:** una nota tiene `visibility` (`PUBLIC` | `FOLLOWERS` mutuos | `GROUP` con `PostAudience`). `PostAccessService.canViewPost` (un post) y `visibleWhere(viewerId?)` (fragmento `where` con papelera y cuentas cerradas excluidas) son **la única** regla; la usan detalle, perfil, notas del perfil, home, Explore, búsqueda, guardados, notificaciones (vía `findManyByIdsForViewer`), likes/guardar/comentar y el conteo `notesCount` (por viewer). Sin acceso a una nota → `404` (no revela que existe). Solo el autor recibe `audience`.
- **Por qué:** el autor decide quién ve cada nota sin depender de la privacidad de toda la cuenta.

### Papelera de 30 días (2026-12-12)
- **Módulos:** `src/trash` (orquesta), `src/posts`, `src/folders`
- **Qué:** `DELETE /api/posts/:id` y `DELETE /api/folders/:id` son soft delete (`deletedAt`). `GET /api/me/trash` lista; `POST /api/me/trash/{posts|folders}/:id/restore` restaura; `DELETE /api/me/trash/{posts|folders}/:id` borra para siempre. `TrashPurgeJob` (cron 03:00) purga lo vencido: publicaciones primero (borra sus archivos sueltos huérfanos), luego carpetas (hard delete + `folder.deleted` → limpieza S3 por prefijo). Una carpeta con archivos usados por posts (vivos o en papelera) no se puede borrar (`409`).
- **Por qué:** decisión del dueño: borrar lo propio es recuperable 30 días.

### Cierre de cuenta (2026-12-12)
- **Módulos:** `src/auth`, `src/users` (`AccountClosureService`)
- **Qué:** `POST /api/auth/close-account {password}` → `CLOSED`, sesiones cerradas, `scheduledDeletionAt` = hoy + `ACCOUNT_DELETION_GRACE_DAYS` (30). Peticiones con un token viejo/refresh → `403 ACCOUNT_CLOSED`. `POST /api/auth/login` dentro de la gracia reactiva y responde `reactivated: true`; vencida → `401`. Job diario (03:30) borra S3 + fila; `user.deleted` limpia avisos. Solo rol `USER`.
- **Por qué:** decisión del dueño: cierre definitivo desde Configuración, borrado con fecha y no inmediato.

### Manejo transversal de peticiones
- **Módulos:** `src/common`, `src/main.ts`
- **Qué:** `TransformInterceptor` envuelve las respuestas, `HttpExceptionFilter` normaliza los
  errores, `ValidationPipe` global con whitelist, throttling (`@nestjs/throttler`), CORS con
  credenciales para la web.
- **Errores con código (2026-12-04):** `HttpExceptionFilter` copia `code` y `details` al
  envelope de error cuando la excepción los trae (`throw new ForbiddenException({ message, code,
  details })`). Aditivo: los errores sin código no cambian.

---

## Procesos eliminados

### `GET /api/auth/me` — perfil de la sesión (eliminado en la revisión de la Fase 0)
- **Vivía en:** `src/auth/auth.controller.ts` + `AuthService.me()`
- **Qué hacía:** devolvía `{ id, email, name }` del usuario del token.
- **Motivo:** quedó con la forma anterior a la Fase 0 (sin `username` ni `role`) y ningún
  cliente lo consumía. `GET /api/users/me` lo reemplaza con la forma `Me` de
  `API-CONTRACTS.md`. Mantener dos perfiles de sesión con formas distintas contradice la regla
  12 ("consistencia con los clientes"). `auth` queda solo con el ciclo de vida de los tokens.

### `GET /health` — health check suelto (eliminado en la revisión de la Fase 0)
- **Vivía en:** `src/main.ts`, registrado con `app.getHttpAdapter().get()`
- **Motivo:** se registraba **después** de `app.listen()` y nunca llegó a responder (devolvía
  `404`, verificado). El health check real es `GET /api/health` en `AppController`, marcado
  `@Public()`. Se eliminó para no anunciar un endpoint inexistente a un balanceador.

### Ciclo `posts` ↔ `social` de tres módulos (Fase 4, deshecho el 2026-09-03)
- **Vivía en:** `src/posts`, `src/social` (`@Module({ imports: [forwardRef(...)] })` en ambos +
  `@Inject(forwardRef(...))` en `PostsService`/`SocialService`, y también el borde
  `posts → users`, ver la nota de implementación abajo).
- **Qué era:** durante la Fase 4, like/guardado/comentario se implementaron en `social` (por
  instrucción de su `AGENTS.md` de entonces) pero necesitaban el post — su autor para la regla
  de visibilidad y el `postAuthorId` de los eventos, sus etiquetas para el payload de
  `post.liked`/`post.saved`. `social` los pedía a un método público de `posts`,
  `PostsService.getPostRef(id)` (`{ id, authorId, tags } | null`). Al revés, `GET /api/me/saved`
  necesitaba el `Post` completo embebido, que solo `posts` sabe armar
  (`PostsService.findManyByIdsForViewer`). Como `posts` ya dependía de `social` (grafo del home,
  visibilidad), esto cerraba un ciclo real de **tres** módulos con `users` ↔ `social` (Fase 3):
  `users` ↔ `social` ↔ `posts`, resuelto con `forwardRef()` en las tres puntas.
- **Nota de implementación que se conserva por su valor:** en ese ciclo de tres, `forwardRef` en
  el `@Module({ imports })` de cada punta **no bastaba por sí solo**. NestJS compila a CommonJS y
  evalúa el arreglo `imports` de forma síncrona con el `require()` en curso en ese momento; con
  tres módulos enlazándose entre sí, el orden real de carga (que decide `AppModule` según el
  orden de sus propios `import`) podía hacer que `PostsModule` intentara leer `UsersModule`
  **antes** de que el archivo de `users.module.ts` terminara de ejecutarse — aunque
  `posts` → `users` no fuera circular por sí solo. Sin `forwardRef(() => UsersModule)` también
  ahí (y sin `@Inject(forwardRef(() => UsersService))` en el constructor de `PostsService`), el
  arranque fallaba con *"The module at index [0] of the PostsModule imports array is
  undefined"* o, ya resuelto eso, con el parámetro de `UsersService` sin poder resolverse
  (`Nest can't resolve dependencies... argument dependency at index [1]`) — **según qué módulo
  cargara primero** `AppModule`, no de forma determinista al leer el código. La lección, válida
  para cualquier ciclo futuro de tres o más módulos: todo enlace que comparta camino de carga con
  el ciclo necesita `forwardRef`, no solo los dos que se necesitan "directamente".
- **Por qué se eliminó:** el dueño del producto decidió no aceptar el ciclo de tres como
  arquitectura estable y en su lugar deshacerlo devolviendo like/guardar/comentar a `posts`
  (donde ya vive el resto del contenido — publicaciones, medios). Con la lógica movida:
  `social` dejó de importar `PostsModule` en absoluto (nada de lo que quedó ahí usa
  `PostsService`), así que el borde `posts → social` (grafo del home: `getFollowedIds`/
  `getFavoriteIds`/`getMutualIds`) volvió a ser de una sola dirección, sin `forwardRef`. El
  `forwardRef` de `posts → users` tampoco hizo falta más — se confirmó (no se asumió) arrancando
  el `AppModule` real con `npm run api:export` sin él. El único ciclo que queda en el proyecto es
  `users` ↔ `social` (Fase 3, ver `docs/ARCHITECTURE.md`), independiente de este y sin cambios.
  El código resultante: `PostInteractionsService`/`PostInteractionsController` en
  `src/posts/post-interactions.{service,controller}.ts`, documentados en los procesos "Likes y
  guardados" y "Comentarios anidados" arriba.
