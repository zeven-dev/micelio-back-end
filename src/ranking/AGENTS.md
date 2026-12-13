# Módulo `ranking`

**Responsabilidad:** afinidad viewer → autor y viewer → etiqueta (Fase 5, feed v2). Escucha
eventos de dominio, escribe `user_affinities` / `user_tag_affinities` y ofrece una API de
**lectura** (`RankingService`) a `posts` (home, explore, búsqueda de contenido) y `search`
(orden de cuentas). Fórmulas y contrato: `docs/API-CONTRACTS.md` ("Afinidad y ranking").

## Archivos

| Archivo                      | Qué es                                                                                         |
| ---------------------------- | ---------------------------------------------------------------------------------------------- |
| `ranking.constants.ts`       | **Todas** las constantes: pesos, vida media, topes de horas, tope total 96 h                   |
| `rank.util.ts`               | Funciones puras: `effective`, `popularityHours`, `engagementScore`, `boostMs`, `computeRankAt` |
| `ranking.service.ts`         | Lectura: `getAuthorAffinities`, `getTagAffinities` (por lote, ya decaídas a `now`)             |
| `affinity-writer.service.ts` | Escritura: upsert SQL atómico decay-then-add. **No se exporta**                                |
| `ranking.listener.ts`        | `post.liked/unliked/saved/unsaved/shared`, `comment.created`, `user.followed/unfollowed`       |

## Reglas que no se rompen

1. `ranking` **no importa** `posts` ni `users`: solo eventos (entrada) y `RankingService` (salida).
2. Ningún otro módulo escribe estas tablas ni las lee con Prisma; `users` no las toca. Las
   tablas nunca salen por la API.
3. Escritura = un solo `INSERT … ON CONFLICT DO UPDATE` (decae al `now` y suma, piso 0). Nada de
   leer-luego-escribir en JS.
4. Todo handler del listener va envuelto en `safe()`: un fallo se loguea y nunca rompe la
   petición que emitió el evento. Interactuar con lo propio no cuenta.
5. Un número de ajuste va en `ranking.constants.ts`, no suelto en otro archivo.
6. La popularidad (likes/comentarios/guardados) **no** se guarda aquí: la calcula
   `PostsService.engagementByPostIds` por lote; `rank.util.ts` solo convierte conteos a horas.

## Pendiente conocido

- `post.shared` no tiene productor aún (el listener ya está listo).
- Si se agregan señales nuevas: peso en constantes, handler en el listener, backfill en una
  migración y fila en `docs/API-CONTRACTS.md`.
