import { Injectable, Logger } from '@nestjs/common';
import type { Namespace } from 'socket.io';
import { conversationRoom, userRoom } from './chat-events';

/**
 * Puerta de salida hacia los sockets. `ChatService` decide **qué** se emite y a **quién** (con
 * las mismas reglas de autorización que REST); esta clase solo entrega. Nunca lanza: un fallo de
 * tiempo real jamás rompe una petición REST. Sin servidor adjunto (tests, e2e) es un no-op.
 *
 * Escalado: una instancia = en memoria. Con varias instancias hay que montar
 * `@socket.io/redis-adapter` en un `IoAdapter` propio (ver `src/chat/AGENTS.md`); esta clase no
 * cambia, porque `to(room).emit` ya viaja por el adapter.
 */
@Injectable()
export class ChatRealtimeService {
  private readonly logger = new Logger(ChatRealtimeService.name);
  private namespace: Namespace | null = null;

  attach(namespace: Namespace): void {
    this.namespace = namespace;
  }

  /** A todos los dispositivos conectados de un usuario. */
  emitToUser(userId: string, event: string, payload: unknown): void {
    this.safely(() => this.namespace?.to(userRoom(userId)).emit(event, payload));
  }

  /** A quien tenga abierta la conversación, salvo el socket indicado. */
  emitToConversation(
    conversationId: string,
    event: string,
    payload: unknown,
    exceptSocketId?: string,
  ): void {
    this.safely(() => {
      const room = this.namespace?.to(conversationRoom(conversationId));
      (exceptSocketId ? room?.except(exceptSocketId) : room)?.emit(event, payload);
    });
  }

  private safely(fn: () => void): void {
    try {
      fn();
    } catch (error) {
      this.logger.warn(`No se pudo emitir por socket: ${String(error)}`);
    }
  }
}
