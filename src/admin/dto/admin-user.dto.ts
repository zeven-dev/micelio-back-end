import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AccountStatus, AccountType, Role, VerificationSource } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsDate, IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';
import { CursorPaginationDto } from '../../common/dto/cursor-pagination.dto';

/** Query de `GET /api/admin/users`. */
export class AdminUsersQueryDto extends CursorPaginationDto {
  @ApiPropertyOptional({
    description:
      'Coincide sin distinguir mayúsculas con nombre, username o correo, y de forma exacta con ' +
      'la cédula.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ enum: Role })
  @IsOptional()
  @IsEnum(Role)
  role?: Role;

  @ApiPropertyOptional({
    enum: AccountStatus,
    description: 'Estado efectivo: una suspensión vencida cuenta como `ACTIVE`.',
  })
  @IsOptional()
  @IsEnum(AccountStatus)
  status?: AccountStatus;

  @ApiPropertyOptional({ enum: AccountType })
  @IsOptional()
  @IsEnum(AccountType)
  accountType?: AccountType;
}

/** Fila del listado de usuarios del panel. Incluye correo y cédula: solo la ve un ADMIN. */
export class AdminUserListItemDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  username: string;

  @ApiProperty()
  name: string;

  @ApiProperty()
  email: string;

  @ApiProperty()
  cedula: string;

  @ApiProperty({ nullable: true, type: String })
  avatarUrl: string | null;

  @ApiProperty({ enum: Role })
  role: Role;

  @ApiProperty({ enum: AccountType, nullable: true })
  accountType: AccountType | null;

  @ApiProperty({ enum: AccountType, nullable: true })
  requestedAccountType: AccountType | null;

  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  accountTypeRequestedAt: Date | null;

  @ApiProperty({
    enum: AccountStatus,
    description: 'Estado efectivo: una suspensión vencida se devuelve como `ACTIVE`.',
  })
  status: AccountStatus;

  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  suspendedUntil: Date | null;

  @ApiProperty({ nullable: true, type: String })
  statusReason: string | null;

  @ApiProperty()
  isVerified: boolean;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt: Date;

  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date-time',
    description: 'Última actividad con sesión (precisión de 5 minutos).',
  })
  lastSeenAt: Date | null;
}

export class AdminVerificationDto {
  @ApiProperty({ enum: VerificationSource })
  source: VerificationSource;

  @ApiProperty({ type: String, format: 'date-time' })
  startsAt: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  expiresAt: Date;

  @ApiProperty({ nullable: true, type: String })
  grantedById: string | null;
}

/** Ficha de usuario del panel. */
export class AdminUserDetailDto extends AdminUserListItemDto {
  @ApiProperty({ nullable: true, type: String })
  bio: string | null;

  @ApiProperty()
  isPublic: boolean;

  @ApiProperty({ type: () => AdminVerificationDto, nullable: true })
  verification: AdminVerificationDto | null;

  @ApiProperty()
  postsCount: number;

  @ApiProperty()
  notesCount: number;

  @ApiProperty()
  followersCount: number;

  @ApiProperty()
  followingCount: number;
}

/** Motivo opcional de una acción; queda en la auditoría. */
export class AdminReasonDto {
  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class UpdateUserRoleDto extends AdminReasonDto {
  @ApiProperty({ enum: Role, example: Role.SUPPORT })
  @IsEnum(Role)
  role: Role;
}

export class SuspendUserDto {
  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'Fin de la suspensión; debe ser futura. Al llegar, la cuenta vuelve sola.',
  })
  @Type(() => Date)
  @IsDate()
  until: Date;

  @ApiProperty({ maxLength: 500, description: 'Motivo; el usuario lo ve al intentar entrar.' })
  @IsString()
  @MaxLength(500)
  reason: string;
}

export class GrantVerificationDto extends AdminReasonDto {
  @ApiProperty({ type: String, format: 'date-time', description: 'Vencimiento; debe ser futuro.' })
  @Type(() => Date)
  @IsDate()
  expiresAt: Date;
}
