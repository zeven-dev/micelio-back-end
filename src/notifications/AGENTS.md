# Módulo `notifications`

**Responsabilidad:** centro de actividad (v1, sin push ni sockets). Módulo **aislado y
extraíble** — reglas en `docs/ARCHITECTURE.md` ("`notifications`: módulo aislado y extraíble").

## Contrato (todo JWT, `/api`)

- `GET /notifications?cursor&limit` → `{ items: Notification[], nextCursor }`, más recientes primero.
- `GET /notifications/unread-count` → `{ count }` (el cliente lo consulta cada ~30 s y al enfocar).
- `POST /notifications/read-all` → `{ updated }`.
- `POST /notifications/:id/read` → `{ id, readAt }`; `404` si no existe o es de otro usuario.
- `Notification` = `{ id, type, createdAt, readAt, actor: UserPublic, post: {id, kind, thumbnailUrl, title}|null, commentPreview }`.
- Tipos de sistema (sin actor, `actor: null`, con `refId`): `REPORT_UPDATE`, `CONTENT_HIDDEN`, `MODERATION_WARNING`, `TICKET_REPLY`, `TICKET_CLOSED` (admin etapa 2; eventos `report.resolved`, `moderation.notice`, `ticket.*`).
- Tipos: `FOLLOW`, `FOLLOW_BACK` (al que siguió primero), `MUTUAL` (a quien cerró el ciclo),
  `LIKE`, `COMMENT` (comentario en tu publicación), `REPLY` (respuesta a tu comentario).

## Cómo se crean (solo por eventos, `notifications.listener.ts`)

| Evento                                 | Efecto                                                                                                   |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `user.followed` (`isFollowBack` false) | `FOLLOW` al seguido                                                                                      |
| `user.followed` (`isFollowBack` true)  | `FOLLOW_BACK` al seguido + `MUTUAL` al seguidor                                                          |
| `user.unfollowed`                      | borra `FOLLOW`/`FOLLOW_BACK`/`MUTUAL` del seguido (actor = quien deja de seguir) y `MUTUAL` del seguidor |
| `post.liked` / `post.unliked`          | crea / borra `LIKE` al autor                                                                             |
| `comment.created`                      | `REPLY` al autor del comentario respondido; `COMMENT` al dueño del post salvo que ya reciba `REPLY`      |
| `comment.updated`                      | actualiza la vista previa de sus avisos                                                                  |
| `comment.deleted` / `post.deleted`     | borra los avisos que apuntan a ellos                                                                     |

## Reglas

- **Sin FKs** hacia otros dominios (`notification_items` guarda ids en frío). Un usuario/post
  borrado deja filas huérfanas que la lectura descarta.
- **Nunca a uno mismo.** `@@unique([recipientId, dedupeKey])` hace idempotente un hecho repetido
  (like doble, reintentos): `create` ignora `P2002`.
- Los handlers **capturan sus errores**: un aviso fallido jamás rompe like/follow/comentario.
- **Privacidad al leer** (`adapters/notification-hydrator.ts`): se omiten (no se borran) avisos
  de actores suspendidos/baneados, de posts borrados, de autores suspendidos y de contenido que el
  destinatario ya no puede ver (`UsersService.canViewContentOf`). Cuando exista "contenido
  oculto" (admin etapa 2) se filtra **ahí**. Consecuencia: una página puede traer menos de `limit`
  ítems sin ser la última (`list` relee hasta 5 veces para llenarla), y `unread-count` cuenta filas crudas.
- **Límites conocidos v1:** un follow simultáneo de ambos lados puede dar `FOLLOW_BACK`+`MUTUAL` a los dos; dejar de seguir y volver a seguir genera un aviso nuevo (sin límite anti-spam). `COMMENT` también llega al dueño cuando otros responden entre sí en su publicación.
- **Push (futuro):** `channels/notification-channel.ts` define `NotificationChannel` y el token
  `NOTIFICATION_CHANNELS` (lista vacía en v1). Implementar `deliver` y registrarlo en el módulo;
  `create` lo invoca tras insertar, con errores contenidos. No hay tabla de tokens de dispositivo aún.

## Plan de extracción a microservicio

1. Mover `src/notifications/` y la tabla `notification_items` (+ enum `NotificationType`) al repo nuevo.
2. Sustituir `EventEmitter2` por un broker (Redis/RabbitMQ) con los mismos nombres de evento
   de `src/events/domain-events.ts`.
3. Reemplazar `NotificationHydrator` (única dependencia de otros dominios: `UsersService`,
   `PostsService`) por llamadas HTTP a la API principal.
4. Nada más cambia: controlador y servicio solo conocen Prisma y el hidratador.
