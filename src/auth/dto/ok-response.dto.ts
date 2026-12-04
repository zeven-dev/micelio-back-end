import { ApiProperty } from '@nestjs/swagger';

/**
 * Respuesta neutra de los endpoints que no deben revelar si un correo existe
 * (reenviar código, olvidé mi contraseña) o que no devuelven datos (restablecer).
 */
export class OkResponseDto {
  @ApiProperty({ example: true, enum: [true] })
  ok: true;
}
