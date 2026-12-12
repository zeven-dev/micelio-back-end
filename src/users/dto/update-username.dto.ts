import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsString, Matches } from 'class-validator';

/** Mismo formato que el registro (`RegisterDto.username`). Se normaliza a minúsculas. */
export class UpdateUsernameDto {
  @ApiProperty({ example: 'ada.lovelace' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsString()
  @Matches(/^[a-z0-9_.]{3,30}$/, {
    message: 'username debe tener 3-30 caracteres: minúsculas, dígitos, "_" o "."',
  })
  username: string;
}
