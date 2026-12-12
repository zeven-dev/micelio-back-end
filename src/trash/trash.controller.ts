import { Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { ALL_ROLES, Roles } from '../common/decorators/roles.decorator';
import { TrashListDto } from './dto/trash-item.dto';
import { TrashService } from './trash.service';

@ApiTags('trash')
@ApiBearerAuth()
@Roles(...ALL_ROLES)
@Controller('me/trash')
export class TrashController {
  constructor(private readonly trashService: TrashService) {}

  @Get()
  @ApiOkResponse({ type: TrashListDto })
  list(@CurrentUser() user: AuthenticatedUser): Promise<TrashListDto> {
    return this.trashService.list(user.id);
  }

  @Post('posts/:id/restore')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Publicación o nota restaurada.' })
  restorePost(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.trashService.restorePost(user.id, id);
  }

  @Post('folders/:id/restore')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Carpeta restaurada con su contenido.' })
  restoreFolder(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.trashService.restoreFolder(user.id, id);
  }

  @Delete('posts/:id')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Publicación o nota borrada para siempre.' })
  purgePost(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.trashService.purgePost(user.id, id);
  }

  @Delete('folders/:id')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Carpeta borrada para siempre.' })
  purgeFolder(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.trashService.purgeFolder(user.id, id);
  }
}
