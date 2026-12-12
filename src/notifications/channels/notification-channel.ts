import { NotificationType } from '@prisma/client';

/** Lo que un canal de entrega necesita saber de un aviso recién creado. */
export interface DeliverableNotification {
  id: string;
  recipientId: string;
  actorId: string;
  type: NotificationType;
  postId: string | null;
  createdAt: Date;
}

/**
 * Gancho para entregar un aviso por otro medio además del centro de actividad (push móvil,
 * correo, socket…). v1 **no registra ninguno**: la lista `NOTIFICATION_CHANNELS` está vacía.
 *
 * Para agregar push: implementar esta interfaz en un provider (p. ej. `ExpoPushChannel`, que
 * leerá los tokens del dispositivo del destinatario) y declararlo en `NotificationsModule` con
 * `{ provide: NOTIFICATION_CHANNELS, useClass: ..., multi }` o ampliando el `useFactory`.
 * `deliver` es "mejor esfuerzo": el servicio captura y registra cualquier error para que un
 * canal caído nunca impida crear el aviso.
 */
export interface NotificationChannel {
  deliver(notification: DeliverableNotification): Promise<void>;
}

export const NOTIFICATION_CHANNELS = Symbol('NOTIFICATION_CHANNELS');
