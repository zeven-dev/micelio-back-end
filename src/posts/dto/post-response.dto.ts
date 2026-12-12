import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { FileType, PostBlockType, PostKind, PostVisibility } from '@prisma/client';
import { UserPublicView } from '../../users/users.service';

/** Un medio de la publicación, con URL firmada y su vencimiento (nunca una URL cruda de S3). */
export class PostMediaResponseDto {
  @ApiProperty()
  id: string;

  /** Archivo de biblioteca de este medio: lo que hay que reenviar en `media[]` al editar. */
  @ApiProperty()
  fileAssetId: string;

  @ApiProperty()
  order: number;

  @ApiProperty({ enum: FileType })
  type: FileType;

  @ApiProperty()
  url: string;

  @ApiProperty()
  expiresAt: Date;

  /** Declarados por el cliente al publicar; nulos en audio/texto. Alimentan el masonry. */
  @ApiProperty({ nullable: true, type: Number })
  width: number | null;

  @ApiProperty({ nullable: true, type: Number })
  height: number | null;
}

/** Una imagen firmada suelta: la portada de una nota o la imagen de uno de sus bloques. */
export class PostImageResponseDto {
  /** Archivo de biblioteca: se reenvía tal cual al editar la nota, sin volver a elegir la imagen. */
  @ApiProperty()
  fileAssetId: string;

  @ApiProperty()
  url: string;

  @ApiProperty()
  expiresAt: Date;

  @ApiProperty({ nullable: true, type: Number })
  width: number | null;

  @ApiProperty({ nullable: true, type: Number })
  height: number | null;
}

/** Un bloque del cuerpo de una nota (Fase 4.6), en orden de lectura. */
export class PostBlockResponseDto {
  @ApiProperty()
  position: number;

  @ApiProperty({ enum: PostBlockType })
  type: PostBlockType;

  @ApiProperty({ nullable: true, type: String })
  text: string | null;

  @ApiProperty({ nullable: true, type: String })
  caption: string | null;

  @ApiProperty({ nullable: true, type: () => PostImageResponseDto })
  image: PostImageResponseDto | null;
}

/**
 * Forma exacta de `Post` en `docs/API-CONTRACTS.md`. `kind: MEDIA` trae `position`/`media`;
 * `kind: NOTE` los omite y trae `title`/`excerpt`/`cover`/`blocks` en su lugar — un cliente que
 * no conozca las notas debe ignorar los campos que no reconoce en vez de romperse.
 */
/** Aviso de moderación: la publicación está oculta para los demás. */
export class PostHiddenDto {
  @ApiProperty()
  at: Date;

  @ApiProperty({ nullable: true, type: String })
  reason: string | null;
}

export class PostResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ enum: PostKind })
  kind: PostKind;

  @ApiProperty({ type: () => UserPublicView })
  author: UserPublicView;

  @ApiProperty({ nullable: true, type: String })
  description: string | null;

  /** Presente solo si un moderador la ocultó: la ven su autor y los moderadores, nadie más. */
  @ApiPropertyOptional({ type: () => PostHiddenDto })
  hidden?: PostHiddenDto;

  @ApiProperty({ type: [String] })
  tags: string[];

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  viewerHasLiked: boolean;

  @ApiProperty()
  viewerHasSaved: boolean;

  /** **Solo** cuando el viewer es el autor; para cualquier otro el campo se omite. */
  @ApiPropertyOptional()
  likeCount?: number;

  @ApiProperty()
  commentCount: number;

  /** Solo en `kind: MEDIA`. */
  @ApiPropertyOptional()
  position?: number;

  /** Solo en `kind: MEDIA`. */
  @ApiPropertyOptional({ type: () => [PostMediaResponseDto] })
  media?: PostMediaResponseDto[];

  /** Solo en `kind: NOTE`. */
  @ApiPropertyOptional()
  title?: string;

  /** Solo en `kind: NOTE`: los primeros 200 caracteres del primer bloque PARAGRAPH, derivados
   * por el servidor. */
  @ApiPropertyOptional()
  excerpt?: string;

  /** Solo en `kind: NOTE`. `null` si el autor no eligió portada. */
  @ApiPropertyOptional({ nullable: true, type: () => PostImageResponseDto })
  cover?: PostImageResponseDto | null;

  /** Solo en `kind: NOTE`. */
  @ApiPropertyOptional({ type: () => [PostBlockResponseDto] })
  blocks?: PostBlockResponseDto[];

  /** Solo en `kind: NOTE`: quién puede ver la nota (las publicaciones `MEDIA` no lo traen). */
  @ApiPropertyOptional({ enum: PostVisibility })
  visibility?: PostVisibility;

  /** Solo en `kind: NOTE` con `visibility: GROUP` **y solo para el autor**: la audiencia elegida. */
  @ApiPropertyOptional({ type: () => [UserPublicView] })
  audience?: UserPublicView[];
}

/** Respuesta de `PATCH /api/posts/reorder`. */
export class ReorderResponseDto {
  @ApiProperty()
  reordered: boolean;
}
