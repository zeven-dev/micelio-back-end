import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import {
  ApiCursorPaginatedResponse,
  CursorPaginationDto,
} from '../common/dto/cursor-pagination.dto';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { AdminService } from './admin.service';
import { AdminAuditEntryDto, AdminAuditQueryDto } from './dto/admin-audit.dto';
import {
  AdminReasonDto,
  AdminUserDetailDto,
  AdminUserListItemDto,
  AdminUsersQueryDto,
  GrantVerificationDto,
  SuspendUserDto,
  UpdateUserRoleDto,
} from './dto/admin-user.dto';

/**
 * Panel de administración, etapa 1. Todo es solo ADMIN: la delegación a SUPPORT por ámbito
 * (`SupportGrant`) llega en la etapa 2. Toda acción que cambia algo devuelve la ficha
 * actualizada y queda en la auditoría.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin')
export class AdminController {
  constructor(private readonly adminService: AdminService) {}

  @Get('users')
  @ApiCursorPaginatedResponse(AdminUserListItemDto)
  listUsers(@Query() query: AdminUsersQueryDto) {
    return this.adminService.listUsers(query);
  }

  @Get('users/:id')
  @ApiOkResponse({ type: AdminUserDetailDto })
  getUser(@CurrentUser() admin: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.adminService.getUser(id, admin.id);
  }

  @Patch('users/:id/role')
  @ApiOkResponse({ type: AdminUserDetailDto })
  changeRole(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateUserRoleDto,
  ) {
    return this.adminService.changeRole(admin.id, id, dto);
  }

  @Post('users/:id/suspend')
  @HttpCode(200)
  @ApiOkResponse({ type: AdminUserDetailDto })
  suspend(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SuspendUserDto,
  ) {
    return this.adminService.suspend(admin.id, id, dto);
  }

  @Post('users/:id/reactivate')
  @HttpCode(200)
  @ApiOkResponse({ type: AdminUserDetailDto })
  reactivate(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AdminReasonDto,
  ) {
    return this.adminService.reactivate(admin.id, id, dto.reason);
  }

  @Post('users/:id/verification')
  @HttpCode(200)
  @ApiOkResponse({ type: AdminUserDetailDto })
  grantVerification(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: GrantVerificationDto,
  ) {
    return this.adminService.grantVerification(admin.id, id, dto);
  }

  @Post('users/:id/verification/revoke')
  @HttpCode(200)
  @ApiOkResponse({ type: AdminUserDetailDto })
  revokeVerification(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AdminReasonDto,
  ) {
    return this.adminService.revokeVerification(admin.id, id, dto.reason);
  }

  @Get('account-type-requests')
  @ApiCursorPaginatedResponse(AdminUserListItemDto)
  listAccountTypeRequests(@Query() query: CursorPaginationDto) {
    return this.adminService.listAccountTypeRequests(query);
  }

  @Post('users/:id/account-type/approve')
  @HttpCode(200)
  @ApiOkResponse({ type: AdminUserDetailDto })
  approveAccountType(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AdminReasonDto,
  ) {
    return this.adminService.resolveAccountTypeRequest(admin.id, id, true, dto.reason);
  }

  @Post('users/:id/account-type/reject')
  @HttpCode(200)
  @ApiOkResponse({ type: AdminUserDetailDto })
  rejectAccountType(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AdminReasonDto,
  ) {
    return this.adminService.resolveAccountTypeRequest(admin.id, id, false, dto.reason);
  }

  @Get('audit')
  @ApiCursorPaginatedResponse(AdminAuditEntryDto)
  listAudit(@Query() query: AdminAuditQueryDto) {
    return this.adminService.listAudit(query);
  }
}
