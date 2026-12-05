import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MailMessage, MailService } from './mail.service';

const BREVO_SEND_URL = 'https://api.brevo.com/v3/smtp/email';

/** Envía por la API HTTP de Brevo (`POST /v3/smtp/email`). Sin SDK: un `fetch` basta. */
@Injectable()
export class BrevoMailService implements MailService {
  private readonly logger = new Logger(BrevoMailService.name);

  constructor(private readonly config: ConfigService) {}

  async send(message: MailMessage): Promise<void> {
    const response = await fetch(BREVO_SEND_URL, {
      method: 'POST',
      headers: {
        'api-key': this.config.get<string>('mail.brevoApiKey')!,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        sender: {
          email: this.config.get<string>('mail.fromEmail'),
          name: this.config.get<string>('mail.fromName'),
        },
        to: [{ email: message.to }],
        subject: message.subject,
        textContent: message.text,
        htmlContent: message.html,
      }),
    });

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      this.logger.error(`Brevo respondió ${response.status}: ${body}`);
      throw new ServiceUnavailableException('No se pudo enviar el correo. Intenta de nuevo.');
    }
  }
}
