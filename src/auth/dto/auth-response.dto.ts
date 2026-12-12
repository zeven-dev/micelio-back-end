import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class UserResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  email: string;

  @ApiProperty({ nullable: true, type: String })
  name: string | null;
}

export class AuthResponseDto {
  @ApiProperty()
  accessToken: string;

  @ApiProperty({ type: () => UserResponseDto })
  user: UserResponseDto;

  @ApiPropertyOptional({
    description:
      'Solo en `login`: `true` si la cuenta estaba cerrada y este inicio de sesión la reactivó ' +
      '(dentro del periodo de gracia).',
  })
  reactivated?: boolean;
}
