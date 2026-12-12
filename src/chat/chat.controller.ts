import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { ALL_ROLES, Roles } from '../common/decorators/roles.decorator';
import {
  ApiCursorPaginatedResponse,
  CursorPaginationDto,
} from '../common/dto/cursor-pagination.dto';
import { PresignResponseDto } from '../files/dto/presign-response.dto';
import { ChatService } from './chat.service';
import {
  ChatOkDto,
  ChatUnreadCountDto,
  ConversationDto,
  ConversationsQueryDto,
  DeletedMessageDto,
  MessageDto,
  OpenConversationDto,
  PresignChatImageDto,
  ReadDto,
  SendMessageDto,
} from './dto/chat.dto';

/** Mensajes directos. Todo es del usuario autenticado: ver `ChatService.requireParticipant`. */
@ApiTags('chat')
@ApiBearerAuth()
@Roles(...ALL_ROLES)
@Controller('chat')
export class ChatController {
  constructor(private readonly chatService: ChatService) {}

  @Get('conversations')
  @ApiCursorPaginatedResponse(ConversationDto)
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ConversationsQueryDto) {
    return this.chatService.listConversations(user.id, query);
  }

  @Post('conversations')
  @HttpCode(200)
  @ApiOkResponse({ type: ConversationDto })
  open(@CurrentUser() user: AuthenticatedUser, @Body() dto: OpenConversationDto) {
    return this.chatService.open(user.id, dto.userId);
  }

  @Get('unread-count')
  @ApiOkResponse({ type: ChatUnreadCountDto })
  unreadCount(@CurrentUser() user: AuthenticatedUser) {
    return this.chatService.unreadCount(user.id);
  }

  @Get('conversations/:id')
  @ApiOkResponse({ type: ConversationDto })
  get(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.chatService.getConversation(user.id, id);
  }

  @Get('conversations/:id/messages')
  @ApiCursorPaginatedResponse(MessageDto)
  messages(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: CursorPaginationDto,
  ) {
    return this.chatService.listMessages(user.id, id, query);
  }

  @Post('conversations/:id/messages')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOkResponse({ type: MessageDto })
  send(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SendMessageDto,
  ) {
    return this.chatService.send(user.id, id, dto);
  }

  @Post('conversations/:id/images/presign')
  @HttpCode(200)
  @ApiOkResponse({ type: PresignResponseDto })
  presign(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PresignChatImageDto,
  ) {
    return this.chatService.presignImage(user.id, id, dto);
  }

  @Post('conversations/:id/read')
  @HttpCode(200)
  @ApiOkResponse({ type: ReadDto })
  read(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.chatService.markRead(user.id, id);
  }

  @Post('conversations/:id/accept')
  @HttpCode(200)
  @ApiOkResponse({ type: ConversationDto })
  accept(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.chatService.accept(user.id, id);
  }

  @Post('conversations/:id/decline')
  @HttpCode(200)
  @ApiOkResponse({ type: ChatOkDto })
  decline(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.chatService.decline(user.id, id);
  }

  @Delete('messages/:id')
  @ApiOkResponse({ type: DeletedMessageDto })
  deleteMessage(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.chatService.deleteMessage(user.id, id);
  }
}
