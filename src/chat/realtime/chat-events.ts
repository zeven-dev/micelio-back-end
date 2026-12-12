/**
 * Contrato de eventos del socket del chat (namespace `/chat`). Ver `docs/API-CONTRACTS.md`
 * ("Chat en tiempo real") y `src/chat/AGENTS.md`. Los nombres son el contrato con app y web.
 */
export const CHAT_NAMESPACE = '/chat';

/** Servidor → cliente. */
export const CHAT_EVENTS = {
  MESSAGE_NEW: 'message:new',
  MESSAGE_DELETED: 'message:deleted',
  CONVERSATION_UPDATED: 'conversation:updated',
  CONVERSATION_READ: 'conversation:read',
  REQUEST_NEW: 'request:new',
  REQUEST_ACCEPTED: 'request:accepted',
  REQUEST_DECLINED: 'request:declined',
  UNREAD_COUNT: 'unread:count',
  TYPING: 'typing',
  SESSION_EXPIRED: 'session:expired',
} as const;

/** Cliente → servidor. */
export const CHAT_CLIENT_EVENTS = {
  JOIN: 'conversation:join',
  LEAVE: 'conversation:leave',
  TYPING: 'typing',
} as const;

export const userRoom = (userId: string) => `user:${userId}`;
export const conversationRoom = (conversationId: string) => `conversation:${conversationId}`;
