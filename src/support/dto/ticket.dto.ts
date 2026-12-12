import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { TicketCategory, TicketStatus } from '@prisma/client';
import { IsEnum, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { CursorPaginationDto } from '../../common/dto/cursor-pagination.dto';
import { ReportPartyDto } from '../../reports/dto/report.dto';

export const TICKET_SUBJECT_MAX = 120;
export const TICKET_BODY_MAX = 2000;

export class CreateTicketDto {
  @ApiProperty({ minLength: 3, maxLength: TICKET_SUBJECT_MAX })
  @IsString()
  @MinLength(3)
  @MaxLength(TICKET_SUBJECT_MAX)
  subject: string;

  @ApiPropertyOptional({ enum: TicketCategory, default: TicketCategory.OTHER })
  @IsOptional()
  @IsEnum(TicketCategory)
  category?: TicketCategory;

  @ApiProperty({ minLength: 1, maxLength: TICKET_BODY_MAX })
  @IsString()
  @MinLength(1)
  @MaxLength(TICKET_BODY_MAX)
  body: string;
}

export class TicketMessageBodyDto {
  @ApiProperty({ minLength: 1, maxLength: TICKET_BODY_MAX })
  @IsString()
  @MinLength(1)
  @MaxLength(TICKET_BODY_MAX)
  body: string;
}

export class TicketListQueryDto extends CursorPaginationDto {
  @ApiPropertyOptional({ enum: TicketStatus })
  @IsOptional()
  @IsEnum(TicketStatus)
  status?: TicketStatus;
}

export class TicketMessageDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  body: string;

  /** `true` si respondió el equipo de soporte (nunca se revela quién). */
  @ApiProperty()
  fromStaff: boolean;

  @ApiProperty()
  createdAt: Date;
}

export class TicketDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  subject: string;

  @ApiProperty({ enum: TicketCategory })
  category: TicketCategory;

  @ApiProperty({ enum: TicketStatus })
  status: TicketStatus;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  lastMessageAt: Date;

  @ApiProperty({ nullable: true, type: Date })
  closedAt: Date | null;

  /** Último mensaje, recortado, para la lista. */
  @ApiProperty()
  lastMessagePreview: string;
}

export class TicketDetailDto extends TicketDto {
  @ApiProperty({ type: () => [TicketMessageDto] })
  messages: TicketMessageDto[];
}

export class AdminTicketDto extends TicketDto {
  @ApiProperty({ type: () => ReportPartyDto, nullable: true })
  user: ReportPartyDto | null;
}

export class AdminTicketMessageDto extends TicketMessageDto {
  /** Quién del staff escribió (solo lo ve el staff). */
  @ApiProperty({ nullable: true, type: String })
  authorUsername: string | null;
}

export class AdminTicketDetailDto extends AdminTicketDto {
  @ApiProperty({ type: () => [AdminTicketMessageDto] })
  messages: AdminTicketMessageDto[];
}
