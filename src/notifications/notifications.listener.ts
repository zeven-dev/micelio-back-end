import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { NotificationType } from '@prisma/client';
import {
  CommentCreatedEvent,
  CommentDeletedEvent,
  CommentUpdatedEvent,
  DOMAIN_EVENTS,
  ModerationNoticeEvent,
  PostDeletedEvent,
  UserDeletedEvent,
  PostLikedEvent,
  PostUnlikedEvent,
  ReportResolvedEvent,
  TicketClosedEvent,
  TicketRepliedEvent,
  UserFollowedEvent,
  UserUnfollowedEvent,
} from '../events/domain-events';
import { NotificationsService, toPreview } from './notifications.service';
import { SYSTEM_ACTOR_ID } from './system-notifications';

/**
 * Traduce eventos de dominio en avisos. Todo handler captura sus errores: un fallo aquí nunca
 * debe afectar a quien produjo el evento (dar like, seguir, comentar ya se completó).
 */
@Injectable()
export class NotificationsListener {
  private readonly logger = new Logger(NotificationsListener.name);

  constructor(private readonly notifications: NotificationsService) {}

  @OnEvent(DOMAIN_EVENTS.USER_FOLLOWED)
  onFollowed(event: UserFollowedEvent): Promise<void> {
    return this.safe('user.followed', async () => {
      const { followerId, followedId, isFollowBack } = event;
      if (!isFollowBack) {
        await this.notifications.create({
          recipientId: followedId,
          actorId: followerId,
          type: NotificationType.FOLLOW,
          dedupeKey: `follow:${followerId}`,
        });
        return;
      }
      // Cierra el ciclo mutuo: avisa a ambas partes.
      await this.notifications.create({
        recipientId: followedId,
        actorId: followerId,
        type: NotificationType.FOLLOW_BACK,
        dedupeKey: `follow_back:${followerId}`,
      });
      await this.notifications.create({
        recipientId: followerId,
        actorId: followedId,
        type: NotificationType.MUTUAL,
        dedupeKey: `mutual:${followedId}`,
      });
    });
  }

  @OnEvent(DOMAIN_EVENTS.USER_UNFOLLOWED)
  onUnfollowed(event: UserUnfollowedEvent): Promise<void> {
    return this.safe('user.unfollowed', () =>
      this.notifications.removeFollowNotifications(event.followerId, event.followedId),
    );
  }

  @OnEvent(DOMAIN_EVENTS.POST_LIKED)
  onLiked(event: PostLikedEvent): Promise<void> {
    return this.safe('post.liked', async () => {
      await this.notifications.create({
        recipientId: event.postAuthorId,
        actorId: event.userId,
        type: NotificationType.LIKE,
        postId: event.postId,
        dedupeKey: likeKey(event.postId, event.userId),
      });
    });
  }

  @OnEvent(DOMAIN_EVENTS.POST_UNLIKED)
  onUnliked(event: PostUnlikedEvent): Promise<void> {
    return this.safe('post.unliked', () =>
      this.notifications.removeByDedupeKey(event.postAuthorId, likeKey(event.postId, event.userId)),
    );
  }

  @OnEvent(DOMAIN_EVENTS.COMMENT_CREATED)
  onCommented(event: CommentCreatedEvent): Promise<void> {
    return this.safe('comment.created', async () => {
      const preview = toPreview(event.body);
      const base = {
        actorId: event.authorId,
        postId: event.postId,
        commentId: event.commentId,
        preview,
      };
      if (event.parentCommentAuthorId) {
        await this.notifications.create({
          ...base,
          recipientId: event.parentCommentAuthorId,
          type: NotificationType.REPLY,
          dedupeKey: `reply:${event.commentId}`,
        });
      }
      // El dueño del post recibe `COMMENT`, salvo que ya reciba `REPLY` por ser el autor del
      // comentario respondido: nunca dos avisos por el mismo comentario.
      if (event.postAuthorId !== event.parentCommentAuthorId) {
        await this.notifications.create({
          ...base,
          recipientId: event.postAuthorId,
          type: NotificationType.COMMENT,
          dedupeKey: `comment:${event.commentId}`,
        });
      }
    });
  }

