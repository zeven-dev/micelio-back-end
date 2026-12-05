import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, Matches } from 'class-validator';

export class VerifyEmailDto {
  @ApiProperty({ example: 'user@example.com' })
  @IsEmail()
  email: string;

  @ApiProperty({ example: '042917', description: 'Código de 6 dígitos enviado por correo.' })
  @Matches(/^[0-9]{6}$/, { message: 'El código tiene 6 dígitos' })
  code: string;
}
