# Micelio — Modelo de datos

Este documento es la **fuente de verdad legible** del modelo de datos. Todo cambio en
`prisma/schema.prisma` debe reflejarse aquí en la misma tarea: qué es la entidad, por qué
existe, qué relaciones tiene y qué cambió. El objetivo es trazabilidad total.

Formato: primero las entidades **existentes** (implementadas hoy), luego el **modelo objetivo**
(planificado, por fase del `ROADMAP.md`). Al implementar una entidad planificada, muévela a la
sección de existentes con su detalle final.

---

## Entidades existentes

### User (`users`)
Cuenta de la aplicación e identidad social (Fase 0: registro con cédula/username/rol).

| Campo | Tipo | Notas |
| --- | --- | --- |
| id | uuid PK | |
| email | string único | credencial de login |
| passwordHash | string | bcrypt |
| name | string? | requerido por el DTO de registro; la columna sigue nullable a nivel de esquema |
| cedula | string único | formato colombiano; solo se valida formato básico (6–10 dígitos), sin contraste externo. **Nunca se devuelve** en ninguna respuesta |
| username | string único | nametag público; formato elegido (simple, sin espec previa): `^[a-z0-9_.]{3,30}$`. Cambiable vía `PATCH /api/users/me/username` una vez cada 15 días |
| usernameChangedAt | DateTime? | 2026-12-12 — último cambio de username (nulo = nunca); base de la espera de 15 días |
| searchText | string @default("") | Fase 9 — `username` + `name` en minúsculas y sin acentos (`buildUserSearchText`); lo mantiene `UsersService` al crear, cambiar nombre y cambiar username. Índice GIN trigram `users_searchText_trgm_idx` (extensión `pg_trgm`) |
| role | enum `Role` @default(`USER`) | `USER \| ADMIN \| SUPPORT` (rol de **plataforma**: solo permisos); solo un ADMIN lo cambia (`PATCH /api/admin/users/:id/role`). `TEACHER` salió del enum el 2026-12-04 (ver "Etapa 1 del admin") |
| bio | string? | editable vía `PATCH /api/users/me` |
| avatarKey | string? | key en S3; se sube vía `PATCH /api/users/me/avatar` (multipart) |
| bannerKey | string? | Fase 4.5 — portada de la cabecera de perfil; mismo camino presign + confirm que el avatar (`users/{userId}/profile/banner/{uuid}.ext`; las previas al 2026-12-12 en `banners/…`), y `DELETE /api/users/me/banner` la quita |
| isPublic | boolean @default(`false`) | perfiles privados por defecto |
| emailVerifiedAt | datetime? | 2026-12-04 — correo confirmado con código. Nulo = sin confirmar: `login` responde `403 EMAIL_NOT_VERIFIED`. Las filas anteriores quedan nulas a propósito (confirman en su próximo login) |
| feedLayout | enum `FeedLayout` @default(`GRID`) | Fase 2 — ver "Ajustes de feed en User" |
| feedColumns | int @default(`3`) | Fase 2 — 1–6 |
| feedGap | int @default(`2`) | Fase 2 — índice 0–5 de la escala de espaciado |
| accountType | enum `AccountType`? | Etapa 1 del admin — tipo de usuario público (etiqueta del perfil y color del verificado). `null` = sin tipo |
| requestedAccountType | enum `AccountType`? | Etapa 1 del admin — tipo pedido que espera aprobación (solo `TEACHER`, `DIRECTIVE`, `INSTITUTION`). Indexado: alimenta la cola del panel |
| accountTypeRequestedAt | datetime? | cuándo se pidió; ordena la cola (FIFO) |
| status | enum `AccountStatus` @default(`ACTIVE`) | Etapa 1 del admin — `ACTIVE \| SUSPENDED \| BANNED`. Indexado |
| suspendedUntil | datetime? | fin de la suspensión. Vencida = la cuenta cuenta como `ACTIVE` sin que nadie la toque (`effectiveStatus`) |
| statusReason | string? | motivo de la suspensión/baja; el usuario lo ve al intentar entrar |
| tokenVersion | int @default(`0`) | se incrementa para invalidar todos los tokens emitidos (suspensión, cambio de rol, cambio de contraseña). Viaja en el JWT como `tv` |
| lastSeenAt | datetime? | última petición con sesión; se escribe como mucho cada 5 minutos |
| createdAt / updatedAt | datetime | |

Relaciones: `1—N Folder`, `1—N Post`, `1—N Follow` (como seguidor y como seguido).

Migración: `20260831000000_extend_user_identity_roles`.

**Relleno de usuarios anteriores a la Fase 0.** `cedula` y `username` son `NOT NULL` + únicos,
pero la tabla ya existía desde `20260826000000_init`. La migración por tanto agrega ambas
columnas *nullable*, rellena las filas previas y solo entonces aplica `SET NOT NULL` y los
índices únicos. Sin ese orden, la migración aborta con *"column contains null values"* en
cualquier base que ya tenga usuarios. Los valores de relleno se derivan del `id` (uuid), así
que son deterministas y únicos:

| Campo | Valor de relleno | Consecuencia |
| --- | --- | --- |
| `username` | `u_` + 28 hex del id | Cumple `^[a-z0-9_.]{3,30}$`; el usuario puede cambiarlo después |
| `cedula` | `PENDIENTE-` + 32 hex del id | **No** cumple `^[0-9]{6,10}$`: es imposible confundirlo con una cédula real, y marca a quién hay que volver a pedírsela |

