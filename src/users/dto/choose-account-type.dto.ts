import { ApiProperty } from '@nestjs/swagger';
import { AccountType } from '@prisma/client';
import { IsEnum, ValidateIf } from 'class-validator';

export class ChooseAccountTypeDto {
  @ApiProperty({
    enum: AccountType,
    nullable: true,
    description:
      'Tipo elegido. `TEACHER`, `DIRECTIVE` e `INSTITUTION` quedan como solicitud hasta que un ' +
      'admin los apruebe; el resto se aplica al instante. `null` quita el tipo.',
  })
  @ValidateIf((_, value) => value !== null)
  @IsEnum(AccountType)
  accountType: AccountType | null;
}
