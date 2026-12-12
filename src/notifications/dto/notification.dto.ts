import { ApiProperty } from '@nestjs/swagger';
import { NotificationType, PostKind } from '@prisma/client';
import { UserPublicView } from '../../users/users.service';

/** La publicación o nota a la que se refiere el aviso, reducida a lo que pinta la fila. */
export class NotificationPostDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ enum: PostKind })
  kind: PostKind;

  /** Miniatura firmada (imagen o portada); `null` si no hay imagen (video, audio, nota sin portada). */
  @ApiProperty({ nullable: true, type: String })
  thumbnailUrl: string | null;

  /** Solo notas. */
  @ApiProperty({ nullable: true, type: String })
  title: string | null;
}

export class NotificationDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ enum: NotificationType })
  type: NotificationType;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty({ nullable: true, type: Date })
  readAt: Date | null;

  /** `null` en los avisos de sistema (reporte, moderación, soporte). */
  @ApiProperty({ nullable: true, type: () => UserPublicView })
  actor: UserPublicView | null;

  @ApiProperty({ nullable: true, type: () => NotificationPostDto })
  post: NotificationPostDto | null;

  /** Id del reporte (`REPORT_UPDATE`, `CONTENT_HIDDEN`, `MODERATION_WARNING`) o del ticket (`TICKET_*`). */
  @ApiProperty({ nullable: true, type: String })
  refId: string | null;

  /** Texto (recortado) del comentario en `COMMENT`/`REPLY`, o del mensaje de soporte/moderación. */
  @ApiProperty({ nullable: true, type: String })
  commentPreview: string | null;
}

export class UnreadCountDto {
  @ApiProperty()
  count: number;
}

export class MarkAllReadDto {
  @ApiProperty({ description: 'Cuántos avisos pasaron de no leído a leído.' })
  updated: number;
}

export class MarkReadDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  readAt: Date;
}