Ningún flujo actual vuelve a capturar la cédula (`PATCH /api/users/me` no la acepta). Si alguna
base productiva llega a tener filas `PENDIENTE-*`, hace falta un flujo de recaptura — hoy no
existe porque no hay despliegue.

### Enum Role (Fase 0; redefinido en la etapa 1 del admin, 2026-12-04)
`USER | ADMIN | SUPPORT`: **rol de plataforma**, solo decide permisos. Decisión del dueño: los
roles son "usuario normal" y "administración de la plataforma" (admin y soporte); lo que antes
era el rol `TEACHER` es ahora un **tipo de usuario** (`AccountType.TEACHER`).
Sigue viajando en el JWT, pero desde la etapa 1 del admin **no se confía en el del token**: la
validación de cada petición lee el rol actual de la base (ver `tokenVersion` y "Etapa 1 del
admin" en `PROCESSES.md`), así que un cambio de rol surte efecto en la siguiente petición.

### Etapa 1 del admin (2026-12-04) — roles, tipos, estado y verificado
Migración: `20261204234500_admin_stage1_accounts`. **Migra datos**: toda fila con
`role = TEACHER` queda con `role = USER` y `accountType = TEACHER` (ya aprobado) **antes** de
recrear el enum `Role` sin ese valor; sin ese orden, el `ALTER TYPE` aborta en cualquier base
con profesores. Verificada contra un Postgres real con un profesor sembrado.

- **Enum `AccountType`**: `STUDENT | TEACHER | DIRECTIVE | COLLECTIVE | INSTITUTION | COMMUNITY`.
  Identidad pública, **no** da permisos. Un solo tipo por cuenta (decisión del dueño). El usuario
  lo elige libremente; `TEACHER`, `DIRECTIVE` e `INSTITUTION` quedan en `requestedAccountType`
  hasta que un ADMIN los apruebe. `COMMUNITY` ("Comunidad") se llamaba `GROUP` en el
  borrador; se renombró antes de fusionar para no chocar con los grupos de profesor de la Fase 10. La Fase 10 autorizará por
  `accountType = TEACHER`, no por rol.
- **Enum `AccountStatus`**: `ACTIVE | SUSPENDED | BANNED`. La suspensión temporal es la única con
  endpoint en la etapa 1; `BANNED` (baja definitiva con desmonte de contenido y anonimización)
  existe en el enum para que login y sesiones ya la rechacen, y su flujo llega en la etapa 2.
- **Enum `VerificationSource`**: `SUBSCRIPTION | ADMIN_GRANT`.
- **Enum `AdminAuditAction`**: `USER_ROLE_CHANGED | USER_SUSPENDED | USER_REACTIVATED |
  USER_VERIFIED | USER_UNVERIFIED | ACCOUNT_TYPE_APPROVED | ACCOUNT_TYPE_REJECTED`. Se amplía con
  cada acción nueva del panel.

### Verification (`verifications`) — etapa 1 del admin
Periodos de verificado (check). El verificado será una **suscripción de pago** para todo tipo de
usuario (los pagos llegan después; ver `ROADMAP.md`), y el ADMIN también puede regalarlo con
vencimiento lejano. Por eso es una tabla de periodos y no un booleano: guarda el origen, el
historial y quién lo dio.

| Campo | Tipo | Notas |
| --- | --- | --- |
| id | uuid PK | |
| userId | FK → User | cascade delete |
| source | enum `VerificationSource` | |
| startsAt | datetime @default(now) | |
| expiresAt | datetime | |
| grantedById | FK → User? | ADMIN que lo regaló; `SET NULL` si esa cuenta desaparece |
| revokedAt | datetime? | revocado antes de vencer |
| createdAt | datetime | |

Vigente = `revokedAt IS NULL AND startsAt <= ahora < expiresAt`. Índice `(userId, expiresAt)`.
Nunca se borra una fila. Un regalo nuevo revoca el regalo vigente anterior (solo hay un
`ADMIN_GRANT` activo); una suscripción vigente no se toca. Se expone como
`UserPublic.isVerified`; la etiqueta y el color salen de `accountType` en los clientes.

### AdminAuditLog (`admin_audit_logs`) — etapa 1 del admin
Rastro de toda acción del panel. **Propiedad del módulo `admin`**; solo se inserta.

| Campo | Tipo | Notas |
| --- | --- | --- |
| id | uuid PK | |
| actorId | uuid | quién lo hizo. **Sin FK** a propósito: el rastro sobrevive a cualquier cambio o anonimización del usuario |
| action | enum `AdminAuditAction` | |
| targetType | string | hoy siempre `USER`; luego `POST`, `REPORT`… |
| targetId | uuid | sin FK, por la misma razón |
| reason | string? | motivo escrito por el admin (≤ 500) |
| metadata | json? | antes/después, p. ej. `{ "from": "USER", "to": "SUPPORT" }` |
| createdAt | datetime | |

Índices: `(actorId, createdAt)`, `(targetId, createdAt)`, `(createdAt)`.

### EmailCode (`email_codes`) — 2026-12-04
Código de un solo uso enviado por correo. Propiedad de `auth` (`EmailCodesService`).
| userId | FK → User (cascade) | |
| purpose | enum `EmailCodePurpose` | `EMAIL_VERIFICATION \| PASSWORD_RESET` |
| codeHash | string | HMAC-SHA256 de `userId:code` con `JWT_REFRESH_SECRET`; el código en claro nunca se guarda |
| expiresAt | datetime | creación + 15 min |
| attempts | int @default(0) | intentos fallidos; con 5 el código deja de servir |
| consumedAt | datetime? | usado, o invalidado al emitir uno nuevo del mismo propósito |
| createdAt | datetime | también marca la espera de 60 s entre envíos |

Índice `(userId, purpose, createdAt)`: siempre se lee el más reciente de un usuario y propósito.
Por qué una tabla y no columnas en `User`: hay dos propósitos con vida independiente y hace
falta contar intentos y esperas; además las filas viejas no ensucian la cuenta. Migración:
`add_email_verification_codes`.

### Folder (`folders`)
Carpeta/"proyecto" de un usuario para organizar su biblioteca de archivos.

| Campo | Tipo | Notas |
| --- | --- | --- |
| id | uuid PK | |
| name | string | único entre hermanos: (userId, parentId, name) |
| userId | FK → User | cascade delete |
| parentId | FK → Folder, nullable | `null` = carpeta raíz; cascade delete |

Relaciones: `N—1 User`, `N—1 Folder` (madre), `1—N Folder` (hijas), `1—N FileAsset`.

**Sub-carpetas (Fase 1).** `parentId` es una FK autorreferente `ON DELETE CASCADE`: borrar una
carpeta se lleva su subárbol completo y, por la FK de `file_assets`, las filas de sus archivos.
El árbol no tiene profundidad máxima; `FoldersService` impide los ciclos (mover una carpeta
dentro de sí misma o de una descendiente → `400`).

*Por qué la unicidad necesita dos índices:* en Postgres dos `NULL` son distintos entre sí, así
que `@@unique([userId, parentId, name])` **no** impide dos carpetas raíz con el mismo nombre.
La migración `20260901000000_add_subfolders_and_audio` agrega a mano el índice parcial
`folders_userId_name_root_key` (`UNIQUE (userId, name) WHERE parentId IS NULL`) para cubrir ese
caso. Prisma no sabe expresarlo en el schema; ahí queda anotado en un comentario del modelo.

### FileAsset (`file_assets`)
Archivo de la **biblioteca** de un usuario (imagen, video, audio o texto), almacenado en S3. Es la
materia prima de las publicaciones. **Nunca** se usa para adjuntos de chat (eso será
`ChatAttachment`, entidad separada por decisión de producto).

| Campo | Tipo | Notas |
| --- | --- | --- |
| id | uuid PK | |
| ownerId | FK → User | cascade delete. Dueño del archivo (2026-12-12; backfill desde la carpeta). La propiedad se valida por aquí, no por carpeta |
| folderId | FK → Folder? | cascade delete. **Nulo = archivo suelto**: subido directo al publicar, sin carpeta (2026-12-12: la carpeta es opcional, decisión de Juan). Al borrar la publicación, sus archivos sueltos sin otro uso se borran (fila y S3) |
| originalName | string | nombre original de subida |
| key | string único | key en S3 |
| mimeType | string | |
| type | enum `IMAGE\|VIDEO\|AUDIO\|TEXT` | derivado del mimeType |
| size | int | bytes — el que reporta S3 (`HeadObject`), no el que declara el cliente |
| width / height | int? | píxeles **declarados por el cliente** al confirmar la subida (el binario nunca pasa por el backend). Nulos en audio, texto y en todo lo subido antes de la Fase 2. Las publicaciones los heredan para el masonry |

### Enum FileType
`IMAGE | VIDEO | AUDIO | TEXT`. `AUDIO` entró en la Fase 1 (biblioteca completa, para obra
sonora y para el chat); se valida **solo por peso, nunca por duración** (decisión #11 de
`PRODUCT.md`), con `UPLOAD_MAX_AUDIO_MB` (50 MB por defecto). El chat (Fase 6) decidirá si
comparte el enum o define el suyo.

### Follow (`follows`)
Grafo social (Fase 3): A sigue a B, y opcionalmente lo marca como **favorito**.

| Campo | Tipo | Notas |
| --- | --- | --- |
| id | uuid PK | |
| followerId | FK → User | quien sigue; cascade delete |
| followedId | FK → User | a quién sigue; cascade delete |
| isFavorite | boolean @default(`false`) | marca de **quien sigue**: le da 12 h de prioridad en su home |
| createdAt | datetime | el `since` de los listados |

Único `(followerId, followedId)`: la arista existe o no existe, nunca duplicada — por eso
seguir dos veces es idempotente. Índice extra por `followedId` porque las dos lecturas del
grafo son opuestas (a quién sigue alguien / quién lo sigue).

**Por qué no hay tabla de "follow mutuo":** el mutuo es una consulta (`count === 2`), no un
dato. Materializarlo obligaría a mantener dos filas sincronizadas por relación.

Migración: `20260902100000_add_follows`.

### Post (`posts`)
Publicación del feed propio de un usuario: descripción, etiquetas y 1..N medios tomados de su
biblioteca. Fase 2.

| Campo | Tipo | Notas |
| --- | --- | --- |
| id | uuid PK | |
| authorId | FK → User | cascade delete |
| description | string? | máx 2200 caracteres (validación del DTO) |
| tags | string[] | normalizadas por el servidor, máx 10 — reglas exactas en `API-CONTRACTS.md`; índice **GIN** para la búsqueda (Fase 9) y la afinidad por temas (Fase 5) |
| position | int | orden en el feed del autor: `0` es la primera. La publicación nueva entra en `0` y las demás suben un puesto |
| createdAt / updatedAt | datetime | |

Relaciones: `N—1 User`, `1—N PostMedia`. Índice `(authorId, position)`: el feed propio siempre
se lee por autor y en su orden curado.

*Por qué `tags` como arreglo y no tabla:* no hay metadatos por etiqueta; Postgres + GIN cubren
búsqueda y conteo sin joins.

*Por qué `position` deja huecos al borrar:* renumerar todo el feed en cada borrado es escritura
masiva para nada — lo que importa es el orden relativo, y el siguiente `PATCH /api/posts/reorder`
renumera de todos modos.

### PostMedia (`post_media`)
Une una publicación con archivos de la biblioteca (**no** se duplica el binario).

| Campo | Tipo | Notas |
| --- | --- | --- |
| id | uuid PK | |
| postId | FK → Post | cascade delete |
| fileAssetId | FK → FileAsset | **`onDelete: Restrict`** (ver abajo) |
| order | int | posición en el carrusel; es el índice del arreglo que manda el cliente |
| width / height | int? | **override** opcional de las dimensiones del archivo; normalmente nulos (ver abajo) |

Único `(postId, fileAssetId)`: un archivo no se repite dentro de la misma publicación.

**Decisión de la Fase 2, confirmada por el dueño el 2026-09-02: borrar un `FileAsset` usado por
un `Post` se bloquea.** La FK es `Restrict`, así que `DELETE /api/files/:id` responde `409` y `DELETE
/api/folders/:id` también si algún archivo del subárbol está publicado (la cascada se detiene y
Postgres aborta el borrado). *Por qué bloquear y no cascadear:* una publicación sin medio es una
publicación rota, y el usuario tiene la acción alternativa a mano (borrar la publicación).
*Por qué no "marcar":* obligaría a inventar un estado de medio ausente que ningún contrato
define.

**`width`/`height` aquí son un override.** La fuente normal es el `FileAsset` (se miden **al
subir a la biblioteca**, decisión del dueño del 2026-09-02): así web y app pintan igual el mismo
archivo. Estas columnas solo pisan ese valor cuando el cliente manda dimensiones al publicar
—útil si alguna vez se recorta un medio al publicarlo— y quedan nulas en el caso normal.
Lectura: `PostMedia.width ?? FileAsset.width`.

### Like (`likes`)
Like de un usuario a un post. Fase 4.

| Campo | Tipo | Notas |
| --- | --- | --- |
| id | uuid PK | |
| postId | FK → Post | cascade delete |
| userId | FK → User | quien dio like; cascade delete |
| createdAt | datetime | el `likedAt` del listado |

Único `(postId, userId)`: dar like dos veces es idempotente porque la segunda fila no puede
existir, no porque el servicio la esquive por su cuenta. Índice extra `(postId, createdAt)` para
`GET /api/posts/:id/likes` (orden `likedAt` desc, solo el autor del post la ve — ver
`API-CONTRACTS.md`).

### SavedPost (`saved_posts`)
Post guardado por un usuario en su colección privada. Fase 4.

| Campo | Tipo | Notas |
| --- | --- | --- |
| id | uuid PK | |
| postId | FK → Post | cascade delete |
| userId | FK → User | quien guardó; cascade delete |
| createdAt | datetime | el `savedAt` de `GET /api/me/saved` |

Único `(postId, userId)`: mismo criterio de idempotencia que `Like`. Índice `(userId,
createdAt)` para el listado propio, orden `savedAt` desc.

### Comment (`comments`)
Comentario de un post, anidado a **un solo nivel** (decisión #12 de `PRODUCT.md`, tomada antes
de crear la entidad para no pagar la migración después). Fase 4.

| Campo | Tipo | Notas |
| --- | --- | --- |
| id | uuid PK | |
| postId | FK → Post | cascade delete |
| authorId | FK → User | cascade delete |
| body | string | validado por el DTO (máx 1000 caracteres, ver `API-CONTRACTS.md`) |
| parentId | FK → Comment (auto-relación), nullable | `null` = raíz; no-nulo = respuesta. `onDelete: Cascade` |
| createdAt | datetime | |

`parentId` es una FK autorreferente `ON DELETE CASCADE`: borrar un comentario raíz se lleva sus
respuestas. La **regla de un solo nivel** (responder a una respuesta cuelga del mismo raíz) no
es del schema — no hay CHECK ni trigger — la aplica `SocialService.createComment` al resolver
qué `parentId` guardar. Índice `(postId, parentId, createdAt)`: cubre tanto el listado de
raíces de un post (`postId + parentId: null`, orden `createdAt` asc) como el de respuestas de un
raíz (`parentId`, mismo orden) con la misma forma de consulta.

Migración: `20260903002142_add_likes_saves_comments`.

### Ajustes de feed en User (Fase 2)
`feedLayout` (enum `FeedLayout`: `GRID | MASONRY`, default `GRID`), `feedColumns` (int,
default 3, validado 1–6) y `feedGap` (int, default 2, validado 0–5 — **índice** de la escala de
espaciado del design system, no píxeles). Viven **en `User`** y no en una tabla 1–1 porque
siempre se leen junto al perfil (`UserPublic.feedSettings`) y jamás por separado: una tabla
aparte serían un join y una fila extra por usuario a cambio de nada.

Migración: `20260901120000_add_posts_and_feed_settings`.

---

## Modelo objetivo (planificado)

> Nada de esto existe aún. Cada fase del `ROADMAP.md` indica cuándo implementarlo. Los nombres
> son la convención a seguir; si al implementar cambia algo, se actualiza aquí con el porqué.

### Fase 0 — Identidad y roles — **implementado**
Ver la entidad `User` y el enum `Role` en "Entidades existentes" arriba.

### Fase 2 — Publicaciones y feed propio — **implementado**
Ver `Post`, `PostMedia` y los ajustes de feed en "Entidades existentes" arriba.

### Fase 3 — Grafo social y privacidad — **implementado**
Ver `Follow` en "Entidades existentes". La **regla de visibilidad** no es una tabla: vive en
`SocialService` (`canView` / `canViewWithGraph`) y es el único lugar donde se decide si X ve el
contenido de Y (propio, público, o follow mutuo).

### Fase 4 — Interacciones sociales — **implementado**
Ver `Like`, `SavedPost` y `Comment` en "Entidades existentes" arriba: los tres campos exactos que
esta sección planificaba se implementaron sin desviarse (mismos campos, mismo único
`(postId, userId)` en `Like`/`SavedPost`, misma auto-relación `onDelete: Cascade` y el mismo
índice `(postId, parentId, createdAt)` en `Comment`). La única precisión que se sumó al
implementar: el límite de longitud de `Comment.body` (1000 caracteres — `API-CONTRACTS.md` solo
pedía "razonable", ver `PROCESSES.md` para el porqué del número).

### Fase 4.5 — Banner de perfil y contadores — **implementado** (2026-09-07)
Migración `20260907153925_add_user_banner_key`. `postsCount` no agregó ninguna columna: se
cuenta con `PostsService.countByAuthorIds` (un `groupBy` por autor), que `users` consume por
servicio público — el ciclo `users` ↔ `posts` que eso crea está en `ARCHITECTURE.md`
(desviación 5).
- **User.bannerKey** `string?`: key en S3 de la imagen de portada del perfil, hermana de
  `avatarKey`. Se sube **directo a S3** con el mismo par presign + confirm del avatar
  (`POST /api/users/me/banner/presign`, `PATCH /api/users/me/banner` con `{ key }`) — ver
  "Subida directa a S3" en `API-CONTRACTS.md`. *Por qué una columna y no un `FileAsset`:* el
  banner no es obra del usuario ni pertenece a su biblioteca (no se publica, no se organiza en
  carpetas), exactamente el mismo razonamiento que ya se aplicó al avatar.
- **Sin tabla nueva para los contadores.** `postsCount`/`notesCount`/`followersCount`/
  `followingCount` de `UserPublic` se cuentan con `COUNT` sobre `posts` y `follows` en la misma
  consulta del perfil. *Por qué no columnas denormalizadas:* un contador denormalizado hay que
  mantenerlo consistente en cada alta/baja (y en cada cascade delete); a la escala actual el
  `COUNT` con el índice `(authorId, position)` ya existente es barato y no puede desincronizarse.

### Fase 4.6 — Notas (columnas de opinión) — **implementado** (2026-09-07)
Migración `20260907162743_add_notes` (backfill `kind: MEDIA` vía `DEFAULT` de la columna
`NOT NULL`, aplicado automáticamente a las filas existentes). Las notas **no son una entidad
paralela**: son un `Post` con `kind: NOTE`. Los campos que se agregan a `Post` son nulos en las
publicaciones normales y viceversa.

- **Enum PostKind**: `MEDIA | NOTE`. `MEDIA` es el default y describe todas las filas
  existentes (la migración las rellena con `MEDIA`).
- **Post.title** `string?`: obligatorio a nivel de DTO cuando `kind = NOTE` (máx 140), siempre
  nulo cuando `kind = MEDIA`.
- **PostBlock (`post_blocks`)**: cuerpo de la nota, un bloque por elemento.

  | Campo | Tipo | Notas |
  | --- | --- | --- |
  | id | uuid PK | |
  | postId | FK → Post | cascade delete |
  | position | int | orden de lectura, 0-based y contiguo |
  | type | enum `PostBlockType` | `PARAGRAPH \| HEADING \| QUOTE \| IMAGE` |
  | text | string? | contenido de `PARAGRAPH`/`HEADING`/`QUOTE`; nulo en `IMAGE` |
  | fileAssetId | FK → FileAsset? | solo en `IMAGE`; **`onDelete: Restrict`**, igual que `PostMedia` |
  | caption | string? | pie de foto opcional de un bloque `IMAGE` |

  Único `(postId, position)`. La imagen de un bloque sale de la **biblioteca** del autor, igual
  que los medios de una publicación: no se duplica el binario y el borrado del archivo se
  bloquea mientras esté publicado.
- **Post.coverFileAssetId** `FK → FileAsset?` (`Restrict`): portada opcional de la nota, la que
  se pinta en la tarjeta del home, del tab Notas y de la búsqueda. Nula en `kind = MEDIA`.

*Por qué `kind` sobre `Post` y no una entidad `Note` propia:* el dueño del producto pidió que las
notas se comporten "tal cual como si fueran una publicación" — likes, guardados, comentarios,
compartir, home y búsqueda. Con una entidad aparte, cada una de esas cinco mecánicas necesitaría
o tablas espejo (`NoteLike`, `SavedNote`, `NoteComment`…) o volver polimórficas las tres tablas
de la Fase 4, y `ranking`, `notifications` y `search` tendrían que manejar dos formas para
siempre. Con `kind`, todo eso ya funciona sin una línea nueva y el costo es acotado: cuatro
columnas nulas y una tabla hija. Alternativas descartadas y su porqué, en `ARCHITECTURE.md`.

*Qué NO comparte una nota con una publicación:* `position` (el orden curado del feed propio es
solo de `MEDIA`; las notas se listan por `createdAt` descendente) y `PostMedia` (una nota usa
`PostBlock`). El `PATCH /api/posts/reorder` rechaza ids de notas.

### Fase 5 — Afinidad y ranking (módulo `ranking`) — **implementado** (2026-12-13)
- **UserAffinity** (`user_affinities`): `userId → User, targetUserId → User, score Float,
  updatedAt`, PK compuesta (userId, targetUserId), FKs `onDelete: Cascade`. Afinidad de un
  viewer hacia un autor, acumulada por like (+1), comentario (+2), guardado (+3), compartido
  (+2) y **seguir (+5, solo esta tabla)**; los inversos restan (piso 0). Autointeracciones nunca
  cuentan.
- **UserTagAffinity** (`user_tag_affinities`): `userId → User, tag String, score Float,
  updatedAt`, PK compuesta (userId, tag), FK cascade. Afinidad hacia etiquetas (likes,
  comentarios, guardados, compartidos; no follows).
- `score` es el valor **en el instante `updatedAt`**, no el actual. La lectura lo decae:
  `eff = score × 0.5^(días desde updatedAt / 90)` (vida media 90 días; un `updatedAt` futuro
  cuenta como 0 días). La escritura es un `INSERT … ON CONFLICT DO UPDATE` atómico que primero
  decae y luego suma (`GREATEST(0, …)`), así que no hay lectura previa ni jobs de mantenimiento.
- Se escriben **solo** desde `RankingService` (privado al módulo, vía `RankingListener`);
  ningún otro módulo las toca ni salen por la API. *Por qué:* alimentan el feed v2, el
  explore y el orden de búsqueda sin ML.
- La migración `20261213120000_add_ranking_affinity` **rellena** ambas tablas con SQL desde los
  likes, guardados, comentarios no ocultos y follows existentes (peso × 0.5^(edad/90), sin
  autointeracciones ni posts en papelera, `updatedAt = now()`).
- La **popularidad** del feed (likes + 2·comentarios + 3·guardados de otras personas) no tiene
  tabla: se calcula por lote en `PostsService.engagementByPostIds` sobre `likes`,
  `saved_posts` y `comments`.

### Fase 6 — Chat
- **Conversation**: `id, createdAt` (1 a 1 inicialmente; grupos de chat: pregunta abierta).
- **ConversationParticipant**: `conversationId, userId, lastReadAt`.
- **Message**: `id, conversationId, senderId, type (TEXT|IMAGE|VIDEO|AUDIO), body?,
  attachmentId?, sharedPostId? (compartir publicación por chat), createdAt`.
- **ChatAttachment**: `id, key S3, mimeType, size` — **separado de FileAsset** a propósito:
  los archivos de chat no aparecen en la biblioteca de publicaciones.

### Fase 6 — Chat v1 (implementado 2026-12-12)
- **`Conversation`** (`conversations`): `id, userAId, userBId` (par ordenado A<B, único; CHECK `A<>B`), `requesterId?`, `status` (`ACTIVE|PENDING|DECLINED`), `lastMessageAt?`, `createdAt`; FKs a `users` con cascade. *Por qué el par ordenado:* un único registro por pareja sin importar quién escribe primero.
- **`ConversationParticipant`**: `conversationId, userId, lastReadAt?`, único por par. *Por qué:* no leídos y "Visto" por persona.
- **`Message`** (`messages`): `id, conversationId, senderId, body?, imageKey?, imageWidth?, imageHeight?, createdAt, deletedAt?`; CHECK texto o imagen; índice `(conversationId, createdAt, id)`. `deletedAt` = borrado por su autor (soft: se conserva para moderación). Sin `FileAsset`: la imagen vive bajo `users/{senderId}/chat/{conversationId}/`.
- `AdminAuditAction` gana `CHAT_VIEWED`. Migración `add_chat`.

### Fase 7 — Notificaciones (módulo extraíble) — v1 implementada (2026-12-12)
- **Implementado como `NotificationItem`** (tabla `notification_items`): `id, recipientId, actorId, type (FOLLOW|FOLLOW_BACK|MUTUAL|LIKE|COMMENT|REPLY), postId?, commentId?, preview?, dedupeKey, readAt?, createdAt`, único `(recipientId, dedupeKey)`, sin FKs. Lo de abajo es el diseño original (`MESSAGE`/`POST` llegan con chat y push).
- **Notification** (tabla `notification_items`, prefijo propio): `id, recipientId,
  type (MESSAGE|COMMENT|LIKE|POST|FOLLOW), actorId?, postId?, messageId?, payload Json,
  readAt?, createdAt`. **Sin FKs hacia otros dominios** (ids "en frío" + payload denormalizado)
  — decisión de arquitectura para que el módulo sea extraíble a microservicio; ver
  `docs/ARCHITECTURE.md`.

### Fase 8 — Mercado
- **MarketItem**: `id, sellerId → User, title, description, category (enum MarketCategory),
  price?, currency?, mediaKey/media relation, active, createdAt/updatedAt`. Sin pagos en esta
  fase (los pagos llegan en la Fase 12 con su propia entidad de órdenes; se diseñará entonces).
- **enum MarketCategory**: `SERVICE | ARTWORK | EVENT | RESOURCE` (ampliable).
- Compartir en feed: un Post puede referenciar `marketItemId?` (el usuario decide compartirlo).

### Fase 10 — Grupos de profesores
- **Group**: `id, teacherId → User(role TEACHER), name, description?, createdAt`.
- **GroupMember**: `groupId, userId, joinedAt`.
- **GroupFolder**: `id, groupId, name` — carpeta de curso donde los alumnos entregan.
- **Submission**: `id, groupFolderId, studentId, fileAssetId → FileAsset, createdAt`. El archivo
  entregado queda en la biblioteca del alumno (FileAsset suyo); él decide si además lo publica.
- **Grade**: `id, submissionId único, teacherId, score, feedback?, gradedAt`.

### Fase 11 — Soporte (etapa 2 del admin)
- **SupportGrant**: permisos de visualización que el ADMIN delega a un SUPPORT, por ámbito y con
  vencimiento: `id, supportUserId, scope (USERS | CONTENT | LIBRARY | REPORTS), grantedById,
  expiresAt, revokedAt?`. Los chats quedan **solo para ADMIN** (decisión del dueño), así que no
  hay ámbito `CHATS`.
- **Report** (reportes de usuarios: spam, contenido inapropiado, plagio, acoso, otro) y
  `hiddenAt`/`hiddenReason` en `Post` (moderación no destructiva). Ver el análisis del módulo.

### Admin etapa 2 — implementado (2026-12-12)
- **Report** (`reports`): `reporterId` (FK `users`, cascade), `targetType` (POST|COMMENT|USER|MESSAGE), `targetId` y `targetOwnerId` en frío, `reason` (SPAM|INAPPROPRIATE|PLAGIARISM|HARASSMENT|OTHER), `details?`, `status` (OPEN|DISMISSED|ACTIONED), `snapshot` (JSON: copia del contenido al reportar; en chat es la única copia), `action?`, `resolutionNote?`, `resolvedById?`, `resolvedAt?`. Único `(reporterId, targetType, targetId)` = un reporte por persona y objetivo. *Por qué:* la cola debe sobrevivir a que el contenido cambie o se borre.
- **SupportGrant** (`support_grants`): `supportUserId`, `scope` (hoy solo `REPORTS`), `grantedById`, `expiresAt`, `revokedAt?`. Sin FKs (auditoría histórica). Los chats nunca son delegables.
- **SupportTicket / SupportTicketMessage** (`support_tickets`, `support_ticket_messages`): `status` OPEN|ANSWERED|CLOSED, `category`, `lastMessageAt`; el mensaje lleva `isStaff` (el usuario no ve quién del staff respondió).
- `hiddenAt`/`hiddenReason` en `Post`, `Comment` y `Message`: moderación no destructiva y reversible.
- `User.bannedAt`, `teardownAt` (baja + 30 días, reversible hasta entonces) y `teardownDoneAt`; el desmonte borra publicaciones, comentarios, interacciones, seguimientos, biblioteca y S3, vacía mensajes y anonimiza la fila.
- `NotificationType` + `REPORT_UPDATE, CONTENT_HIDDEN, MODERATION_WARNING, TICKET_REPLY, TICKET_CLOSED`; `NotificationItem.refId` (reporte o ticket); actor de sistema `00000000-0000-0000-0000-000000000000`.
- `AdminAuditAction` + `REPORT_RESOLVED, CONTENT_HIDDEN, CONTENT_UNHIDDEN, USER_WARNED, USER_BANNED, USER_UNBANNED, USER_TEARDOWN, SUPPORT_GRANT_CREATED, SUPPORT_GRANT_REVOKED, TICKET_REPLIED, TICKET_CLOSED, TICKET_REOPENED`.

### Fase 12 — Futuro (diseñar al llegar)
- Órdenes/pagos del market (proveedor detrás de interfaz, ver `ARCHITECTURE.md`).
- Validación de cédula y rol profesor contra bases de datos de la Universidad de Antioquia.

---

## Cierre del flujo de usuario (2026-12-12) — **implementado**

- **`Post.visibility`** (`PUBLIC` default | `FOLLOWERS` | `GROUP`): quién puede ver una **nota**. `FOLLOWERS` = follow mutuo con el autor; `GROUP` = las filas de **`PostAudience`** `(postId, userId)` (follows mutuos del autor al guardar, ≤ 50, cascada con post y usuario). Las publicaciones `MEDIA` son siempre `PUBLIC`. Se suma a la regla de cuenta (perfil privado = mutuo). Por qué en `Post` y no aparte: se filtra en cada consulta de contenido.
- **`Post.deletedAt`** / **`Folder.deletedAt`**: papelera. No nulo = borrado (soft delete); una carpeta lleva a todo su subárbol con **el mismo instante** (restaurar devuelve solo lo que tenga ese instante; lo que ya estaba en la papelera conserva su propio plazo). Un job purga pasados `TRASH_RETENTION_DAYS` (30). Los archivos de una carpeta en papelera quedan inalcanzables (`findOwnedByUser` ignora carpetas en papelera). Nombres de carpeta: único entre **vivas** con índices parciales (`folders_userId_parentId_name_live_key`, `folders_userId_name_root_live_key`); no hay `@@unique` en el schema (Prisma no modela parciales). Comentarios y archivos sueltos de biblioteca **no** pasan por papelera.
- **`AccountStatus.CLOSED`** + **`User.deletionScheduledAt`**: cierre pedido por el usuario. Oculta de inmediato; iniciar sesión antes de la fecha reactiva (vuelve a `ACTIVE`, fecha nula); el job diario borra archivos S3 `users/{id}/` y la fila (cascada) y emite `user.deleted`. Correo/username/cédula siguen reservados durante la gracia.
- Sin migración de datos: las filas existentes quedan `PUBLIC` y sin `deletedAt`; `fileAssetId` de imágenes de nota ya existía en las columnas y solo se expone en la API.

## Registro de cambios del modelo

| Fecha | Cambio | Motivo |
| --- | --- | --- |
| 2026-12-13 | Feed v2: tablas `user_affinities` y `user_tag_affinities` (PK compuesta, cascade) con backfill SQL (migración `add_ranking_affinity`) | Fase 5: afinidad por interacciones y follows para el ranking del home, explore y búsqueda |
| 2026-12-12 | Cierre del flujo de usuario: `PostVisibility` + `Post.visibility`/`deletedAt`, `PostAudience`, `Folder.deletedAt` (únicos de nombre pasan a índices parciales `WHERE deletedAt IS NULL`), `AccountStatus.CLOSED` + `User.deletionScheduledAt` (migración `flow_privacy_trash_closure`) | Privacidad por nota, papelera de 30 días y cierre de cuenta con gracia |
| 2026-12-12 | Chat v1: `Conversation`, `ConversationParticipant`, `Message`, enum `ConversationStatus`, `AdminAuditAction.CHAT_VIEWED` (migración `add_chat`) | Fase 6, mensajes directos |
| 2026-08-31 | Documento creado con el modelo actual (User, Folder, FileAsset) y el objetivo | Punto de partida de la documentación del proyecto |
| 2026-08-31 | Modelo objetivo ampliado: `isPublic` (privado por defecto), `Follow` con favoritos, ajustes de feed (layout/columnas/espaciado), likes con lista visible al dueño, `Notification` sin FKs (extraíble), fases renumeradas | Decisiones del dueño del producto (ver `PRODUCT.md`) |
| 2026-08-31 | `tags` en Post; nueva Fase 5 con `UserAffinity` y `UserTagAffinity` (módulo `ranking`); fases posteriores renumeradas (+1) | Decisión del dueño: ranking personalizado por interacciones |
| 2026-08-31 | Fase 0 implementada: `User` gana `cedula`, `username`, `role`, `bio`, `avatarKey`, `isPublic`; nuevo enum `Role`; migración `20260831000000_extend_user_identity_roles` | Cierre de la Fase 0 del `ROADMAP.md` |
| 2026-09-01 | Fase 1 implementada: `Folder` gana `parentId` (sub-carpetas, unicidad por hermanos + índice parcial para la raíz); `FileType` gana `AUDIO`; migración `20260901000000_add_subfolders_and_audio` | Cierre de la Fase 1 del `ROADMAP.md` |
| 2026-12-12 | `User.searchText` + índice trigram (migración `20261212120000_add_user_search`) | Fase 9: búsqueda de cuentas sin acentos ni mayúsculas, por prefijo y por contenido |
| 2026-12-12 | `User.usernameChangedAt` (migración `20261212060000_add_username_changed_at`) | Decisión de Juan: username cambiable cada 15 días |
| 2026-09-01 | Fase 2 implementada: `Post` (tags con índice GIN, `position`), `PostMedia` (`Restrict` sobre `FileAsset`, `width`/`height` declarados por el cliente) y ajustes de feed en `User` (`feedLayout`/`feedColumns`/`feedGap`); migración `20260901120000_add_posts_and_feed_settings` | Cierre de la Fase 2 del `ROADMAP.md` |
| 2026-09-02 | `FileAsset` gana `width`/`height` (opcionales, declaradas por el cliente al confirmar); las publicaciones las heredan y `PostMedia.width/height` queda como override; migración `20260902000000_add_file_asset_dimensions` | Decisión del dueño: medir al subir a la biblioteca para que web y app pinten igual el mismo archivo |
| 2026-09-02 | Fase 3: `Follow` (con `isFavorite`, único por par y cascade a `User`); migración `20260902100000_add_follows` | Grafo social, favoritos y la regla de visibilidad por follow mutuo |
| 2026-12-04 | Etapa 1 del admin: `Role` sin `TEACHER`; enums `AccountType`, `AccountStatus`, `VerificationSource`, `AdminAuditAction`; en `User` `accountType`, `requestedAccountType`, `accountTypeRequestedAt`, `status`, `suspendedUntil`, `statusReason`, `tokenVersion`, `lastSeenAt`; tablas `verifications` y `admin_audit_logs` | Decisiones del dueño: roles de plataforma separados de los tipos de usuario, suspensión, verificado por periodos, auditoría |
| 2026-12-04 | `User.emailVerifiedAt`; tabla `EmailCode` + enum `EmailCodePurpose`; migración `add_email_verification_codes` | Decisión del dueño: verificar el correo con código para poder entrar, y recuperar contraseña |
| 2026-12-12 | Admin etapa 2: `reports`, `support_grants`, `support_tickets(+_messages)`, `hiddenAt` en posts/comments/messages, baja con desmonte en `users`, tipos de notificación de sistema | Moderación y soporte |
