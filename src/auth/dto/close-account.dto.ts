import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

export class CloseAccountDto {
  @ApiProperty({ description: 'Contraseña actual: confirma que la persona es la dueña.' })
  @IsString()
  @MinLength(1)
  @MaxLength(72)
  password: string;
}

export class CloseAccountResponseDto {
  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'Cuándo se borran para siempre la cuenta y sus archivos si no se reactiva.',
  })
  scheduledDeletionAt: string;
}
