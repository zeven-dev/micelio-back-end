# Módulo `chat`

**Responsabilidad:** mensajes directos 1 a 1 (v1, estilo Instagram DM): texto + una imagen opcional por mensaje, solicitudes de mensaje, no leídos y "Visto". Plan completo: `/mnt/project-files/chat/plan.md`.

## Contrato (todo JWT, `/api/chat`)

| Ruta                                                                                                | Qué hace                                                                                                                                    |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /conversations?box=inbox\|requests&cursor&limit`                                               | Lista (solo con mensajes), `lastMessageAt desc`. `inbox` = ACTIVE + solicitudes que yo envié; `requests` = solicitudes recibidas pendientes |
| `POST /conversations` `{userId}`                                                                    | Obtiene o crea la conversación (botón "Mensaje"). 400 a uno mismo, 404 si el otro no está disponible                                        |
| `GET /conversations/:id`                                                                            | Una conversación                                                                                                                            |
| `GET /conversations/:id/messages`                                                                   | Mensajes, más nuevos primero, cursor                                                                                                        |
| `POST /conversations/:id/messages`                                                                  | Enviar `{text?, imageKey?, imageWidth?, imageHeight?}` (30/min)                                                                             |
| `POST /conversations/:id/images/presign`                                                            | URL firmada de subida (solo imágenes, tope `UPLOAD_MAX_IMAGE_MB`)                                                                           |
| `POST /conversations/:id/read`                                                                      | Marca leído (`lastReadAt`)                                                                                                                  |
| `POST /conversations/:id/accept` · `/decline`                                                       | Solo el receptor de la solicitud; si no, 409                                                                                                |
| `DELETE /messages/:id`                                                                              | Borra (soft) un mensaje **propio**; ajeno = 404                                                                                             |
| `GET /unread-count`                                                                                 | `{count, requests}`; el badge muestra `count + requests`                                                                                    |
| `GET /api/admin/chat/users/:userId/conversations`, `GET /api/admin/chat/conversations/:id/messages` | **Solo ADMIN**, solo lectura, audita `CHAT_VIEWED` en cada petición                                                                         |

## Reglas

- **Privacidad:** todo acceso por `conversationId` pasa por `requireParticipant` (404 si no eres participante, nunca 403). Solo `ChatAdminController` (`@Roles(ADMIN)`, no SUPPORT) lee chats ajenos y siempre audita. Si agregas un método que reciba un id de conversación o mensaje, pásalo por ahí y añade su caso al spec "autorización".
- **Política de envío** (`resolveStatusForSend`): follow mutuo → ACTIVE; si no, la conversación es solicitud (PENDING, `requesterId`) y el solicitante manda **1** mensaje (409 después, incluso si fue rechazada: el rechazo es silencioso). El receptor que responde acepta; un follow mutuo posterior la activa.
- **Cuentas:** el guard JWT ya rechaza a las suspendidas; además no se puede abrir/escribir/presignar hacia una cuenta no activa (404 "Esta cuenta no está disponible").
- **Par ordenado:** `orderedPair` (A < B) antes de tocar `Conversation`; la BD solo garantiza `userAId <> userBId`.
- **Mensajes eliminados:** `deletedAt`; el participante recibe un tombstone (`deleted: true`, sin texto/imagen); el contenido se conserva para moderación y el admin lo ve. Decisión pendiente de Juan: si quiere borrado real al cabo de N días.
- **Imágenes:** key `users/{senderId}/chat/{conversationId}/{uuid}.ext` (`storage-keys.ts`); al enviar se exige el prefijo propio, `HeadObject` y tope de peso. No usan `FileAsset`.
- **Tiempo real = sockets** (socket.io, namespace `/chat`, desde 2026-12-12; reemplaza el polling). Piezas en `realtime/`: `chat.gateway.ts` (handshake, rooms, `typing`, barrido), `socket-auth.service.ts` (JWT + `validateSession` = misma auth que REST, y `revalidate`), `chat-realtime.service.ts` (emisión; nunca lanza), `chat-events.ts` (nombres = contrato con los clientes). Plan: `/mnt/project-files/chat/plan-sockets.md`.
  - **Handshake:** `auth.token` = access token. Sin token válido, `tokenVersion` vigente y cuenta activa no hay conexión (`unauthorized`, sin detalle). Cada 60 s se revalida a todos (token vencido, tokenVersion, suspensión/baneo) y se emite `session:expired` + corte; `join`/`typing` revalidan si pasaron > 30 s.
  - **Autorización = REST:** unirse a `conversation:{id}` exige `assertParticipant`; los datos salen **siempre** por `user:{id}` con el DTO calculado para ese espectador (`toConversationDtos(viewer)`). Nunca emitas un DTO genérico ni por un room de conversación datos que dependan del espectador.
  - **Eventos** (servidor→cliente): `message:new`, `message:deleted`, `conversation:updated`, `conversation:read`, `request:new|accepted|declined`, `unread:count`, `typing`, `session:expired`. Cliente→servidor: `conversation:join|leave`, `typing`. Enviar mensajes y demás mutaciones siguen siendo REST; el socket notifica.
  - **Rechazo silencioso:** `request:declined` solo al que rechazó; el solicitante no recibe nada. Mientras espera, tampoco recibe `conversation:read` ni `typing` (`isWaitingRequester`).
  - **Escalar a varias instancias (NO implementado):** instalar `@socket.io/redis-adapter` + `redis`, crear un `IoAdapter` propio que haga `server.adapter(createAdapter(pub, sub))`, registrarlo con `app.useWebSocketAdapter(...)` en `main.ts`, y usar sticky sessions o solo transporte `websocket`. `ChatRealtimeService` no cambia (`to(room).emit` viaja por el adapter). Detrás de un proxy hay que permitir el upgrade a WebSocket en `/socket.io`.
  - El evento de dominio `message.sent` sigue emitiéndose (gancho para push móvil).
  - Pendiente: limpiar objetos S3 de chat al cerrar la cuenta (prefijo `users/{id}/`).
