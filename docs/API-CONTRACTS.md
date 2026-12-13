# Micelio — Contratos de API

Formas **exactas** de peticiones y respuestas para que los agentes (back, web y app) no tengan
que inferir nada. Ante cualquier duda de forma, **este documento manda**; si al implementar hay
una razón fuerte para desviarse, se actualiza aquí en la misma tarea y se anota en
`PROCESSES.md`. Los endpoints ya existentes (auth, folders, files) conservan su forma actual;
esto especifica lo nuevo.

**Relación con `docs/openapi.json`:** las formas de petición/respuesta descritas aquí también se
generan como OpenAPI real vía `npm run api:export` (decoradores Swagger en los DTOs), y de ahí
`micelio-front-end`/`micelio-app` generan sus tipos TypeScript (`npm run sync:api`) — ver
"Exportación del contrato" en `PROCESSES.md`. Este documento sigue mandando para lo que OpenAPI
no puede expresar: reglas de negocio, el algoritmo del feed, pesos de afinidad, decisiones de
ambigüedad. Si cambias una forma aquí, el DTO decorado correspondiente debe cambiar en el mismo
commit — de lo contrario el contrato exportado queda desincronizado de esta prosa.

## Convenciones generales (obligatorias)

- **Envelope de éxito** (lo aplica `TransformInterceptor`, no lo construyas a mano):
  `{ "success": true, "data": <payload> }`. Todo lo especificado abajo es el contenido de
  `data`.
- **Envelope de error** (lo aplica `HttpExceptionFilter`):
  `{ "success": false, "statusCode": 404, "path": "/api/...", "timestamp": ISO, "message": string | string[], "code"?: string, "details"?: object }`.
  `code` y `details` (desde 2026-12-04) aparecen solo cuando el cliente necesita distinguir
  errores del mismo status sin parsear `message`. Códigos actuales: `ACCOUNT_SUSPENDED`
  (`details: { until, reason }`), `ACCOUNT_BANNED` (`details: { reason }`), `EMAIL_NOT_VERIFIED`
  (flujo de cuenta).
- **Nombres** en `camelCase`; fechas en **ISO 8601 UTC** (`2026-08-31T12:00:00.000Z`); ids
  `uuid` string.
- **Paginación por cursor** en toda lista potencialmente larga:
  petición `?cursor=<opaco>&limit=<n>` (default 20, máx 50); respuesta
  `{ "items": [...], "nextCursor": string | null }`. `nextCursor: null` = no hay más. El cursor
  es opaco para el cliente (base64 de JSON interno); el cliente solo lo reenvía.
- **URLs de medios**: siempre firmadas y con expiración (`url` + `expiresAt`); el cliente no
  construye URLs de S3. Son **estables por ventana** (misma key → misma URL durante TTL/2) y
  `expiresAt` queda siempre ≥ TTL/2 en el futuro; el cliente puede cachear la imagen por URL.
  Detalle y configuración del bucket en `docs/STORAGE.md`.

## Formas de recursos

### UserPublic — lo que cualquiera puede ver de un usuario
```json
{
  "id": "uuid", "username": "string", "name": "string",
  "avatarUrl": "string|null", "bannerUrl": "string|null", "isPublic": true,
  "accountType": "STUDENT|TEACHER|DIRECTIVE|COLLECTIVE|INSTITUTION|COMMUNITY|null",
  "isVerified": false,
  "postsCount": 0, "notesCount": 0,
  "followersCount": 0, "followingCount": 0,
  "viewerFollows": false, "followsViewer": false
}
```
`bannerUrl` (Fase 4.5) es la portada de la cabecera del perfil: URL firmada como `avatarUrl`,
`null` si el usuario no subió ninguna (el cliente pinta entonces su superficie de fondo, no una
imagen de relleno). `postsCount` (Fase 4.5) cuenta las publicaciones con `kind: MEDIA` y
`notesCount` (Fase 4.6) las de `kind: NOTE`; ambos son **siempre visibles**, incluso en la vista
limitada de un perfil privado — igual que los contadores del grafo, dicen *cuánto* hay sin
revelar *qué* hay. `accountType` e `isVerified` (etapa 1 del admin) también son siempre
visibles: son la identidad pública del perfil. `accountType` es la etiqueta (estudiante,
profesor…) y decide el color del check; `isVerified` dice si el check se pinta. Un tipo que
espera aprobación **no** aparece aquí hasta aprobarse.
Si el perfil es **privado sin follow mutuo** con el viewer, esto es TODO lo que se devuelve
(sin bio, sin posts, sin feed settings). Con acceso (público, o mutuo, o es el propio) se
agrega:
```json
{ "bio": "string|null",
  "feedSettings": { "layout": "GRID|MASONRY", "columns": 1, "gap": 2 } }
```
`gap` es el índice 0–5 en la escala de espaciado del design system, no píxeles.

### Perfil público — `GET /api/users/:username` (**autenticación opcional**)
Única ruta de la API que responde **con o sin sesión** (decisión #10 de `PRODUCT.md`: los
perfiles se comparten por link). Reglas exactas:

| Petición | Respuesta |
| --- | --- |
| Sin cabecera `Authorization`, perfil `isPublic: true` | `UserPublic` completo (con `bio`) |
| Sin cabecera `Authorization`, perfil privado | `UserPublic` limitado (sin `bio`) |
| Con `Authorization` válido | Como arriba, y además el dueño ve su propio perfil completo aunque sea privado |
| Con `Authorization` **inválido o expirado** | `401` — **no** se degrada a anónimo, para que el cliente dispare su refresco |
| Username inexistente | `404` (con o sin sesión) |

La `cedula` no se devuelve nunca, en ninguna de las variantes.

### Me — `GET /api/users/me` (solo el propio)
`UserPublic` completo + `{ "email": "string", "role": "USER|ADMIN|SUPPORT",
"requestedAccountType": "TEACHER|DIRECTIVE|INSTITUTION|null", "usernameChangeAvailableAt": "ISO|null" }`.
`usernameChangeAvailableAt` = desde cuándo se puede volver a cambiar el username (`null` = ya se
puede). `role` es el rol de
**plataforma** (permisos); el tipo de usuario es `accountType`. `requestedAccountType` es la
solicitud pendiente de aprobación, para que el cliente muestre "en revisión".

### Cambiar username — `PATCH /api/users/me/username` (2026-12-12)
Body `{ "username": "string" }` (mismo formato que el registro, `^[a-z0-9_.]{3,30}$`; se recorta y
pasa a minúsculas) → `200 Me`. Una vez cada **15 días**; el primer cambio tras el registro
siempre se permite y mandar el mismo username no cuenta. Errores: `403` con
`code: "USERNAME_CHANGE_COOLDOWN"` y `availableAt` (ISO) si aún no pasaron los 15 días; `409`
con `code: "USERNAME_TAKEN"`. El viejo queda libre al instante; los links `/u/<viejo>` dejan de
funcionar (sin redirección).

### Elegir tipo de usuario — `PATCH /api/users/me/account-type` (etapa 1 del admin)
Body `{ "accountType": AccountType | null }` → `200 Me`. `STUDENT`, `COLLECTIVE` y `COMMUNITY` se
aplican al instante (y anulan cualquier solicitud pendiente). `TEACHER`, `DIRECTIVE` e
`INSTITUTION` **no** cambian `accountType`: quedan en `requestedAccountType` hasta que un ADMIN
apruebe o rechace. Volver a elegir el tipo que ya se tiene no abre solicitud. `null` quita el
tipo y la solicitud.
La **cédula nunca se devuelve** en ninguna respuesta, ni siquiera en `me`.

