import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

export class ChangePasswordDto {
  @ApiProperty({ example: 'S3cure-Password!' })
  @IsString()
  currentPassword: string;

  @ApiProperty({ example: 'N3w-S3cure-Password!' })
  @IsString()
  @MinLength(8)
  @MaxLength(72)
  newPassword: string;
}
