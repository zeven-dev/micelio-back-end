import { ApiProperty } from '@nestjs/swagger';

export enum TrashItemType {
  POST = 'POST',
  NOTE = 'NOTE',
  FOLDER = 'FOLDER',
}

export class TrashItemDto {
  @ApiProperty({ enum: TrashItemType })
  type: TrashItemType;

  @ApiProperty()
  id: string;

  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Título de la nota, nombre de la carpeta o inicio de la descripción del post.',
  })
  title: string | null;

  @ApiProperty({ nullable: true, type: String, description: 'Miniatura firmada, si hay imagen.' })
  thumbnailUrl: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  deletedAt: Date;

  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'Cuándo se borra para siempre (`deletedAt` + días de retención).',
  })
  purgeAt: Date;
}

export class TrashListDto {
  @ApiProperty({ type: [TrashItemDto] })
  items: TrashItemDto[];

  @ApiProperty({ description: 'Días que se conserva lo borrado antes de purgarlo.' })
  retentionDays: number;
}
