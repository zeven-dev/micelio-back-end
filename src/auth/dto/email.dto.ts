import { ApiProperty } from '@nestjs/swagger';
import { IsEmail } from 'class-validator';

/** Pedir un código: reenvío de verificación u olvido de contraseña. */
export class EmailDto {
  @ApiProperty({ example: 'user@example.com' })
  @IsEmail()
  email: string;
}
