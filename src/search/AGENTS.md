# Módulo `search`

**Responsabilidad:** `GET /api/search` (cuentas, publicaciones y notas) y `GET /api/explore`
(Fase 9). Solo orquesta: la consulta de cuentas vive en `UsersService.searchUserIds` y las de
contenido en `PostsService.search`/`explore` (regla 7: nada de Prisma de otros dominios aquí).

## Contrato actual

- `GET /api/search?q=&type=users|posts|notes&cursor=&limit=` — `q` 1–60 caracteres; `users` →
  `UserPublic[]`, `posts` → `Post` (`MEDIA`), `notes` → `Post` (`NOTE`). Paginado estándar.
- `GET /api/explore?cursor=&limit=` — `Post` (`MEDIA`) de perfiles públicos que no sigues.
- Orden v1 sin afinidad (Fase 5 lo cambia sin tocar forma ni cursor): ver `docs/PROCESSES.md`.

## Reglas que no se rompen

1. **Toda** consulta de contenido sale de `UsersService.findVisibleAuthorIds` (búsqueda) o
   `findPublicUserIds` (Explore). Un filtro nuevo (contenido oculto, privacidad por nota) se
   suma en `PostsService.listRecent`, no en el controller.
2. Si cambias cómo se escriben `username` o `name` de un usuario, actualiza `User.searchText`.
3. Los endpoints llevan throttle propio (180/min): el buscador dispara una petición por pausa.