### Post
```json
{
  "id": "uuid", "kind": "MEDIA|NOTE", "author": UserPublic, "description": "string|null",
  "tags": ["string"], "position": 0, "createdAt": ISO,
  "media": [ { "id": "uuid", "order": 0, "type": "IMAGE|VIDEO|AUDIO|TEXT",
               "url": "string", "expiresAt": ISO, "width": 0, "height": 0 } ],
  "viewerHasLiked": false, "viewerHasSaved": false,
  "likeCount": 0, "commentCount": 0
}
```
`kind` (Fase 4.6) distingue una publicación de medios de una **nota**. En `kind: "MEDIA"` la
forma es exactamente la de arriba. En `kind: "NOTE"` se **omiten** `media` y `position`, y se
agregan los campos de "Notas — Fase 4.6". Un cliente que no conozca las notas debe ignorar los
`Post` con `kind` desconocido en vez de romperse.
`likeCount` **solo** se incluye cuando el viewer es el autor; para cualquier otro viewer el
campo **se omite** (no se manda en 0 — se omite). `width`/`height` son necesarios para el
masonry de los clientes: salen del **archivo de biblioteca** (se declaran al subirlo, ver
"Subida directa a S3"), y lo que el cliente mande al publicar los **pisa**. Se devuelven como
`number | null` — nulos en audio, texto y en archivos subidos antes de que existiera el campo.
Cada medio trae además su `url` firmada y el `expiresAt` correspondiente.

**Etiquetas (`tags`):** al crear/editar un post el cliente manda `tags: string[]` explícitas y
el servidor además extrae todo token `#palabra` de la descripción y lo fusiona. Normalización
servidor: minúsculas, sin `#`, trim, solo `[a-z0-9_áéíóúñü-]`, máx 30 caracteres por etiqueta;
se eliminan vacías y duplicadas. Si tras normalizar quedan más de **10**, responde `400`. Las
etiquetas alimentan la búsqueda y la afinidad por temas (ver "Afinidad y ranking").

