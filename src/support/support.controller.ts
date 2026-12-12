import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { ApiCursorPaginatedResponse } from '../common/dto/cursor-pagination.dto';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { ALL_ROLES, Roles } from '../common/decorators/roles.decorator';
import {
  CreateTicketDto,
  TicketDetailDto,
  TicketDto,
  TicketListQueryDto,
  TicketMessageBodyDto,
} from './dto/ticket.dto';
import { SupportService } from './support.service';

/** Soporte del usuario: abrir una solicitud desde Configuración y seguir la conversación. */
@ApiTags('support')
@ApiBearerAuth()
@Roles(...ALL_ROLES)
@Controller('support/tickets')
export class SupportController {
  constructor(private readonly support: SupportService) {}

  @Post()
  @HttpCode(201)
  @ApiCreatedResponse({ type: TicketDetailDto })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateTicketDto) {
    return this.support.create(user.id, dto);
  }

  @Get()
  @ApiCursorPaginatedResponse(TicketDto)
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: TicketListQueryDto) {
    return this.support.listMine(user.id, query);
  }

  @Get(':id')
  @ApiOkResponse({ type: TicketDetailDto })
  get(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.support.getMine(user.id, id);
  }

  @Post(':id/messages')
  @HttpCode(200)
  @ApiOkResponse({ type: TicketDetailDto })
  reply(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: TicketMessageBodyDto,
  ) {
    return this.support.replyAsUser(user.id, id, dto.body);
  }

  @Post(':id/close')
  @HttpCode(200)
  @ApiOkResponse({ type: TicketDetailDto })
  close(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.support.closeMine(user.id, id);
  }
}
