import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsString, Matches, MaxLength, MinLength } from 'class-validator';

export class ResetPasswordDto {
  @ApiProperty({ example: 'user@example.com' })
  @IsEmail()
  email: string;

  @ApiProperty({ example: '042917', description: 'Código de 6 dígitos enviado por correo.' })
  @Matches(/^[0-9]{6}$/, { message: 'El código tiene 6 dígitos' })
  code: string;

  @ApiProperty({ example: 'N3w-S3cure-Password!' })
  @IsString()
  @MinLength(8)
  @MaxLength(72)
  newPassword: string;
}
