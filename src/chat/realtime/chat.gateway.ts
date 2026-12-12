import { Logger, OnModuleDestroy } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
} from '@nestjs/websockets';
import type { Namespace, Socket } from 'socket.io';
import { ChatService } from '../chat.service';
import {
  CHAT_CLIENT_EVENTS,
  CHAT_EVENTS,
  CHAT_NAMESPACE,
  conversationRoom,
  userRoom,
} from './chat-events';
import { ChatRealtimeService } from './chat-realtime.service';
import { SocketAuthService, SocketUser } from './socket-auth.service';

/** Cada cuánto se revalidan todos los sockets conectados (token, suspensión, tokenVersion). */
export const REVALIDATE_INTERVAL_MS = 60_000;
/** Un evento del cliente revalida si pasó más que esto desde la última comprobación. */
export const EVENT_REVALIDATE_AFTER_MS = 30_000;
/** Mínimo entre dos `typing` del mismo socket. */
export const TYPING_MIN_INTERVAL_MS = 1_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface SocketData {
  user: SocketUser;
  checkedAt: number;
  lastTypingAt: number;
}

type ChatSocket = Socket<
  Record<string, (...args: unknown[]) => void>,
  Record<string, (...args: unknown[]) => void>,
  Record<string, never>,
  SocketData
>;

/**
 * Gateway del chat (namespace `/chat`). Autentica en el handshake con el access token
 * (`auth.token`), une cada socket a su room `user:{id}` y deja unirse a `conversation:{id}` solo
 * a los participantes (`ChatService.assertParticipant`, la misma regla que REST). Todo lo que el
 * servidor emite sale de `ChatService` por `ChatRealtimeService`. Ver `src/chat/AGENTS.md`.
 */
@WebSocketGateway({
  namespace: CHAT_NAMESPACE,
  cors: { origin: process.env.CORS_ORIGIN?.split(',') ?? true, credentials: true },
  maxHttpBufferSize: 100_000,
})
export class ChatGateway implements OnGatewayInit, OnGatewayConnection, OnModuleDestroy {
  private readonly logger = new Logger(ChatGateway.name);
  private namespace: Namespace | null = null;
  private sweep: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly auth: SocketAuthService,
    private readonly chat: ChatService,
    private readonly realtime: ChatRealtimeService,
  ) {}

  afterInit(namespace: Namespace): void {
    this.namespace = namespace;
    this.realtime.attach(namespace);
    namespace.use((socket, next) => {
      void this.authenticateHandshake(socket as unknown as ChatSocket, next);
    });
    this.sweep = setInterval(() => void this.revalidateAll(), REVALIDATE_INTERVAL_MS);
    this.sweep.unref?.();
  }

  onModuleDestroy(): void {
    if (this.sweep) clearInterval(this.sweep);
  }

  handleConnection(socket: ChatSocket): void {
    void socket.join(userRoom(socket.data.user.id));
  }

  /** Middleware del handshake: sin token válido no hay conexión (y no se dice por qué). */
  async authenticateHandshake(socket: ChatSocket, next: (err?: Error) => void): Promise<void> {
    try {
      const user = await this.auth.authenticate(
        (socket.handshake.auth as { token?: unknown } | undefined)?.token,
      );
      socket.data = { user, checkedAt: Date.now(), lastTypingAt: 0 };
      next();
    } catch {
      next(new Error('unauthorized'));
    }
  }

  @SubscribeMessage(CHAT_CLIENT_EVENTS.JOIN)
  async join(
    @ConnectedSocket() socket: ChatSocket,
    @MessageBody() body: { conversationId?: unknown },
  ): Promise<{ ok: boolean }> {
    const conversationId = await this.guard(socket, body?.conversationId);
    if (!conversationId) return { ok: false };
    try {
      await this.chat.assertParticipant(socket.data.user.id, conversationId);
    } catch {
      return { ok: false };
    }
    await socket.join(conversationRoom(conversationId));
    return { ok: true };
  }

  @SubscribeMessage(CHAT_CLIENT_EVENTS.LEAVE)
  async leave(
    @ConnectedSocket() socket: ChatSocket,
    @MessageBody() body: { conversationId?: unknown },
  ): Promise<{ ok: boolean }> {
    if (typeof body?.conversationId !== 'string' || !UUID.test(body.conversationId)) {
      return { ok: false };
    }
    await socket.leave(conversationRoom(body.conversationId));
    return { ok: true };
  }

  @SubscribeMessage(CHAT_CLIENT_EVENTS.TYPING)
  async typing(
    @ConnectedSocket() socket: ChatSocket,
    @MessageBody() body: { conversationId?: unknown; typing?: unknown },
  ): Promise<{ ok: boolean }> {
    const conversationId = await this.guard(socket, body?.conversationId);
    if (!conversationId || typeof body.typing !== 'boolean') return { ok: false };
    // Debe haberse unido (lo que ya exigió ser participante) y no excederse de ritmo.
    if (!socket.rooms.has(conversationRoom(conversationId))) return { ok: false };
    const now = Date.now();
    if (body.typing && now - socket.data.lastTypingAt < TYPING_MIN_INTERVAL_MS) return { ok: true };
    socket.data.lastTypingAt = now;
    let audience;
    try {
      audience = await this.chat.getTypingAudience(socket.data.user.id, conversationId);
    } catch {
      return { ok: false };
    }
    if (audience.deliver) {
      this.realtime.emitToConversation(
        conversationId,
        CHAT_EVENTS.TYPING,
        { conversationId, userId: socket.data.user.id, typing: body.typing },
        [socket.id, userRoom(socket.data.user.id)],
      );
    }
    return { ok: true };
  }

  /** Valida el id y la vigencia de la sesión antes de cualquier evento del cliente. */
  private async guard(socket: ChatSocket, conversationId: unknown): Promise<string | null> {
    if (typeof conversationId !== 'string' || !UUID.test(conversationId)) return null;
    const data = socket.data;
    if (Date.now() - data.checkedAt > EVENT_REVALIDATE_AFTER_MS) {
      if (!(await this.auth.revalidate(data.user))) {
        this.expire(socket);
        return null;
      }
      data.checkedAt = Date.now();
    }
    return conversationId;
  }

  /** Barrido periódico: una consulta por PK por socket. */
  async revalidateAll(): Promise<void> {
    if (!this.namespace) return;
    try {
      const byUser = new Map<string, ChatSocket[]>();
      for (const socket of this.namespace.sockets.values() as Iterable<unknown>) {
        const s = socket as ChatSocket;
        if (!s.data?.user) continue;
        byUser.set(s.data.user.id, [...(byUser.get(s.data.user.id) ?? []), s]);
      }
      for (const sockets of byUser.values()) {
        for (const socket of sockets) {
          if (!(await this.auth.revalidate(socket.data.user))) this.expire(socket);
          else socket.data.checkedAt = Date.now();
        }
      }
    } catch (error) {
      this.logger.warn(`Barrido de sockets falló: ${String(error)}`);
    }
  }

  private expire(socket: ChatSocket): void {
    socket.emit(CHAT_EVENTS.SESSION_EXPIRED);
    socket.disconnect(true);
  }
}
