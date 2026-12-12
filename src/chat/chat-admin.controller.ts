import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import {
  ApiCursorPaginatedResponse,
  CursorPaginationDto,
} from '../common/dto/cursor-pagination.dto';
import { ChatService } from './chat.service';
import { AdminConversationDto, AdminMessageDto } from './dto/chat.dto';

/**
 * Lectura de chats ajenos para soporte y moderación. **Solo ADMIN** (no SUPPORT), solo lectura y
 * cada consulta (primera página) queda en la auditoría como `CHAT_VIEWED`.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin/chat')
export class ChatAdminController {
  constructor(private readonly chatService: ChatService) {}

  @Get('users/:userId/conversations')
  @ApiCursorPaginatedResponse(AdminConversationDto)
  conversations(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Query() query: CursorPaginationDto,
  ) {
    return this.chatService.adminListConversations(admin.id, userId, query);
  }

  @Get('conversations/:id/messages')
  @ApiCursorPaginatedResponse(AdminMessageDto)
  messages(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: CursorPaginationDto,
  ) {
    return this.chatService.adminListMessages(admin.id, id, query);
  }
}