### Comment
```json
{ "id": "uuid", "author": UserPublic, "body": "string",
  "parentId": "uuid|null", "replyCount": 0, "createdAt": ISO }
```
Comentarios **anidados** (decisión #12 de `PRODUCT.md`). `parentId: null` = comentario raíz;
`replyCount` solo se incluye en los raíz. El listado del post devuelve los raíz paginados; las
respuestas de un hilo se piden aparte. La profundidad se limita a **un nivel**: responder a una
respuesta cuelga del mismo raíz (`parentId` del padre), como en Instagram — evita hilos
infinitos sin perder la conversación.

### Notification
```json
{ "id": "uuid", "type": "MESSAGE|COMMENT|LIKE|POST|FOLLOW",
  "actor": { "id": "uuid", "username": "string", "avatarUrl": "string|null" },
  "payload": { }, "readAt": "ISO|null", "createdAt": ISO }
```
`payload` lleva lo necesario para navegar (p. ej. `{ "postId": "..." }`), denormalizado.

### MarketItem
```json
{ "id": "uuid", "seller": UserPublic, "title": "string", "description": "string",
  "category": "SERVICE|ARTWORK|EVENT|RESOURCE", "price": "string|null",
  "currency": "COP|null", "active": true,
  "media": [ { "url": "string", "expiresAt": ISO } ], "createdAt": ISO }
```
`price` es string decimal (evita flotantes); `currency` ISO 4217, default `COP`.

### Conversation y Message
```json
{ "id": "uuid", "participants": [UserPublic],
  "lastMessage": Message|null, "unreadCount": 0, "updatedAt": ISO }

{ "id": "uuid", "conversationId": "uuid", "senderId": "uuid",
  "type": "TEXT|IMAGE|VIDEO|AUDIO", "body": "string|null",
  "attachment": { "url": "string", "expiresAt": ISO, "mimeType": "string" } | null,
  "sharedPost": Post|null, "createdAt": ISO }
```

## Endpoints con contrato fino

### Publicaciones — Fase 2

Todas exigen sesión (`@Roles(...ALL_ROLES)`); la única ruta con autenticación opcional de la API
sigue siendo `GET /api/users/:username`.

| Endpoint | Body | Respuesta |
| --- | --- | --- |
| `POST /api/posts` | `{ description?, tags?, media: [{ fileAssetId, width?, height? }] }` | `Post` |
| `GET /api/posts/:id` | — | `Post` |
| `GET /api/users/:username/posts?cursor=&limit=` | — | paginado estándar de `Post` |
| `PATCH /api/posts/:id` | `{ description?, tags?, media? }` | `Post` |
| `DELETE /api/posts/:id` | — | `204` |

- **`width`/`height` en `media` son opcionales y son un override**: por defecto las dimensiones
  salen del archivo de biblioteca; mandarlas solo tiene sentido si el cliente presenta ese medio
  con otra relación de aspecto.
- **`media` es el orden**: el índice en el arreglo se persiste como `order` y es el orden del
  carrusel. Entre 1 y 10 medios; todos deben ser archivos **de la biblioteca del autor**
  (`404`/`403` si no) y ninguno puede repetirse en la misma publicación (`400`).
- **`PATCH` es parcial**, pero `media` presente **reemplaza la lista completa** (no hay deltas),
  igual que `orderedIds` en el reordenamiento. Si cambia `description`, las etiquetas se
  recalculan aunque no venga `tags`.
- **Orden del feed propio**: `position` ascendente, desempate `id` ascendente. Una publicación
  nueva entra **primera** (`position: 0`) y las demás bajan un puesto; el autor reordena cuando
  quiera con `PATCH /api/posts/reorder`.
- **Visibilidad (Fase 2)**: el autor siempre; los demás solo si el perfil es público, y si no
  `403` (`GET /api/posts/:id` y `GET /api/users/:username/posts`). El follow mutuo entra en la
  Fase 3 sin cambiar estas formas.
- `description` admite hasta 2200 caracteres.

### Reordenar el feed propio — `PATCH /api/posts/reorder`
Body: `{ "orderedIds": ["uuid", ...] }` — la lista **completa** de ids de posts del usuario en
el nuevo orden (no deltas). El servidor valida que el conjunto coincida exactamente con los
posts del usuario (si no, `400`) y persiste `position` = índice en el array. Respuesta:
`{ "reordered": true }`. *Por qué lista completa:* elimina toda ambigüedad de movimientos
concurrentes y hace el optimistic update trivial en los clientes.

### Ajustes de feed — `PATCH /api/users/me`
Acepta parcial: `{ "feedSettings": { "layout"?, "columns"?, "gap"? } }` además de
`name?, bio?, isPublic?`. Validación: `columns` entero 1–6; `gap` entero 0–5;
`layout` ∈ {GRID, MASONRY}. Avatar aparte: ver "Subida directa a S3" abajo.

### Notas — Fase 4.6

Una nota es un `Post` con `kind: "NOTE"`: **mismos** endpoints de like, guardado, comentarios y
compartir, misma presencia en `GET /api/feed` y en la búsqueda. Solo cambia el cuerpo.

Forma de un `Post` con `kind: "NOTE"` (reemplaza `media`/`position` de la forma base):
```json
{ "kind": "NOTE", "title": "string", "excerpt": "string",
  "cover": { "url": "string", "expiresAt": ISO, "width": 0, "height": 0 } | null,
  "blocks": [ { "position": 0, "type": "PARAGRAPH|HEADING|QUOTE|IMAGE",
                "text": "string|null", "caption": "string|null",
                "image": { "url": "string", "expiresAt": ISO, "width": 0, "height": 0 } | null } ] }
```

| Endpoint | Body | Respuesta |
| --- | --- | --- |
| `POST /api/posts/notes` | `{ title, tags?, coverFileAssetId?, blocks: [...] }` | `Post` (`kind: NOTE`) |
| `PATCH /api/posts/notes/:id` | mismo body, parcial | `Post` (`kind: NOTE`) |
| `GET /api/users/:username/notes?cursor=&limit=` | — | paginado estándar de `Post` (`kind: NOTE`) |

- `GET /api/posts/:id` y `DELETE /api/posts/:id` sirven para ambos `kind` sin cambios: una nota
  **es** un post. Los endpoints de creación/edición sí son propios porque el cuerpo es otro; un
  `PATCH /api/posts/:id` con `media` sobre una nota responde `400`.
- **`blocks` es el orden**: el índice en el arreglo se persiste como `position`. Entre 1 y 100
  bloques. Reglas por tipo:
  - `PARAGRAPH` / `QUOTE`: `text` obligatorio, máx 5000 caracteres; `fileAssetId` prohibido.
  - `HEADING`: `text` obligatorio, máx 140 caracteres.
  - `IMAGE`: `fileAssetId` obligatorio y `text` prohibido; `caption` opcional (máx 280). El
    archivo debe ser de la **biblioteca del autor** y de tipo `IMAGE` (`404`/`403`/`400`).
- `title` obligatorio, 1–140 caracteres. `tags` con la **misma** normalización de las
  publicaciones (máx 10; los `#hashtags` del `title` y de los bloques de texto también cuentan).
- `excerpt` lo **deriva el servidor**, no lo manda el cliente: los primeros 200 caracteres del
  primer bloque `PARAGRAPH`, cortados en palabra completa. Es lo que pintan la tarjeta del home,
  el tab Notas y la búsqueda. *Por qué en el servidor:* dos clientes cortando texto por su cuenta
  producen dos resúmenes distintos de la misma nota.
- `coverFileAssetId` opcional; si falta, `cover` es `null` y la tarjeta usa la primera imagen de
  `blocks`, y si tampoco hay, una tarjeta solo de texto. Nunca una imagen de relleno.
- **`PATCH` es parcial**, pero `blocks` presente **reemplaza la lista completa** (no hay deltas),
  igual que `media` en publicaciones y que `orderedIds` en el reordenamiento.
- **`PATCH /api/posts/reorder` rechaza notas**: el orden curado del feed propio es de las
  publicaciones `MEDIA`. Si `orderedIds` trae el id de una nota, `400`. Las notas se listan
  siempre por `createdAt` descendente, desempate `id` descendente.
- **Visibilidad**: exactamente la misma regla que las publicaciones (autor siempre; los demás
  solo si el perfil es público o hay follow mutuo). No hay reglas de privacidad propias de notas.
- **Home feed**: `GET /api/feed` incluye notas mezcladas con publicaciones, con el mismo
  algoritmo y el mismo cursor — para el algoritmo una nota es un post más, con su `createdAt` y
  su autor. Los clientes ya deduplican por `id`, así que la respuesta no cambia de forma.

### Subida directa a S3 (Fase 0.5) — biblioteca y avatar; banner (Fase 4.5)
Los binarios **nunca** pasan por el backend: el cliente sube directo a S3 con una URL firmada
de escritura; el backend solo entrega la URL y confirma después de que el objeto ya existe en
el bucket. Patrón idéntico en ambos recursos, dos pasos:

1. **Presign** — el cliente declara los metadatos, nunca sube bytes todavía.
   - Biblioteca: `POST /api/folders/:folderId/files/presign`
     body `{ "originalName": "string", "mimeType": "string", "size": number }` →
     `{ "key": "string", "uploadUrl": "string", "expiresIn": number }`.
   - **Sin carpeta** (2026-12-12, para publicar directo): `POST /api/files/presign` y
     `POST /api/files/confirm`, mismos bodies y respuestas; key `users/{id}/uploads/…` y el
     `File` resultante trae `folderId: null`. Sus `id` sirven igual en `POST /api/posts`.
   - Avatar: `POST /api/users/me/avatar/presign` body `{ "mimeType": "string", "size": number }`
     → misma forma de respuesta.
   - Banner (Fase 4.5): `POST /api/users/me/banner/presign`, **mismo body y misma respuesta que
     el avatar**; mismos mimeTypes (JPEG/PNG/WEBP) y su propio tope `UPLOAD_MAX_BANNER_MB`
     (10 MB por defecto — pesa más que un avatar porque es una imagen ancha).
   - Valida propiedad de la carpeta (biblioteca), mimeType permitido y el tamaño declarado
     contra el tope configurado del tipo (`UPLOAD_MAX_*_MB`; en avatar además solo
     JPEG/PNG/WEBP, con su propio `UPLOAD_MAX_AVATAR_MB`), y genera la `key` (mismo prefijo que
     siempre bajo el usuario: `users/{userId}/folders/{folderId}/{uuid}.ext` y
     `users/{userId}/profile/{avatar|banner}/{uuid}.ext`; esquema en `docs/STORAGE.md`).
2. **Upload** — el cliente hace `PUT <uploadUrl>` con el binario y el header
   `Content-Type` **exactamente igual** al `mimeType` declarado (la URL está firmada para ese
   content-type; si no coincide, S3 responde `403`). Este PUT va directo al bucket, sin pasar
   por `/api`.
3. **Confirm** — solo después de que el PUT anterior responda `200`.
   - Biblioteca: `POST /api/folders/:folderId/files/confirm`
     body `{ "key", "originalName", "mimeType", "size", "width"?, "height"? }` → `FileAsset`
     (`{ id, folderId, originalName, mimeType, type, size, width, height, url, createdAt }`).
     **`width`/`height` son opcionales** y en píxeles: el cliente los mide antes de confirmar
     (imagen y video), el servidor no puede —el binario no pasa por él— y las publicaciones los
     heredan para el masonry. Si faltan, quedan `null` y ese medio se dibuja cuadrado: un fallo
     midiendo nunca debe impedir una subida.
   - Avatar: `PATCH /api/users/me/avatar` body `{ "key": "string" }` → `Me` (sin cambios de
     forma).
   - Banner (Fase 4.5): `PATCH /api/users/me/banner` body `{ "key": "string" }` → `Me`. Para
     **quitar** la portada: `DELETE /api/users/me/banner` → `Me` con `bannerUrl: null` (el
     avatar no tiene equivalente porque siempre hay un avatar por defecto en la UI; una portada
     vacía sí es un estado válido y querido).
   - El backend verifica con `HeadObject` que el objeto **ya existe** en S3 antes de crear el
     registro (`404` si no); también verifica que la `key` tenga el prefijo esperado del dueño
     (`403` si no) — evita que un cliente registre metadatos de un archivo que nunca subió o de
     una key ajena.
   - **El tamaño real manda.** La URL prefirmada no impone tamaño, así que el `size` del paso 1
     es solo una promesa del cliente: el backend vuelve a validar el `ContentLength` que
     devuelve `HeadObject` contra el tope del tipo, **persiste ese** en `FileAsset.size` y, si
     se pasó, borra el objeto del bucket y responde `413`. Un cliente que declare 1 byte y suba
     500 MB no consigue nada. El `size` que el cliente envía en el confirm se ignora.

**Requisito de infraestructura (fuera de este repo):** el bucket S3 debe tener una política CORS
que permita `PUT` (y el header `Content-Type`) desde los orígenes de la web y la app; sin eso,
el navegador bloquea el paso 2 aunque el backend esté bien. No hay bandera de entorno para esto
en el backend — se configura directamente en el bucket.

### Límites de subida
Solo por **peso**, nunca por duración (decisión #11 de `PRODUCT.md`). Los topes viven en
variables de entorno (`UPLOAD_MAX_IMAGE_MB`, `UPLOAD_MAX_VIDEO_MB`, `UPLOAD_MAX_AUDIO_MB`,
`UPLOAD_MAX_TEXT_MB`, `UPLOAD_MAX_AVATAR_MB`, `UPLOAD_MAX_BANNER_MB`), así que el cliente **no debe hardcodearlos**: si
excede, la API responde `413` con el mensaje exacto y el límite vigente en MB
(p. ej. `El archivo supera el tamaño máximo permitido para imagen (15 MB)`).

Tipos aceptados en la biblioteca (`FileType` se deriva del `mimeType`, el cliente no lo envía):

| Tipo | mimeTypes | Tope por defecto |
| --- | --- | --- |
| `IMAGE` | `image/jpeg`, `image/png`, `image/gif`, `image/webp`, `image/heic` | 15 MB |
| `VIDEO` | `video/mp4`, `video/quicktime`, `video/webm`, `video/x-matroska` | 250 MB |
| `AUDIO` | `audio/mpeg`, `audio/mp4`, `audio/aac`, `audio/wav`, `audio/x-wav`, `audio/ogg`, `audio/webm`, `audio/flac` | 50 MB |
| `TEXT` | `text/plain`, `text/markdown`, `text/csv` | 5 MB |

El avatar acepta solo `image/jpeg`, `image/png`, `image/webp` (5 MB por defecto); el banner los
mismos tres (10 MB por defecto).

### Carpetas y sub-carpetas — Fase 1
La biblioteca es un **árbol**: una carpeta puede colgar de otra (`parentId`). Se navega nivel a
nivel, nunca trayendo el árbol entero.

```
Folder = { "id": "uuid", "name": "string", "userId": "uuid", "parentId": "uuid|null",
           "createdAt": ISO, "updatedAt": ISO,
           "_count": { "files": 0, "children": 0 } }
```

- `GET /api/folders` → carpetas **raíz** (`parentId: null`).
- `GET /api/folders?parentId=<uuid>` → hijas directas de esa carpeta. `404`/`403` si la carpeta
  no existe o no es del viewer.
- `GET /api/folders/:id` → el `Folder` + `"path"`: el breadcrumb desde la raíz hasta ella,
  **ella incluida**, como `[{ "id", "name" }]`. Es lo que las vistas de detalle usan para
  dibujar la ruta y navegar hacia arriba.
- `POST /api/folders` body `{ "name": "string", "parentId": "uuid|null (opcional)" }` → `Folder`.
  Sin `parentId` (o `null`) crea en la raíz.
- `PATCH /api/folders/:id` body `{ "name?": "string", "parentId?": "uuid|null" }` → `Folder`.
  Renombra y/o mueve. **Omitir `parentId` no mueve la carpeta; `parentId: null` la manda a la
  raíz** — son cosas distintas, no las confundas al construir el body.
- `DELETE /api/folders/:id` → `204`. Cascada: se lleva las sub-carpetas y los archivos del
  subárbol.

Errores propios del árbol:

| Caso | Código | Mensaje |
| --- | --- | --- |
| Nombre repetido entre hermanos | `409` | `Ya tienes una carpeta con ese nombre` (raíz) / `…una sub-carpeta con ese nombre en esta carpeta` |
| Carpeta como su propia madre | `400` | `Una carpeta no puede ser su propia carpeta madre` |
| Mover una carpeta dentro de su descendencia | `400` | `No puedes mover una carpeta dentro de una de sus sub-carpetas` |

El nombre es único **entre hermanos**, no globalmente: `Obra` puede existir en la raíz y también
dentro de otra carpeta.

### Likes — Fase 4
- `POST /api/posts/:id/like` → `{ "liked": true }` (idempotente; repetir no duplica).
- `DELETE /api/posts/:id/like` → `{ "liked": false }` (idempotente).
- `GET /api/posts/:id/likes` → **403 si el viewer no es el autor**. Si lo es:
  `{ "total": 0, "items": [ { "user": UserPublic, "likedAt": ISO } ], "nextCursor": ... }`
  ordenado por `likedAt` desc.

### Guardados — Fase 4
- `POST /api/posts/:id/save` → `{ "saved": true }` (idempotente; repetir no duplica). Emite
  `post.saved` **solo** al crear la fila (reintento del cliente no debe reafirmar afinidad dos
  veces — mismo criterio que `user.followed`).
- `DELETE /api/posts/:id/save` → `{ "saved": false }` (idempotente). Emite `post.unsaved` **solo**
  si existía.
- `GET /api/me/saved` → paginado estándar de `{ "post": Post, "savedAt": ISO }`, orden `savedAt`
  desc.
- `403` si el post no es visible para el viewer (misma regla que `GET /api/posts/:id`); `404` si
  el post no existe.

### Comentarios — Fase 4
- `POST /api/posts/:id/comments` → body `{ "body": "string", "parentId"?: "uuid" }` → `Comment`.
  Emite `comment.created`. Si `parentId` apunta a una respuesta (no a un comentario raíz), el
  servidor lo cuelga del mismo raíz (usa el `parentId` del padre, no el de la respuesta) — la
  profundidad nunca pasa de un nivel (decisión #12 de `PRODUCT.md`, ver forma de `Comment`
  arriba).
- `GET /api/posts/:id/comments` → paginado estándar de comentarios **raíz** (`parentId: null`)
  del post, orden `createdAt` asc.
- `GET /api/comments/:id/replies` → paginado estándar de las respuestas de un comentario raíz,
  orden `createdAt` asc. `404` si `:id` no existe o no es un comentario raíz.
- `PATCH /api/comments/:id` → body `{ "body": "string" }` → `Comment` actualizado. Solo el
  autor; `403` si no lo es.
- `DELETE /api/comments/:id` → `204`. Solo el autor del comentario. Si es raíz, la base borra
  en cascada sus respuestas (`onDelete: Cascade` en `DATA-MODEL.md`, no hay que hacerlo a mano).
  Sin evento propio — solo `comment.created` alimenta afinidad (Fase 5).
- `403` en cualquiera de las anteriores si el post no es visible para el viewer (misma regla que
  `GET /api/posts/:id`); `404` si el post no existe.

### Follows — Fase 3
- `POST /api/users/:username/follow` → `{ "following": true, "isFavorite": false }`.
- `DELETE /api/users/:username/follow` → `{ "following": false }`.
- `PATCH /api/users/:username/follow` body `{ "isFavorite": bool }` → estado resultante.
- `GET /api/me/following` / `GET /api/me/followers` → paginado de
  `{ "user": UserPublic, "isFavorite": bool, "since": ISO }` (en followers no hay
  `isFavorite`).

Detalles de la implementación (2026-09-02), para que los clientes no tengan que descubrirlos:

| Caso | Respuesta |
| --- | --- |
| Seguir a quien ya sigues | `200` con el estado actual — **idempotente**, no duplica ni vuelve a emitir `user.followed` |
| Dejar de seguir a quien no sigues | `200 { "following": false }` — también idempotente |
| Seguirte a ti mismo | `400` `No puedes seguirte a ti mismo` |
| Username inexistente | `404` `Usuario no encontrado` |
| Marcar favorito a quien no sigues | `404` `Solo puedes marcar como favorito a alguien que sigues` |

Los cuatro campos sociales de `UserPublic` (`followersCount`, `followingCount`,
`viewerFollows`, `followsViewer`) dejan de ser `0`/`false` desde esta fase, y la vista extendida
de un perfil privado (con `bio` y `feedSettings`) se abre con **follow mutuo**.

### Cuenta: verificación de correo y contraseñas (etapa 1 del flujo de usuario, 2026-12-04)

Decisión del dueño: **sin correo confirmado no hay sesión**. El correo se confirma con un código
de 6 dígitos que vence a los 15 minutos, admite 5 intentos y no se reenvía antes de 60 s. Las
cuentas que ya existían quedan sin confirmar y lo confirman en su próximo login. El envío lo
hace `MailService` (Brevo; en desarrollo sin `BREVO_API_KEY` el correo se escribe en el log).

| Método y ruta | Auth | Body | Respuesta `data` |
| --- | --- | --- | --- |
| `POST /api/auth/register` | público | igual que antes | `201 { email, verificationRequired: true }` — **ya no devuelve tokens** ni pone cookie; envía el código |
| `POST /api/auth/login` | público | igual que antes | como antes; si la contraseña es correcta pero el correo no está confirmado: `403`, `code: "EMAIL_NOT_VERIFIED"`, y se envía un código (respetando los 60 s) |
| `POST /api/auth/verify-email` | público | `{ email, code }` | `200` + misma respuesta que `login` (cookie, y `refreshToken` en el body con `x-client-type: mobile`). `400` si el código no sirve (mismo mensaje para inexistente, vencido, sin intentos o incorrecto) o si el correo ya estaba confirmado |
| `POST /api/auth/verify-email/resend` | público | `{ email }` | `200 { ok: true }` siempre (no revela si el correo existe) |
| `POST /api/auth/password/forgot` | público | `{ email }` | `200 { ok: true }` siempre; envía un código `PASSWORD_RESET` si la cuenta existe |
| `POST /api/auth/password/reset` | público | `{ email, code, newPassword }` | `200 { ok: true }`; también confirma el correo. No inicia sesión: el cliente vuelve al login |
| `POST /api/auth/password/change` | sesión | `{ currentPassword, newPassword }` | `200` + misma respuesta que `login` (tokens nuevos). `400` si `currentPassword` no coincide |

`newPassword`: 8–72 caracteres, igual que el registro. Los endpoints de código llevan
throttling de 10 peticiones por minuto e IP. Cambiar o restablecer la contraseña sube `tokenVersion`: se cierran las
demás sesiones (`password/change` devuelve tokens nuevos para la actual).

### Administración — etapa 1 (`/api/admin`, solo ADMIN)

Todo el bloque es `@Roles(ADMIN)`; la delegación a SUPPORT llega en la etapa 2. Ids de ruta
validados como uuid (`400` si no). **Toda acción que cambia algo** devuelve la ficha actualizada
(`AdminUserDetail`) y deja una fila en la auditoría en la misma petición. El cuerpo de las
acciones admite `reason?` (≤ 500), que va a la auditoría.

`AdminUserListItem` (fila de listado; **incluye `email` y `cedula`**, que nunca salen fuera del
panel):
```json
{ "id": "uuid", "username": "string", "name": "string", "email": "string", "cedula": "string",
  "avatarUrl": "string|null", "role": "USER|ADMIN|SUPPORT",
  "accountType": "AccountType|null", "requestedAccountType": "AccountType|null",
  "accountTypeRequestedAt": "ISO|null",
  "status": "ACTIVE|SUSPENDED|BANNED", "suspendedUntil": "ISO|null", "statusReason": "string|null",
  "isVerified": false, "createdAt": "ISO", "lastSeenAt": "ISO|null" }
```
`status` es el **efectivo**: una suspensión vencida se devuelve como `ACTIVE`.
`AdminUserDetail` = lo anterior + `{ "bio", "isPublic", "verification": { "source",
"startsAt", "expiresAt", "grantedById" } | null, "postsCount", "notesCount", "followersCount",
"followingCount" }`.

| Endpoint | Body / query | Respuesta y reglas |
| --- | --- | --- |
| `GET /admin/users` | `?q=&role=&status=&accountType=&cursor=&limit=` | Página de `AdminUserListItem`, más recientes primero. `q` coincide sin distinguir mayúsculas con nombre, username o correo, y **exacto** con la cédula. `status` filtra por estado efectivo |
| `GET /admin/users/:id` | — | `AdminUserDetail`; `404` si no existe |
| `PATCH /admin/users/:id/role` | `{ role, reason? }` | Cierra las sesiones del usuario. Mismo rol = no-op sin auditoría. `400` sobre uno mismo; `409` si dejaría la plataforma sin ADMIN activo |
| `POST /admin/users/:id/suspend` | `{ until: ISO futuro, reason }` | `200`. Suspende y cierra todas las sesiones. Al llegar `until` la cuenta vuelve sola. `400` si `until` no es futura o sobre uno mismo; `409` si está dada de baja o es el último ADMIN activo |
| `POST /admin/users/:id/reactivate` | `{ reason? }` | `200`. `409` si no hay suspensión vigente |
| `POST /admin/users/:id/verification` | `{ expiresAt: ISO futuro, reason? }` | `200`. Regalo de verificado (`ADMIN_GRANT`); reemplaza el regalo vigente anterior |
| `POST /admin/users/:id/verification/revoke` | `{ reason? }` | `200`. Revoca todo periodo vigente; `404` si no estaba verificado |
| `GET /admin/account-type-requests` | `?cursor=&limit=` | Página de `AdminUserListItem` con solicitud pendiente, la más antigua primero |
| `POST /admin/users/:id/account-type/approve` | `{ reason? }` | `200`. `accountType ← requestedAccountType`; `409` sin solicitud |
| `POST /admin/users/:id/account-type/reject` | `{ reason? }` | `200`. Limpia la solicitud, el tipo actual no cambia; `409` sin solicitud |
| `GET /admin/audit` | `?actorId=&targetId=&action=&cursor=&limit=` | Página de `{ id, actorId, actorUsername, action, targetType, targetId, targetUsername, reason, metadata, createdAt }`, más recientes primero. Los `username` son los actuales (`null` si la cuenta ya no existe) |

**Sesiones y estado de cuenta.** Access y refresh llevan `tv` (`tokenVersion`). Cada petición
autenticada (y cada refresh) compara `tv` con la base: si no coincide → `401` ("La sesión ya no
es válida"), y el cliente debe ir al login. El login de una cuenta suspendida o dada de baja
responde `403` con `code` `ACCOUNT_SUSPENDED`/`ACCOUNT_BANNED` **después** de validar la
contraseña (a quien no la sabe no se le revela el estado). Tokens emitidos antes de este cambio
no traen `tv` y se leen como `0`: nadie queda deslogueado por el despliegue.

### Cierre del flujo de usuario (2026-12-12)
- **Notas — privacidad:** `POST /api/posts/notes` y `PATCH /api/posts/notes/:id` aceptan `visibility` (`PUBLIC` | `FOLLOWERS` | `GROUP`) y `audienceUserIds` (obligatorio ≥1 con `GROUP`, prohibido con otra; deben ser follows mutuos del autor; ≤ 50). En PATCH: pasar a `GROUP` exige `audienceUserIds`; seguir en `GROUP` sin mandarlo conserva la audiencia; salir de `GROUP` la limpia. La respuesta de una nota trae `visibility`; **solo al autor** y en `GROUP`, `audience: UserPublic[]`. Sin acceso a una nota: `404`.
- **`fileAssetId`:** `PostImageResponseDto` (portada y `blocks[].image`) y `PostMediaResponseDto` (`media[]`) incluyen `fileAssetId`: se reenvía tal cual al editar.
- **Papelera:** `GET /api/me/trash` → `{ items: [{ type: POST|NOTE|FOLDER, id, title, thumbnailUrl, deletedAt, purgeAt }], retentionDays }`; `POST /api/me/trash/posts/:id/restore` y `…/folders/:id/restore` → `204`; `DELETE /api/me/trash/posts/:id` y `…/folders/:id` (definitivo) → `204`. `DELETE /api/posts/:id` y `DELETE /api/folders/:id` ahora mandan a la papelera; borrar una carpeta con archivos usados en publicaciones (o en la papelera) → `409`.
- **Cierre de cuenta:** `POST /api/auth/close-account {password}` → `{ scheduledDeletionAt }`. Login reactivando: `AuthResponse.reactivated: true`. Nuevo `code` `ACCOUNT_CLOSED` (`403`, `details.scheduledDeletionAt`). Una cuenta cerrada: perfil `404`, fuera de búsqueda/feed/listas.

### Búsqueda — `GET /api/search?q=&type=&category=&cursor=&limit=`
`type` ∈ {`users`,`posts`,`notes`,`market`} (obligatorio, una a la vez — los clientes usan tabs). *Implementado en la Fase 9: `users`, `posts` y `notes`; `market` llega con la Fase 8. `q` obligatoria de 1 a 60 caracteres, sin distinguir mayúsculas (y sin acentos en `users`; en `posts`/`notes` los acentos cuentan y `%`/`_` actúan como comodín); `#etiqueta` busca solo la etiqueta. Hasta la Fase 5 el orden de `posts`/`notes` es recencia (`createdAt` desc, `id` desc) y el de `users` es relevancia textual (exacto > prefijo > contiene) y luego `followersCount`; el cursor de `users` es de posición y el de las demás es keyset.*
Respuesta: paginado estándar de `UserPublic` | `Post` | `MarketItem` según `type`.
`category` solo aplica con `type=market`. Solo devuelve contenido que pasa la regla de
visibilidad del viewer.

`type=posts` busca en `description` y `tags` de las publicaciones `kind: MEDIA`; `type=notes`
(Fase 4.6) busca en `title`, el texto de los bloques y `tags` de las de `kind: NOTE`, y devuelve
`Post` con esa forma. *Por qué dos tipos y no uno solo:* el usuario que busca una columna de
opinión y el que busca una imagen no buscan lo mismo, y los clientes ya presentan los resultados
en tabs; mezclarlos obligaría a rankear dos formas de contenido incomparables en una sola lista.

### Notificaciones — v1 (`/api/notifications`, todo JWT)
- `GET /api/notifications?cursor&limit` → `{ items: Notification[], nextCursor }`, más recientes primero. Los avisos de actores suspendidos o contenido no visible se omiten, así que una página puede traer menos de `limit` ítems sin ser la última: seguir paginando mientras `nextCursor` no sea `null`.
- `GET /api/notifications/unread-count` → `{ count }`.
- `POST /api/notifications/read-all` → `{ updated }`. `POST /api/notifications/:id/read` → `{ id, readAt }` (`404` si no es tuya; idempotente).
- `Notification`: `{ id, type: FOLLOW|FOLLOW_BACK|MUTUAL|LIKE|COMMENT|REPLY, createdAt, readAt|null, actor: UserPublic, post: { id, kind, thumbnailUrl|null, title|null }|null, commentPreview|null }`. `post` es `null` en los tipos de follow; `commentPreview` solo en `COMMENT`/`REPLY` (≤ 140 caracteres).
- Semántica: seguir → `FOLLOW` al seguido; si el seguido ya seguía, `FOLLOW_BACK` a él y `MUTUAL` al que cierra el ciclo. Nunca a uno mismo; like repetido no duplica; quitar like/dejar de seguir/borrar comentario o publicación borra el aviso.

### Chat — v1 (`/api/chat`, todo JWT; detalle en `src/chat/AGENTS.md`)
- `GET /api/chat/conversations?box=inbox|requests&cursor&limit` → `{ items: Conversation[], nextCursor }`. `POST /api/chat/conversations {userId}` → `Conversation` (get-or-create). `GET /api/chat/conversations/:id`.
- `Conversation`: `{ id, status: ACTIVE|PENDING|DECLINED, isRequest, requestedByMe, peer: UserPublic, lastMessage: { id, senderId, text|null, hasImage, deleted, createdAt }|null, unreadCount, peerLastReadAt|null, lastMessageAt|null, canSend }`. "Visto" = `message.createdAt <= peerLastReadAt`.
- `GET /api/chat/conversations/:id/messages?cursor&limit` → `{ items: Message[] (más nuevos primero), nextCursor }`. `Message`: `{ id, conversationId, senderId, text|null, image: { url, expiresAt, width|null, height|null }|null, deleted, createdAt }` (eliminado = `deleted: true` sin `text`/`image`).
- `POST /api/chat/conversations/:id/messages { text?, imageKey?, imageWidth?, imageHeight? }` → `Message` (≥ texto o imagen; texto ≤ 2000). `409` si eres el solicitante y ya enviaste tu mensaje. `POST …/images/presign { mimeType, size }` → `{ key, uploadUrl, expiresIn }`: `PUT` directo y luego enviar con `imageKey`.
- `POST …/read` → `{ lastReadAt }`; `POST …/accept` → `Conversation`; `POST …/decline` → `{ ok }` (solo el receptor; `409` si no hay solicitud). `DELETE /api/chat/messages/:id` → `{ id, deletedAt }` (`404` si no es tuyo).
- `GET /api/chat/unread-count` → `{ count, requests }` (conversaciones del inbox con no leídos; solicitudes recibidas).
- Admin (solo ADMIN, auditado): `GET /api/admin/chat/users/:userId/conversations` → `{ items: { id, status, participants: UserPublic[], lastMessageAt }[], nextCursor }`; `GET /api/admin/chat/conversations/:id/messages` → mensajes con contenido aunque estén eliminados (`deletedAt`).

### Admin etapa 2 — reportes, moderación y soporte
Usuario (todo JWT):
- `POST /api/reports { targetType: POST|COMMENT|USER|MESSAGE, targetId, reason: SPAM|INAPPROPRIATE|PLAGIARISM|HARASSMENT|OTHER, details? (≤500) }` → `201 { id, status, createdAt }`. Una nota es `POST`. `404` si no existe o no puedes verlo (en `MESSAGE`, si no eres participante o es tuyo), `400` si es tuyo, `409` si ya lo reportaste, `429` tras 20 reportes en 24 h.
- `GET|POST /api/support/tickets`, `GET /api/support/tickets/:id`, `POST …/:id/messages { body }`, `POST …/:id/close`. `Ticket`: `{ id, subject, category: ACCOUNT|BUG|CONTENT|OTHER, status: OPEN|ANSWERED|CLOSED, createdAt, lastMessageAt, closedAt, lastMessagePreview }`; el detalle suma `messages: { id, body, fromStaff, createdAt }[]`. Crear: `{ subject (3–120), category?, body (≤2000) }`; `409` con 3 abiertos.
- `Post.hidden?: { at, reason }` y `Comment.hidden?: true`: solo los ve el autor; para los demás el contenido no existe (404 / ausente).
- `Notification.actor` ahora es `UserPublic | null` y hay `refId`; tipos de sistema: `REPORT_UPDATE` (`commentPreview` = `ACTIONED|DISMISSED`), `CONTENT_HIDDEN`, `MODERATION_WARNING` (`commentPreview` = mensaje), `TICKET_REPLY`, `TICKET_CLOSED`.
Staff (`/api/admin`):
- `GET /admin/reports?status=OPEN|DISMISSED|ACTIONED&targetType&cursor&limit` (cola: OPEN antiguos primero; historial recientes primero), `GET /admin/reports/:id` (suma `post`), `POST /admin/reports/:id/resolve { action: DISMISS|WARN|HIDE|SUSPEND|BAN, note?, userMessage?, until? }` → `{ report, closedSiblings }`. ADMIN, o SUPPORT con grant REPORTS (solo DISMISS/WARN; `403` si no). `SUSPEND` exige `until` futuro (≤1 año); `HIDE` no aplica a `USER`.
- `GET|POST /admin/support-grants`, `DELETE /admin/support-grants/:id` (solo ADMIN; `{ supportUserId, scope?, days? 1–90 }`).
- `GET /admin/tickets?status` (por defecto OPEN), `GET /admin/tickets/:id`, `POST …/:id/messages`, `POST …/:id/close` (ADMIN y SUPPORT), `POST …/:id/reopen` (ADMIN).
- `POST /admin/content/unhide { targetType, targetId, reason? }`, `POST /admin/users/:id/ban { reason }`, `POST /admin/users/:id/unban` (solo ADMIN).

### Chat en tiempo real (socket.io, namespace `/chat`)
- **Conexión:** `io(`${origin}/chat`, { auth: { token: <access token> } })` (path por defecto `/socket.io`). Sin token válido: `connect_error` con mensaje `unauthorized`. Al vencer o revocarse la sesión llega `session:expired` y el servidor corta: el cliente renueva el token por REST y reconecta. Todos los sockets de un usuario están en la room `user:{id}`.
- **Cliente → servidor (con ack `{ ok }`):** `conversation:join {conversationId}` (solo participantes; la room `conversation:{id}` sirve para `typing`), `conversation:leave {conversationId}`, `typing {conversationId, typing: boolean}` (1/s; requiere haberse unido).
- **Servidor → cliente:** `message:new {conversationId, message: Message}`, `message:deleted {conversationId, messageId, deletedAt}`, `conversation:updated {conversation: Conversation}` (la vista del receptor del evento), `conversation:read {conversationId, userId, lastReadAt}` ("Visto"), `request:new {conversation}` (al receptor de una solicitud), `request:accepted {conversation}` (al solicitante), `request:declined {conversationId}` (solo a los otros dispositivos de quien rechazó; el solicitante NUNCA recibe evento de rechazo), `unread:count {count, requests}`, `typing {conversationId, userId, typing}`, `session:expired`.
- Las mutaciones (enviar, borrar, leer, aceptar, rechazar) siguen siendo REST; el socket notifica. Autorización idéntica a REST.

## `GET /api/feed` — algoritmo del home (especificación exacta)

Determinista, sin ML, sin aleatoriedad: **mismo viewer + mismo estado de afinidad + mismo
cursor ⇒ misma página**. Se implementa en dos versiones: **v1 en la Fase 3** (sin afinidad) y
**v2 en la Fase 5** (con afinidad, popularidad y follows) — **v2 implementada el 2026-12-13**.
La forma de la respuesta y el cursor son idénticos en ambas; los clientes no cambian.

**v1 implementada el 2026-09-02** en `PostsService.getHomeFeed` (no en `social`: ver la nota de
`ARCHITECTURE.md`). Respuesta: paginado estándar de `Post`. Si un stream no aporta nada en una
página, su marca del cursor **se conserva** para no reiniciarlo en la siguiente.

**Streams de candidatos** (excluyen todo lo que no pase la regla de visibilidad de `social`):

- **Stream S (seguidos):** posts de usuarios que el viewer sigue **y los del propio viewer**
  (sin boost), para que lo recién publicado aparezca arriba como en Instagram (2026-12-12).
- **Stream D (descubrimiento):** posts de perfiles **públicos** que el viewer **no** sigue.

**Clave de orden `rankAt`** (por post, por viewer; orden `rankAt` desc, desempate `id` desc):

| | v1 (Fase 3) | v2 (Fase 5, **implementada 2026-12-13**, reemplaza a v1) |
| --- | --- | --- |
| Stream S | `createdAt` + 12 h si favorito | `createdAt` + 12 h si favorito + `min(48 h, effA(x, autor))` + `popHoras` |
| Stream D | `createdAt` | `createdAt` + `min(48 h, effA(x, autor))` + `min(24 h, Σ effT(x, tag))` + `popHoras` |

- **Popularidad (`popHoras`):** `E = likes + 2·comentarios + 3·guardados` de **otras** personas
  (el autor no cuenta; los comentarios ocultos por moderación no cuentan) y
  `popHoras = min(24, 4·log2(1 + E))` (E=1 → 4 h, E=7 → 12 h, E=63 → 24 h). Se calcula por lote
  en `PostsService.engagementByPostIds`; no tiene tabla.
- Posts propios del viewer en S: `effA = 0` (no hay afinidad hacia uno mismo).
- Cada boost se convierte a milisegundos con `Math.round` y el **boost total se limita a
  96 h** (`MAX_BOOST_MS`). `effA` y `effT` se definen en "Afinidad y ranking" abajo.
  *Efecto:* lo que te interesa y lo que la gente valora "flota" como si fuera más reciente —
  prioridad sin ocultar nada y sin salirse de un orden temporal comprensible. El ranking solo
  **reordena** candidatos que ya pasaron los filtros de visibilidad (perfil privado/mutuo,
  audiencia de la nota, oculto, papelera, cuenta activa); nunca añade candidatos.
- **Recolección:** como `createdAt ≤ rankAt ≤ createdAt + 96 h`, cada stream se lee por
  `createdAt` desc en lotes de 100, se calcula `rankAt`, se descartan los que no sean
  estrictamente posteriores a la marca del cursor y se para cuando hay `limit + 1` ítems con
  `rankAt` por encima de `createdAtMínimoLeído + 96 h` (nada sin leer puede superarlos) o se
  agotan las filas. **Límite conocido:** tope de 1000 filas escaneadas por stream y petición
  (mientras el stream no haya aportado ningún ítem se sigue leyendo hasta 10 000, para no devolver
  páginas vacías con cursor que dejarían quieto el scroll infinito de los clientes). Si el
  tope corta el escaneo (quedan filas sin leer) y el stream aporta `≤ limit` ítems, igual se
  emite marca para ese stream (y `nextCursor` no es `null`): la del último ítem aportado o, si no
  hubo ninguno, `[createdAt ISO, id]` de la última fila escaneada, que siempre avanza. Así la
  paginación no termina antes de tiempo; a cambio, puede saltarse ítems con boost que quedaron
  sin leer. Pasadas 10 000 filas sin ningún ítem (en ambos streams, en el home) la página aún puede
  llegar vacía con `nextCursor` no nulo, y el cursor avanza. Mismo comportamiento en `GET /api/explore` y `GET /api/search` (`nextCursor`).

**Mezcla:** página de `limit` (default 20). Se llena por posiciones 1..limit: cada posición
múltiplo de 5 (5, 10, 15, 20) toma el siguiente de **D**; el resto toman el siguiente de
**S**. Si un stream se agota, las posiciones restantes se llenan del otro. Si ambos se agotan,
la página sale corta y `nextCursor: null`.

**Cursor:** base64 de `{ "s": [rankAtISO, id] | null, "d": [rankAtISO, id] | null }` — la
última entrada consumida de cada stream. La página siguiente reanuda cada stream estrictamente
después de su marca (`<` sobre la clave compuesta). Como en v2 la afinidad y la popularidad
pueden cambiar entre páginas (si el usuario interactúa mientras navega), un post puede
repetirse entre páginas: **los clientes deben deduplicar por `id` al concatenar páginas**
(obligatorio). Sin interacciones del usuario entre páginas y sin llegar al tope de escaneo no hay
huecos; el decaimiento de la afinidad entre peticiones puede repetir un ítem (los clientes
deduplican por `id`); llegar al tope de escaneo puede saltarse ítems.

**Queda fuera a propósito (no implementar por iniciativa propia):** registro de "ya visto" y
ML. Cualquier evolución la decide el dueño del producto y se especifica aquí primero. (El
ranking por popularidad **dejó de estar fuera**: el dueño lo decidió el 2026-12-13 y quedó
implementado como `popHoras`, con tope, arriba.)

## Afinidad y ranking personalizado (Fase 5, especificación exacta)

Objetivo (decisión del dueño del producto): si el usuario X interactúa mucho con el contenido
del usuario Y — lo siga o no — Y se vuelve más relevante en el home y el explore de X; lo mismo
con las **etiquetas** con las que X interactúa. Sin ML: contadores con pesos fijos y
decaimiento.

**Señales y pesos** (los de posts se aplican al autor del post Y **y** a cada etiqueta del post;
seguir solo al usuario seguido; nunca dejan un score por debajo de 0):

| Señal | Delta |
| --- | --- |
| Dar like | +1 |
| Quitar like | −1 |
| Comentar (cada comentario) | +2 |
| Guardar | +3 |
| Quitar de guardados | −3 |
| Compartir un post por chat | +2 (aún sin productor del evento `post.shared`) |
| Seguir a alguien | +5 (solo hacia la persona; no hay etiquetas) |
| Dejar de seguir | −5 |

**Almacenamiento** (módulo `ranking`, ver `ARCHITECTURE.md`): `UserAffinity(userId,
targetUserId, score Float, updatedAt)` único por par, y `UserTagAffinity(userId, tag,
score Float, updatedAt)` único por par. Se actualizan **solo** escuchando eventos de dominio
(`post.liked`, `post.unliked`, `comment.created`, `post.saved`, `post.unsaved`,
`post.shared`, `user.followed`, `user.unfollowed`); nadie escribe estas tablas directamente. Las interacciones con contenido
propio no generan afinidad.

**Decaimiento — vida media de 90 días.** Valor efectivo en lectura:
`eff(score, updatedAt) = score × 0.5^(díasDesde(updatedAt) / 90)`.
Un `updatedAt` en el futuro cuenta como 0 días. Al escribir un delta: primero se decae el score
almacenado a hoy, luego se suma el delta y se guarda con `updatedAt = ahora`, **en un solo
`INSERT … ON CONFLICT DO UPDATE` atómico** (piso 0). Así no hay jobs de mantenimiento y los
intereses viejos se apagan solos. La migración `add_ranking_affinity` rellena las tablas desde
likes, guardados, comentarios no ocultos y follows existentes con el mismo decaimiento.
Constantes: `src/ranking/ranking.constants.ts`.

**Uso:** `effA(x, y)` = afinidad efectiva de X hacia el autor Y; `effT(x, tag)` = afinidad
efectiva de X hacia una etiqueta. Alimentan el feed v2 (arriba), el explore y el orden de la
búsqueda (abajo). 1 punto de afinidad = 1 hora de boost, con los topes ya definidos (afinidad
al autor 48 h, etiquetas 24 h, popularidad 24 h, favorito 12 h; total ≤ 96 h).

## `GET /api/explore` — descubrimiento en la búsqueda (Fase 9)

La cuadrícula tipo Instagram que se muestra en la sección de búsqueda **antes de escribir**.
`?cursor=&limit=` → paginado estándar de `Post`.

- **Candidatos:** posts de perfiles públicos, excluyendo los del propio viewer y los de
  autores que ya sigue (eso ya vive en su home).
- **Orden:** el `rankAt` del stream D de v2 (recencia + afinidad al autor + afinidad a las
  etiquetas + popularidad, boost total ≤ 96 h), desempate `id` desc. Cursor de un solo stream:
  `{ c: rankAtISO, id }` (el campo `c` es el `rankAt`, ya no el `createdAt`). Dedupe por `id` en el
  cliente, igual que el feed.

## Orden de resultados de búsqueda (Fase 9)

Con `q` presente, después de filtrar por visibilidad:

- `type=users` (**implementado 2026-12-13**): primero el **nivel textual** (username exacto >
  prefijo de username > prefijo de nombre/palabra > contiene); dentro de cada nivel, `effA(viewer,
  usuario)` desc; a igualdad, el orden previo (`followersCount` desc, `username` asc). La
  afinidad **nunca cruza de nivel**. Se toman hasta **200** coincidencias de texto, se
  reordenan y la paginación (cursor por offset) es dentro de esas 200.
- `type=posts` / `type=notes`: coincidencia de `q` (descripción/título/texto/etiquetas); orden
  por el `rankAt` de D de v2 (cursor `{ c: rankAtISO, id }`).
- `type=market`: coincidencia en título/descripción (+ filtro `category`); orden por
  `createdAt + min(48 h, effA(viewer, seller) horas)`.

## Registro de cambios de contrato

| Fecha | Cambio | Motivo |
| --- | --- | --- |
| 2026-12-13 | Feed v2 implementado: `rankAt` con afinidad al autor/etiquetas, **popularidad** (likes/comentarios/guardados) y **follow** (+5) como señal; boost total ≤ 96 h; explore y búsqueda de posts/notas con el `rankAt` de D (campo `c` del cursor = `rankAt`); búsqueda de cuentas reordenada por afinidad dentro de cada nivel textual (pool de 200). Forma de respuesta sin cambios. Se retira "ranking por engagement global" de "Queda fuera" (decisión del dueño, 2026-12-13) | Fase 5 cerrada; Juan pidió popularidad y follows además de afinidad |
| 2026-12-12 | Notas con `visibility`/`audience`, `fileAssetId` en imágenes, papelera (`/api/me/trash`), `POST /api/auth/close-account`, `reactivated`, `ACCOUNT_CLOSED` | Cierre del flujo del usuario normal |
| 2026-08-31 | Documento creado: convenciones, formas de recursos, contratos finos y algoritmo del feed | Eliminar ambigüedad para los agentes de las Fases 2–8 |
| 2026-08-31 | Etiquetas en Post; afinidad usuario→usuario y usuario→etiqueta con pesos y decaimiento; feed v2; `GET /api/explore`; orden de búsqueda | Decisión del dueño: ranking personalizado del home y la búsqueda |
| 2026-09-01 | Fase 2: sección "Publicaciones — Fase 2" con el CRUD de `posts` y el listado por perfil (formas que el documento no fijaba); `width`/`height` de `Post.media` documentados como `number \| null` declarados por el cliente | Implementación de la Fase 2: el contrato definía la forma de `Post` pero no cómo se crea, edita, lista ni borra |
| 2026-09-02 | `confirm` de biblioteca acepta `width`/`height` opcionales y `FileAsset` los devuelve; `Post.media` los hereda del archivo y el cliente puede pisarlos al publicar | Decisión del dueño: medir al subir para que web y app pinten igual, con override por si un cliente recorta el medio |
| 2026-09-02 | Fase 3: detalles de respuesta de los follows (idempotencia, 400 al auto-seguirse, 404 del favorito) y nota de implementación del feed v1 | Cerrar huecos que los clientes tendrían que adivinar |
| 2026-12-04 | Etapa 1 del admin: `accountType`/`isVerified` en `UserPublic`; `role` sin `TEACHER` y `requestedAccountType` en `Me`; `PATCH /api/users/me/account-type`; bloque `/api/admin` (usuarios, rol, suspensión, verificado, solicitudes de tipo, auditoría); `code`/`details` en el envelope de error; `tv` en los JWT. `PATCH /admin/users/:id/role` ahora devuelve `AdminUserDetail` en vez de `{ id, username, role }` | Decisiones del dueño sobre roles, tipos, suspensión y verificado (análisis del módulo admin) |
| 2026-12-04 | Cuenta: `register` deja de devolver tokens; `login` responde `403 EMAIL_NOT_VERIFIED`; nuevos `verify-email`, `verify-email/resend`, `password/forgot`, `password/reset`, `password/change`; `code`/`details` opcionales en el envelope de error | Decisión del dueño: verificar el correo con código para poder entrar, y recuperar/cambiar contraseña |
| 2026-12-12 | Fase 9: `GET /api/search` (`users`/`posts`/`notes`) y `GET /api/explore` implementados con orden v1 (recencia) en vez de afinidad; `User.searchText` interno | La afinidad (Fase 5) aún no existe; los clientes ya pueden construir Buscar |
| 2026-12-12 | Notificaciones v1: `GET /api/notifications`, `GET /api/notifications/unread-count`, `POST /api/notifications/read-all`, `POST /api/notifications/:id/read` | Decisión del dueño: follow mutuo notifica a ambas partes; llenar la pestaña Actividad |
| 2026-12-12 | Admin etapa 2: reportes, cola de moderación, grants, tickets, `hidden` en Post/Comment, notificaciones de sistema (`actor` nullable, `refId`), ban/unban | Moderación y soporte |
