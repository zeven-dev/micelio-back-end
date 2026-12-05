import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AdminAuditAction } from '@prisma/client';
import { IsEnum, IsOptional, IsUUID } from 'class-validator';
import { CursorPaginationDto } from '../../common/dto/cursor-pagination.dto';

export class AdminAuditQueryDto extends CursorPaginationDto {
  @ApiPropertyOptional({ description: 'Solo acciones de este admin.' })
  @IsOptional()
  @IsUUID()
  actorId?: string;

  @ApiPropertyOptional({ description: 'Solo acciones sobre este objetivo (p. ej. un usuario).' })
  @IsOptional()
  @IsUUID()
  targetId?: string;

  @ApiPropertyOptional({ enum: AdminAuditAction })
  @IsOptional()
  @IsEnum(AdminAuditAction)
  action?: AdminAuditAction;
}

export class AdminAuditEntryDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  actorId: string;

  @ApiProperty({
    nullable: true,
    type: String,
    description: '`username` actual del actor; `null` si la cuenta ya no existe.',
  })
  actorUsername: string | null;

  @ApiProperty({ enum: AdminAuditAction })
  action: AdminAuditAction;

  @ApiProperty({ example: 'USER' })
  targetType: string;

  @ApiProperty()
  targetId: string;

  @ApiProperty({
    nullable: true,
    type: String,
    description: '`username` actual del objetivo cuando es un usuario.',
  })
  targetUsername: string | null;

  @ApiProperty({ nullable: true, type: String })
  reason: string | null;

  @ApiProperty({
    nullable: true,
    type: 'object',
    additionalProperties: true,
    description: 'Antes/después de la acción, p. ej. `{ from: "USER", to: "SUPPORT" }`.',
  })
  metadata: Record<string, unknown> | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt: Date;
}
