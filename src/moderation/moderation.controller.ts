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
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Role, SupportScope } from '@prisma/client';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { ApiCursorPaginatedResponse } from '../common/dto/cursor-pagination.dto';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { AdminReportDto } from '../reports/dto/report.dto';
import {
  AdminReportDetailDto,
  BanUserDto,
  CreateSupportGrantDto,
  ReportsQueryDto,
  ResolveReportDto,
  ResolveReportResultDto,
  SupportGrantDto,
  SupportGrantsQueryDto,
  UnhideContentDto,
} from './dto/moderation.dto';
import { ModerationService } from './moderation.service';
import { RequireSupportScope, SupportScopeGuard } from './support-scope.guard';
import { SupportGrantsService } from './support-grants.service';
import { AdminReasonDto } from '../admin/dto/admin-user.dto';

/**
 * Cola de moderación. ADMIN siempre; SUPPORT solo con un grant vigente de `REPORTS`
 * (`SupportScopeGuard`). Qué medidas puede tomar cada rol lo decide `ModerationService`.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.SUPPORT)
@UseGuards(SupportScopeGuard)
@RequireSupportScope(SupportScope.REPORTS)
@Controller('admin/reports')
export class AdminReportsController {
  constructor(private readonly moderation: ModerationService) {}

  @Get()
  @ApiCursorPaginatedResponse(AdminReportDto)
  list(@CurrentUser() actor: AuthenticatedUser, @Query() query: ReportsQueryDto) {
    return this.moderation.list(actor, query);
  }

  @Get(':id')
  @ApiOkResponse({ type: AdminReportDetailDto })
  get(@CurrentUser() actor: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.moderation.get(actor, id);
  }

  @Post(':id/resolve')
  @HttpCode(200)
  @ApiOkResponse({ type: ResolveReportResultDto })
  resolve(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ResolveReportDto,
  ) {
    return this.moderation.resolve(actor, id, dto);
  }
}

/** Acciones solo ADMIN fuera de un reporte: mostrar contenido oculto y baja definitiva. */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin')
export class AdminModerationController {
  constructor(private readonly moderation: ModerationService) {}

  @Post('content/unhide')
  @HttpCode(200)
  unhide(@CurrentUser() actor: AuthenticatedUser, @Body() dto: UnhideContentDto) {
    return this.moderation.unhide(actor, dto.targetType, dto.targetId, dto.reason);
  }

  @Post('users/:id/ban')
  @HttpCode(200)
  async ban(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: BanUserDto,
  ) {
    await this.moderation.ban(actor, id, dto.reason);
    return { ok: true };
  }

  @Post('users/:id/unban')
  @HttpCode(200)
  async unban(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AdminReasonDto,
  ) {
    await this.moderation.unban(actor, id, dto.reason);
    return { ok: true };
  }
}

@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin/support-grants')
export class AdminSupportGrantsController {
  constructor(private readonly grants: SupportGrantsService) {}

  @Get()
  @ApiOkResponse({ type: [SupportGrantDto] })
  list(@CurrentUser() actor: AuthenticatedUser, @Query() query: SupportGrantsQueryDto) {
    return this.grants.list(actor.id, query.includeInactive === 'true');
  }

  @Post()
  @HttpCode(201)
  @ApiOkResponse({ type: SupportGrantDto })
  create(@CurrentUser() actor: AuthenticatedUser, @Body() dto: CreateSupportGrantDto) {
    return this.grants.create(actor.id, dto);
  }

  @Delete(':id')
  @ApiOkResponse({ type: SupportGrantDto })
  revoke(@CurrentUser() actor: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.grants.revoke(actor.id, id);
  }
}
