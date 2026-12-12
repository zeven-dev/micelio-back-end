import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ConversationStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { CursorPaginationDto } from '../../common/dto/cursor-pagination.dto';
import { UserPublicView } from '../../users/users.service';

export const MESSAGE_MAX_LENGTH = 2000;
export const CHAT_BOXES = ['inbox', 'requests'] as const;
export type ChatBox = (typeof CHAT_BOXES)[number];

export class ChatImageDto {
  @ApiProperty({ description: 'URL firmada de lectura.' })
  url: string;

  @ApiProperty()
  expiresAt: Date;

  @ApiProperty({ nullable: true, type: Number })
  width: number | null;

  @ApiProperty({ nullable: true, type: Number })
  height: number | null;
}

/** Un mensaje eliminado llega como tombstone: `deleted: true`, sin `text` ni `image`. */
export class MessageDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  conversationId: string;

  @ApiProperty()
  senderId: string;

  @ApiProperty({ nullable: true, type: String })
  text: string | null;

  @ApiProperty({ nullable: true, type: () => ChatImageDto })
  image: ChatImageDto | null;

  @ApiProperty()
  deleted: boolean;

  @ApiProperty()
  createdAt: Date;
}

export class LastMessageDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  senderId: string;

  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Texto recortado; null si es solo imagen o está eliminado.',
  })
  text: string | null;

  @ApiProperty()
  hasImage: boolean;

  @ApiProperty()
  deleted: boolean;

  @ApiProperty()
  createdAt: Date;
}

export class ConversationDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ enum: ConversationStatus })
  status: ConversationStatus;

  @ApiProperty({ description: 'Solicitud de mensaje que recibí y aún no resuelvo.' })
  isRequest: boolean;

  @ApiProperty({ description: 'Solicitud que yo envié (el otro aún no la acepta).' })
  requestedByMe: boolean;

  @ApiProperty({ type: () => UserPublicView })
  peer: UserPublicView;

  @ApiProperty({ nullable: true, type: () => LastMessageDto })
  lastMessage: LastMessageDto | null;

  @ApiProperty({ description: 'Mensajes del otro sin leer.' })
  unreadCount: number;

  @ApiProperty({
    nullable: true,
    type: Date,
    description: 'Hasta cuándo leyó el otro; sirve para "Visto".',
  })
  peerLastReadAt: Date | null;

  @ApiProperty({ nullable: true, type: Date })
  lastMessageAt: Date | null;

  @ApiProperty({ description: 'false si el otro no está disponible o ya agoté mi solicitud.' })
  canSend: boolean;
}

export class ConversationsQueryDto extends CursorPaginationDto {
  @ApiPropertyOptional({ enum: CHAT_BOXES, default: 'inbox' })
  @IsOptional()
  @IsIn(CHAT_BOXES)
  box?: ChatBox;
}

export class OpenConversationDto {
  @ApiProperty({ description: 'Id del usuario con quien se quiere hablar.' })
  @IsUUID()
  userId: string;
}

export class SendMessageDto {
  @ApiPropertyOptional({ maxLength: MESSAGE_MAX_LENGTH })
  @IsOptional()
  @IsString()
  @MaxLength(MESSAGE_MAX_LENGTH)
  text?: string;

  @ApiPropertyOptional({ description: 'Key devuelta por `images/presign`, ya subida a S3.' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(512)
  imageKey?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20000)
  imageWidth?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20000)
  imageHeight?: number;
}

export class PresignChatImageDto {
  @ApiPropertyOptional({ example: 'foto.jpg' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  originalName?: string;

  @ApiProperty({ example: 'image/jpeg' })
  @IsString()
  @MinLength(1)
  mimeType: string;

  @ApiProperty({ example: 245678 })
  @IsInt()
  @Min(1)
  size: number;
}

export class ChatUnreadCountDto {
  @ApiProperty({ description: 'Conversaciones del inbox con mensajes sin leer.' })
  count: number;

  @ApiProperty({ description: 'Solicitudes de mensaje recibidas sin resolver.' })
  requests: number;
}

export class ReadDto {
  @ApiProperty()
  lastReadAt: Date;
}

export class DeletedMessageDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  deletedAt: Date;
}

export class ChatOkDto {
  @ApiProperty()
  ok: boolean;
}

/** Vista de admin: mismo mensaje pero con el contenido aunque esté eliminado. */
export class AdminMessageDto extends MessageDto {
  @ApiProperty({ nullable: true, type: Date })
  deletedAt: Date | null;
}

export class AdminConversationDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ enum: ConversationStatus })
  status: ConversationStatus;

  @ApiProperty({ type: () => [UserPublicView] })
  participants: UserPublicView[];

  @ApiProperty({ nullable: true, type: Date })
  lastMessageAt: Date | null;
}
