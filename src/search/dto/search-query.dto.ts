import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsString, MaxLength, MinLength } from 'class-validator';
import { CursorPaginationDto } from '../../common/dto/cursor-pagination.dto';

export const SEARCH_TYPES = ['users', 'posts', 'notes'] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];

/** Largo máximo de `q`: más no aporta y acota el costo del `LIKE`. */
export const MAX_SEARCH_LENGTH = 60;

export class SearchQueryDto extends CursorPaginationDto {
  @ApiProperty({
    description:
      'Texto a buscar (1–60 caracteres tras recortar espacios). Sin distinguir mayúsculas ni ' +
      'acentos. En `posts`/`notes`, `#etiqueta` busca solo por esa etiqueta.',
    minLength: 1,
    maxLength: MAX_SEARCH_LENGTH,
  })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_SEARCH_LENGTH)
  q: string;

  @ApiProperty({
    enum: SEARCH_TYPES,
    description:
      '`users` → `UserPublic`; `posts` → `Post` (`kind: MEDIA`); `notes` → `Post` (`kind: NOTE`).',
  })
  @IsIn(SEARCH_TYPES)
  type: SearchType;
}
