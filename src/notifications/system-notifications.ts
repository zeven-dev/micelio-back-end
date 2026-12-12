import { NotificationType } from '@prisma/client';

/** Actor de los avisos de sistema (reportes, moderación, soporte): no es ningún usuario. */
export const SYSTEM_ACTOR_ID = '00000000-0000-0000-0000-000000000000';
/** Tipos de aviso sin actor humano: el cliente recibe `actor: null`. */
export const SYSTEM_NOTIFICATION_TYPES: NotificationType[] = [
  NotificationType.REPORT_UPDATE,
  NotificationType.CONTENT_HIDDEN,
  NotificationType.MODERATION_WARNING,
  NotificationType.TICKET_REPLY,
  NotificationType.TICKET_CLOSED,
];
