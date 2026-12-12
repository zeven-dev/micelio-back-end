import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { AdminAuditAction, Role } from '@prisma/client';
import { AdminService } from '../admin/admin.service';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { ApiCursorPaginatedResponse } from '../common/dto/cursor-pagination.dto';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import {
  AdminTicketDetailDto,
  AdminTicketDto,
  TicketListQueryDto,
  TicketMessageBodyDto,
} from '../support/dto/ticket.dto';
import { SupportService } from '../support/support.service';

const TARGET = 'TICKET';

/**
 * Bandeja de soporte para el staff. ADMIN y SUPPORT atienden tickets sin grant (es el trabajo
 * de soporte: el usuario escribió para que lo lean); reabrir un ticket cerrado es solo ADMIN.
 * Responder y cerrar quedan en la auditoría.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.SUPPORT)
@Controller('admin/tickets')
export class AdminTicketsController {
  constructor(
    private readonly support: SupportService,
    private readonly adminService: AdminService,
  ) {}

  @Get()
  @ApiCursorPaginatedResponse(AdminTicketDto)
  list(@CurrentUser() actor: AuthenticatedUser, @Query() query: TicketListQueryDto) {
    return this.support.listForStaff(actor.id, query);
  }

  @Get(':id')
  @ApiOkResponse({ type: AdminTicketDetailDto })
  get(@CurrentUser() actor: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.support.getForStaff(actor.id, id);
  }

  @Post(':id/messages')
  @HttpCode(200)
  @ApiOkResponse({ type: AdminTicketDetailDto })
  async reply(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: TicketMessageBodyDto,
  ) {
    const result = await this.support.replyAsStaff(actor.id, id, actor.id, dto.body);
    await this.adminService.recordAction(
      actor.id,
      AdminAuditAction.TICKET_REPLIED,
      TARGET,
      id,
      null,
    );
    return result;
  }

  @Post(':id/close')
  @HttpCode(200)
  @ApiOkResponse({ type: AdminTicketDetailDto })
  async close(@CurrentUser() actor: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    const result = await this.support.closeAsStaff(actor.id, id, actor.id);
    await this.adminService.recordAction(
      actor.id,
      AdminAuditAction.TICKET_CLOSED,
      TARGET,
      id,
      null,
    );
    return result;
  }

  @Post(':id/reopen')
  @HttpCode(200)
  @Roles(Role.ADMIN)
  @ApiOkResponse({ type: AdminTicketDetailDto })
  async reopen(@CurrentUser() actor: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    const result = await this.support.reopen(actor.id, id);
    await this.adminService.recordAction(
      actor.id,
      AdminAuditAction.TICKET_REOPENED,
      TARGET,
      id,
      null,
    );
    return result;
  }
}
