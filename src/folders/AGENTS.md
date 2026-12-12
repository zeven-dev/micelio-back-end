# Módulo `folders`

**Responsabilidad:** CRUD de carpetas ("proyectos") de la biblioteca de cada usuario, con
**sub-carpetas** (árbol) desde la Fase 1.

## Contrato actual
- `GET /api/folders?parentId=<uuid>` — hijas directas de esa carpeta. **Sin `parentId` devuelve
  la raíz.** Cada carpeta trae `_count: { files, children }`.
- `GET /api/folders/:id` — la carpeta + `path`: el breadcrumb `[{ id, name }]` desde la raíz
  hasta ella (ella incluida), que es lo que las dos vistas de detalle usan para navegar.
- `POST /api/folders` — `{ name, parentId? }`. `parentId` ausente o `null` = carpeta raíz.
- `PATCH /api/folders/:id` — `{ name?, parentId? }`. Renombra y/o mueve: **`parentId` ausente no
  mueve la carpeta; `parentId: null` la manda a la raíz.** (`class-transformer` solo asigna las
  claves presentes en el body, así que `undefined` y `null` se distinguen.)
- `DELETE /api/folders/:id` — borra la carpeta, sus sub-carpetas y las filas de sus archivos
  (FK autorreferente `ON DELETE CASCADE`). Desde la Fase 2 responde **`409`** si algún archivo
  del subárbol está en una publicación: `post_media` referencia `file_assets` con `Restrict`, la
  cascada se detiene y Postgres aborta el borrado completo (`P2003`, traducido en el servicio).
- Toda operación filtra por el `userId` del token: un usuario jamás ve ni mueve carpetas ajenas.

Formas exactas en [`docs/API-CONTRACTS.md`](../../docs/API-CONTRACTS.md) ("Carpetas y
sub-carpetas").

## Invariantes del árbol (`FoldersService`)
- **Nombre único entre hermanos**, no globalmente: `Obra` puede existir en la raíz y dentro de
  otra carpeta. Se valida en el servicio (→ `409`) antes de escribir; los índices de la base son
  la red de seguridad, no la validación. Ojo: en Postgres dos `NULL` son distintos, así que la
  raíz la cubre el índice parcial `folders_userId_name_root_key` de la migración
  `20260901000000_add_subfolders_and_audio`, no el `@@unique` del schema.
- **Sin ciclos**: mover una carpeta dentro de sí misma o de una de sus descendientes es `400`.
  `assertMoveIsLegal` sube por los ancestros del nuevo padre antes de escribir.
- Los recorridos del árbol (breadcrumb, ancestros) están topeados con `MAX_TREE_DEPTH`: un árbol
  sano nunca lo alcanza, pero un ciclo dejado por una escritura fuera de este servicio no puede
  colgar el proceso.

## Evento `folder.deleted`
Un borrado exitoso emite `folder.deleted` (`{ userId, folderIds }`) con **todo el subárbol**,
recogido con `collectSubtreeIds` **antes** de borrar: después, la cascada ya no deja rastro de
qué carpetas existían. Lo consume `files` para limpiar los binarios de S3 (ver su `AGENTS.md` y
`docs/PROCESSES.md`). Si el borrado se bloquea con `409`, no se emite nada. Este módulo **no**
sabe qué hace el consumidor ni toca S3.

## Pendiente
- Carpetas de grupo/curso vivirán en el módulo futuro `groups`, NO aquí — este módulo es solo
  biblioteca personal.

## Papelera (2026-12-12)
- `DELETE /api/folders/:id` es **soft delete** del subárbol con el mismo `deletedAt` (409 si algún archivo lo usa una publicación/nota, viva o en papelera). `findOneOrFail` y los listados ignoran lo borrado. `restore` (nombre ocupado → ` (restaurada)`; madre en papelera → raíz), `purgeOwned` y `purgeExpired` los orquesta `src/trash`; la purga hace hard delete + `folder.deleted` (limpieza S3).
- El nombre único es entre carpetas **vivas** (índices parciales de la migración; no hay `@@unique` en Prisma).

## Reglas del módulo
- La autorización por dueño se hace en el servicio (no confiar en el controlador).
- Cambios de estructura → actualizar `docs/DATA-MODEL.md`.
