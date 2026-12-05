import { ApiProperty } from '@nestjs/swagger';

/**
 * El registro ya no inicia sesión: crea la cuenta y envía el código de verificación. Los tokens
 * llegan con `POST /api/auth/verify-email`.
 */
export class RegisterResponseDto {
  @ApiProperty({ example: 'user@example.com' })
  email: string;

  @ApiProperty({ example: true, enum: [true] })
  verificationRequired: true;
}
