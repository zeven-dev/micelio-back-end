export const MAIL_SERVICE = Symbol('MAIL_SERVICE');

export interface MailMessage {
  to: string;
  subject: string;
  /** Texto plano: siempre se envía, también como respaldo del HTML. */
  text: string;
  html: string;
}

/**
 * Envío de correo transaccional. El proveedor vive detrás de esta interfaz para poder
 * cambiarlo (Brevo hoy, SES u otro mañana) sin tocar a quien envía. Ver `src/mail/AGENTS.md`.
 */
export interface MailService {
  send(message: MailMessage): Promise<void>;
}
