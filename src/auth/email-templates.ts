import { EmailCodePurpose } from '@prisma/client';
import { MailMessage } from '../mail/mail.service';

const COPY: Record<EmailCodePurpose, { subject: string; intro: string }> = {
  EMAIL_VERIFICATION: {
    subject: 'Tu código para confirmar tu correo en Micelio',
    intro: 'Usa este código para confirmar tu correo y entrar a Micelio:',
  },
  PASSWORD_RESET: {
    subject: 'Tu código para restablecer tu contraseña de Micelio',
    intro: 'Usa este código para crear una contraseña nueva:',
  },
};

/** Correo con un código de un solo uso. Texto plano + HTML mínimo (sin imágenes externas). */
export function buildCodeEmail(
  purpose: EmailCodePurpose,
  user: { email: string; name: string | null },
  code: string,
  ttlMinutes: number,
): MailMessage {
  const { subject, intro } = COPY[purpose];
  const greeting = user.name ? `Hola, ${user.name}:` : 'Hola:';
  const outro = `El código vence en ${ttlMinutes} minutos. Si no fuiste tú, ignora este correo.`;
  const escapedGreeting = greeting.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

  return {
    to: user.email,
    subject,
    text: `${greeting}\n\n${intro}\n\n${code}\n\n${outro}`,
    html: `<p>${escapedGreeting}</p><p>${intro}</p><p style="font-size:28px;font-weight:700;letter-spacing:6px">${code}</p><p>${outro}</p>`,
  };
}
