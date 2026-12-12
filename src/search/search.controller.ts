import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiExtraModels,
  ApiOkResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { ALL_ROLES, Roles } from '../common/decorators/roles.decorator';
import {
  ApiCursorPaginatedResponse,
  CursorPaginationDto,
} from '../common/dto/cursor-pagination.dto';
import { PostResponseDto } from '../posts/dto/post-response.dto';
import { UserPublicView } from '../users/users.service';
import { SearchQueryDto } from './dto/search-query.dto';
import { SearchService } from './search.service';

// Escribir en el buscador dispara una petición por pausa: el tope global (100/min) se queda corto.
const SEARCH_THROTTLE = { default: { limit: 180, ttl: 60_000 } };

@ApiTags('search')
@ApiBearerAuth()
@Roles(...ALL_ROLES)
@Controller()
export class SearchController {
  constructor(private readonly searchService: SearchService) {}

  /** Búsqueda por pestañas: una `type` a la vez. Solo devuelve lo que el viewer puede ver. */
  @Get('search')
  @Throttle(SEARCH_THROTTLE)
  @ApiExtraModels(UserPublicView, PostResponseDto)
  @ApiOkResponse({
    description: '`type=users` → `UserPublic[]`; `type=posts|notes` → `Post[]`.',
    schema: {
      properties: {
        items: {
          type: 'array',
          items: {
            oneOf: [
              { $ref: getSchemaPath(UserPublicView) },
              { $ref: getSchemaPath(PostResponseDto) },
            ],
          },
        },
        nextCursor: { type: 'string', nullable: true },
      },
      required: ['items', 'nextCursor'],
    },
  })
  search(@CurrentUser() user: AuthenticatedUser, @Query() query: SearchQueryDto) {
    return this.searchService.search(user.id, query);
  }

  /** Cuadrícula de descubrimiento: publicaciones públicas recientes de cuentas que no sigues. */
  @Get('explore')
  @Throttle(SEARCH_THROTTLE)
  @ApiCursorPaginatedResponse(PostResponseDto)
  explore(@CurrentUser() user: AuthenticatedUser, @Query() query: CursorPaginationDto) {
    return this.searchService.explore(user.id, query);
  }
}
