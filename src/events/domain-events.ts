/**
 * Contratos de eventos de dominio: solo tipos y nombres, sin lógica.
 * Ver docs/ARCHITECTURE.md ("Eventos de dominio como columna vertebral").
 * Los productores (posts, social, chat...) y consumidores (ranking, notifications)
 * se implementan en fases posteriores; este módulo solo fija el contrato compartido.
 */

export const DOMAIN_EVENTS = {
  POST_CREATED: 'post.created',
  POST_LIKED: 'post.liked',
  POST_UNLIKED: 'post.unliked',
  POST_SAVED: 'post.saved',
  POST_UNSAVED: 'post.unsaved',
  POST_SHARED: 'post.shared',
  COMMENT_CREATED: 'comment.created',
  MESSAGE_SENT: 'message.sent',
  USER_FOLLOWED: 'user.followed',
  USER_UNFOLLOWED: 'user.unfollowed',
  POST_DELETED: 'post.deleted',
  COMMENT_DELETED: 'comment.deleted',
  COMMENT_UPDATED: 'comment.updated',
  FOLDER_DELETED: 'folder.deleted',
  REPORT_RESOLVED: 'report.resolved',
  MODERATION_NOTICE: 'moderation.notice',
  TICKET_REPLIED: 'ticket.replied',
  TICKET_CLOSED: 'ticket.closed',
  USER_DELETED: 'user.deleted',
} as const;

export type DomainEventName = (typeof DOMAIN_EVENTS)[keyof typeof DOMAIN_EVENTS];

export interface PostCreatedEvent {
  postId: string;
  authorId: string;
  tags: string[];
}

export interface PostLikedEvent {
  postId: string;
  postAuthorId: string;
  userId: string;
  tags: string[];
}

export interface PostUnlikedEvent {
  postId: string;
  postAuthorId: string;
  userId: string;
  tags: string[];
}

export interface PostSavedEvent {
  postId: string;
  postAuthorId: string;
  userId: string;
  tags: string[];
}

export interface PostUnsavedEvent {
  postId: string;
  postAuthorId: string;
  userId: string;
  tags: string[];
}

export interface PostSharedEvent {
  postId: string;
  postAuthorId: string;
  userId: string;
  tags: string[];
  conversationId: string;
}

export interface CommentCreatedEvent {
  commentId: string;
  postId: string;
  postAuthorId: string;
  authorId: string;
  /** Autor del comentario al que se responde; `null` si es un comentario raíz. */
  parentCommentAuthorId: string | null;
  /** Texto del comentario (recortado por quien lo consume) para el aviso. */
  body: string;
  /** Etiquetas de la publicación comentada (afinidad por temas en `ranking`). */
  tags: string[];
}

/** Un comentario se borró; `commentIds` incluye sus respuestas (se van en cascada). */
export interface CommentDeletedEvent {
  commentIds: string[];
}

/** El autor editó el texto de un comentario. */
export interface CommentUpdatedEvent {
  commentId: string;
  body: string;
}

/** Una publicación (o nota) se borró. */
export interface PostDeletedEvent {
  postId: string;
}

export interface MessageSentEvent {
  messageId: string;
  conversationId: string;
  senderId: string;
  recipientIds: string[];
}

export interface UserFollowedEvent {
  followerId: string;
  followedId: string;
  /** `true` si `followedId` ya seguía a `followerId`: el follow cierra un ciclo mutuo. */
  isFollowBack: boolean;
}

export interface UserUnfollowedEvent {
  followerId: string;
  followedId: string;
}

/**
 * Una cuenta se borró definitivamente (cierre pedido por el usuario y gracia vencida). Las filas
 * con FK ya cayeron por cascada; `notifications` (sin FK a propósito) limpia sus avisos.
 */
export interface UserDeletedEvent {
  userId: string;
}

/**
 * Una carpeta y todo su subárbol se borraron de la base. Lo consume `files` para limpiar los
 * binarios que quedaron en S3 (las filas ya se fueron por cascada, así que el payload lleva los
 * ids del subárbol completo: sin ellos nadie podría reconstruir qué borrar).
 */
export interface FolderDeletedEvent {
  userId: string;
  /** La carpeta borrada y todas sus descendientes, incluida ella misma. */
  folderIds: string[];
}

/** Un moderador resolvió un reporte: se avisa a quien lo hizo (sin detalle de la sanción). */
export interface ReportResolvedEvent {
  reportId: string;
  reporterId: string;
  /** `true` si se tomó una medida; `false` si se descartó. */
  actioned: boolean;
}

/** Aviso al dueño del contenido o la cuenta moderada. */
export interface ModerationNoticeEvent {
  recipientId: string;
  kind: 'CONTENT_HIDDEN' | 'WARNING';
  reportId: string;
  /** Publicación o nota afectada, si la hay. */
  postId?: string;
  /** Texto del moderador para el usuario (opcional). */
  message?: string;
}

/** El staff respondió un ticket. */
export interface TicketRepliedEvent {
  ticketId: string;
  userId: string;
  /** Id del mensaje: hace único el aviso por respuesta. */
  messageId: string;
  preview: string;
}

export interface TicketClosedEvent {
  ticketId: string;
  userId: string;
}
