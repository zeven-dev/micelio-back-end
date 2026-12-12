import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ModerationAction, ReportReason, ReportStatus, ReportTargetType } from '@prisma/client';
import { IsEnum, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

export const REPORT_DETAILS_MAX = 500;

export class CreateReportDto {
  @ApiProperty({ enum: ReportTargetType, description: 'Una nota se reporta como `POST`.' })
  @IsEnum(ReportTargetType)
  targetType: ReportTargetType;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  targetId: string;

  @ApiProperty({ enum: ReportReason })
  @IsEnum(ReportReason)
  reason: ReportReason;

  @ApiPropertyOptional({ maxLength: REPORT_DETAILS_MAX })
  @IsOptional()
  @IsString()
  @MaxLength(REPORT_DETAILS_MAX)
  details?: string;
}

export class ReportCreatedDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ enum: ReportStatus })
  status: ReportStatus;

  @ApiProperty()
  createdAt: Date;
}

/** Persona involucrada en un reporte, sin datos sensibles (nunca correo ni cédula). */
export class ReportPartyDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  username: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ nullable: true, type: String })
  avatarUrl: string | null;
}

export class AdminReportDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ enum: ReportTargetType })
  targetType: ReportTargetType;

  @ApiProperty()
  targetId: string;

  @ApiProperty({ enum: ReportReason })
  reason: ReportReason;

  @ApiProperty({ nullable: true, type: String })
  details: string | null;

  @ApiProperty({ enum: ReportStatus })
  status: ReportStatus;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty({ type: () => ReportPartyDto, nullable: true })
  reporter: ReportPartyDto | null;

  /** Dueño del contenido (o la cuenta reportada). */
  @ApiProperty({ type: () => ReportPartyDto, nullable: true })
  owner: ReportPartyDto | null;

  @ApiProperty({ enum: ModerationAction, nullable: true })
  action: ModerationAction | null;

  @ApiProperty({ nullable: true, type: String })
  resolutionNote: string | null;

  @ApiProperty({ nullable: true, type: Date })
  resolvedAt: Date | null;

  /** Cuántos reportes abiertos hay contra el mismo objetivo (incluye este). */
  @ApiProperty()
  openReportsOnTarget: number;

  /** El objetivo está oculto por moderación ahora mismo. */
  @ApiProperty()
  targetHidden: boolean;

  /** Copia del contenido al reportar. Para `MESSAGE` solo la ve un ADMIN (`null` para SUPPORT). */
  @ApiProperty({ nullable: true, type: 'object', additionalProperties: true })
  snapshot: Record<string, unknown> | null;
}
