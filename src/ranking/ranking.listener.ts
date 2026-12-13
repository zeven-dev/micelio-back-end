import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import {
  CommentCreatedEvent,
  DOMAIN_EVENTS,
  PostLikedEvent,
  PostSavedEvent,
  PostSharedEvent,
  PostUnlikedEvent,
  PostUnsavedEvent,
  UserFollowedEvent,
  UserUnfollowedEvent,
} from '../events/domain-events';
import { AffinityWriter } from './affinity-writer.service';
import { AFFINITY_WEIGHTS } from './ranking.constants';

/**
 * Traduce eventos de dominio en afinidad. Como en `notifications`, todo handler captura sus
 * errores: dar like, comentar o seguir ya se completó y nunca debe fallar por el ranking.
 * Interactuar con lo propio no cuenta (ni persona ni etiquetas).
 */
@Injectable()
export class RankingListener {
  private readonly logger = new Logger(RankingListener.name);

  constructor(private readonly writer: AffinityWriter) {}

  @OnEvent(DOMAIN_EVENTS.POST_LIKED)
  onLiked(event: PostLikedEvent): Promise<void> {
    return this.safe('post.liked', () =>
      this.apply(event.userId, event.postAuthorId, event.tags, AFFINITY_WEIGHTS.like),
    );
  }

  @OnEvent(DOMAIN_EVENTS.POST_UNLIKED)
  onUnliked(event: PostUnlikedEvent): Promise<void> {
    return this.safe('post.unliked', () =>
      this.apply(event.userId, event.postAuthorId, event.tags, -AFFINITY_WEIGHTS.like),
    );
  }

  @OnEvent(DOMAIN_EVENTS.POST_SAVED)
  onSaved(event: PostSavedEvent): Promise<void> {
    return this.safe('post.saved', () =>
      this.apply(event.userId, event.postAuthorId, event.tags, AFFINITY_WEIGHTS.save),
    );
  }

  @OnEvent(DOMAIN_EVENTS.POST_UNSAVED)
  onUnsaved(event: PostUnsavedEvent): Promise<void> {
    return this.safe('post.unsaved', () =>
      this.apply(event.userId, event.postAuthorId, event.tags, -AFFINITY_WEIGHTS.save),
    );
  }

  /** Aún no hay productor de `post.shared`: el listener queda listo para cuando exista. */
  @OnEvent(DOMAIN_EVENTS.POST_SHARED)
  onShared(event: PostSharedEvent): Promise<void> {
    return this.safe('post.shared', () =>
      this.apply(event.userId, event.postAuthorId, event.tags, AFFINITY_WEIGHTS.share),
    );
  }

  @OnEvent(DOMAIN_EVENTS.COMMENT_CREATED)
  onCommented(event: CommentCreatedEvent): Promise<void> {
    return this.safe('comment.created', () =>
      this.apply(event.authorId, event.postAuthorId, event.tags, AFFINITY_WEIGHTS.comment),
    );
  }

  /** Seguir suma solo hacia la persona: no hay etiquetas que acreditar. */
  @OnEvent(DOMAIN_EVENTS.USER_FOLLOWED)
  onFollowed(event: UserFollowedEvent): Promise<void> {
    return this.safe('user.followed', () =>
      this.apply(event.followerId, event.followedId, [], AFFINITY_WEIGHTS.follow),
    );
  }

  @OnEvent(DOMAIN_EVENTS.USER_UNFOLLOWED)
  onUnfollowed(event: UserUnfollowedEvent): Promise<void> {
    return this.safe('user.unfollowed', () =>
      this.apply(event.followerId, event.followedId, [], -AFFINITY_WEIGHTS.follow),
    );
  }

  private async apply(
    actorId: string,
    authorId: string,
    tags: string[],
    delta: number,
  ): Promise<void> {
    if (actorId === authorId) return;
    const now = new Date();
    await this.writer.applyAuthorDelta(actorId, authorId, delta, now);
    await this.writer.applyTagDeltas(actorId, tags, delta, now);
  }

  private async safe(event: string, handler: () => Promise<void>): Promise<void> {
    try {
      await handler();
    } catch (error) {
      this.logger.error(
        `No se pudo actualizar la afinidad (${event}): ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
