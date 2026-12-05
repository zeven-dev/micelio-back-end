import { Injectable, Logger } from '@nestjs/common';
import { MailMessage, MailService } from './mail.service';

/**
 * Modo local: sin `BREVO_API_KEY` el correo no sale, se escribe en el log del servidor (así se
 * lee el código de verificación en desarrollo). Nunca se usa en producción: allí la clave es
 * obligatoria (`env.validation.ts`).
 */
@Injectable()
export class ConsoleMailService implements MailService {
  private readonly logger = new Logger('Mail');

  send(message: MailMessage): Promise<void> {
    this.logger.log(`Para: ${message.to} | Asunto: ${message.subject}\n${message.text}`);
    return Promise.resolve();
  }
}
