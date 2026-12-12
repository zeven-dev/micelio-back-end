import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ModerationAction, ReportStatus, ReportTargetType, SupportScope } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsDate,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { CursorPaginationDto } from '../../common/dto/cursor-pagination.dto';
import { PostResponseDto } from '../../posts/dto/post-response.dto';
import { AdminReportDto, ReportPartyDto } from '../../reports/dto/report.dto';

export class ReportsQueryDto extends CursorPaginationDto {
  @ApiPropertyOptional({ enum: ReportStatus, description: 'Por defecto `OPEN` (la cola).' })
  @IsOptional()
  @IsEnum(ReportStatus)
  status?: ReportStatus;

  @ApiPropertyOptional({ enum: ReportTargetType })
  @IsOptional()
  @IsEnum(ReportTargetType)
  targetType?: ReportTargetType;
}

export class ResolveReportDto {
  @ApiProperty({
    enum: ModerationAction,
    description:
      '`DISMISS` y `WARN`: ADMIN o SUPPORT con grant. `HIDE`, `SUSPEND` y `BAN`: solo ADMIN.',
  })
  @IsEnum(ModerationAction)
  action: ModerationAction;

  @ApiPropertyOptional({ maxLength: 500, description: 'Nota interna (queda en auditoría).' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @ApiPropertyOptional({
    maxLength: 300,
    description:
      'Mensaje para el usuario sancionado (`WARN`, `HIDE`); también es el motivo visible.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  userMessage?: string;

  @ApiPropertyOptional({ type: String, format: 'date-time', description: 'Fin de `SUSPEND`.' })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  until?: Date;
}

export class AdminReportDetailDto extends AdminReportDto {
  /** Publicación o nota reportada (aunque esté oculta). Solo cuando `targetType` es `POST`. */
  @ApiProperty({ type: () => PostResponseDto, nullable: true })
  post: PostResponseDto | null;
}

export class ResolveReportResultDto {
  @ApiProperty({ type: () => AdminReportDetailDto })
  report: AdminReportDetailDto;

  /** Otros reportes abiertos contra el mismo objetivo que se cerraron con la misma decisión. */
  @ApiProperty()
  closedSiblings: number;
}

export class UnhideContentDto {
  @ApiProperty({
    enum: [ReportTargetType.POST, ReportTargetType.COMMENT, ReportTargetType.MESSAGE],
  })
  @IsEnum(ReportTargetType)
  targetType: ReportTargetType;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  targetId: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class BanUserDto {
  @ApiProperty({ maxLength: 500, description: 'Motivo; el usuario lo ve al intentar entrar.' })
  @IsString()
  @MaxLength(500)
  reason: string;
}

export class CreateSupportGrantDto {
  @ApiProperty({ format: 'uuid', description: 'Cuenta con rol SUPPORT.' })
  @IsUUID()
  supportUserId: string;

  @ApiPropertyOptional({ enum: SupportScope, default: SupportScope.REPORTS })
  @IsOptional()
  @IsEnum(SupportScope)
  scope?: SupportScope;

  @ApiPropertyOptional({ default: 30, minimum: 1, maximum: 90, description: 'Días de vigencia.' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(90)
  days?: number;
}

export class SupportGrantsQueryDto {
  @ApiPropertyOptional({
    enum: ['true', 'false'],
    description:
      'Incluir vencidas y revocadas. Texto (no booleano): la conversión implícita de Nest convertiría "false" en true.',
  })
  @IsOptional()
  @IsIn(['true', 'false'])
  includeInactive?: 'true' | 'false';
}

export class SupportGrantDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ enum: SupportScope })
  scope: SupportScope;

  @ApiProperty({ type: () => ReportPartyDto, nullable: true })
  supportUser: ReportPartyDto | null;

  @ApiProperty()
  expiresAt: Date;

  @ApiProperty({ nullable: true, type: Date })
  revokedAt: Date | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  active: boolean;
}