  @OnEvent(DOMAIN_EVENTS.COMMENT_DELETED)
  onCommentDeleted(event: CommentDeletedEvent): Promise<void> {
    return this.safe('comment.deleted', () =>
      this.notifications.removeByComments(event.commentIds),
    );
  }

  @OnEvent(DOMAIN_EVENTS.COMMENT_UPDATED)
  onCommentUpdated(event: CommentUpdatedEvent): Promise<void> {
    return this.safe('comment.updated', () =>
      this.notifications.updatePreview(event.commentId, event.body),
    );
  }

  @OnEvent(DOMAIN_EVENTS.POST_DELETED)
  onPostDeleted(event: PostDeletedEvent): Promise<void> {
    return this.safe('post.deleted', () => this.notifications.removeByPost(event.postId));
  }

  // Avisos de sistema (admin etapa 2): el actor es `SYSTEM_ACTOR_ID`; el cliente recibe `actor: null`.

  @OnEvent(DOMAIN_EVENTS.REPORT_RESOLVED)
  onReportResolved(event: ReportResolvedEvent): Promise<void> {
    return this.safe('report.resolved', async () => {
      await this.notifications.create({
        recipientId: event.reporterId,
        actorId: SYSTEM_ACTOR_ID,
        type: NotificationType.REPORT_UPDATE,
        refId: event.reportId,
        dedupeKey: `report:${event.reportId}`,
        // `ACTIONED` / `DISMISSED`: el cliente elige el texto; nunca se detalla la sanción.
        preview: event.actioned ? 'ACTIONED' : 'DISMISSED',
      });
    });
  }

  @OnEvent(DOMAIN_EVENTS.MODERATION_NOTICE)
  onModerationNotice(event: ModerationNoticeEvent): Promise<void> {
    return this.safe('moderation.notice', async () => {
      await this.notifications.create({
        recipientId: event.recipientId,
        actorId: SYSTEM_ACTOR_ID,
        type:
          event.kind === 'WARNING'
            ? NotificationType.MODERATION_WARNING
            : NotificationType.CONTENT_HIDDEN,
        refId: event.reportId,
        postId: event.postId,
        dedupeKey: `moderation:${event.kind}:${event.reportId}`,
        preview: event.message ? toPreview(event.message) : undefined,
      });
    });
  }

  @OnEvent(DOMAIN_EVENTS.TICKET_REPLIED)
  onTicketReplied(event: TicketRepliedEvent): Promise<void> {
    return this.safe('ticket.replied', async () => {
      await this.notifications.create({
        recipientId: event.userId,
        actorId: SYSTEM_ACTOR_ID,
        type: NotificationType.TICKET_REPLY,
        refId: event.ticketId,
        dedupeKey: `ticket_reply:${event.messageId}`,
        preview: toPreview(event.preview),
      });
    });
  }

  @OnEvent(DOMAIN_EVENTS.TICKET_CLOSED)
  onTicketClosed(event: TicketClosedEvent): Promise<void> {
    return this.safe('ticket.closed', async () => {
      await this.notifications.create({
        recipientId: event.userId,
        actorId: SYSTEM_ACTOR_ID,
        type: NotificationType.TICKET_CLOSED,
        refId: event.ticketId,
        dedupeKey: `ticket_closed:${event.ticketId}:${Date.now()}`,
      });
    });
  }

  /** Una cuenta se borró definitivamente: sus avisos (propios y los que causó) no tienen FK. */
  @OnEvent(DOMAIN_EVENTS.USER_DELETED)
  onUserDeleted(event: UserDeletedEvent): Promise<void> {
    return this.safe('user.deleted', () => this.notifications.removeByUser(event.userId));
  }

  private async safe(eventName: string, handler: () => Promise<void>): Promise<void> {
    try {
      await handler();
    } catch (error) {
      this.logger.error(`No se pudo procesar ${eventName}: ${(error as Error).message}`);
    }
  }
}

function likeKey(postId: string, actorId: string): string {
  return `like:${postId}:${actorId}`;
}
