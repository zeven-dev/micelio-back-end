import { forwardRef, Module } from '@nestjs/common';
import { PostsModule } from '../posts/posts.module';
import { UsersModule } from '../users/users.module';
import { NotificationHydrator } from './adapters/notification-hydrator';
import { NOTIFICATION_CHANNELS } from './channels/notification-channel';
import { NotificationsController } from './notifications.controller';
import { NotificationsListener } from './notifications.listener';
import { NotificationsService } from './notifications.service';

// Nadie importa este módulo: escucha eventos y expone su API de lectura. Las únicas
// dependencias hacia otros dominios son las del `NotificationHydrator` (ver su doc).
// Canales de entrega extra (push): la lista está vacía en v1; ver `channels/notification-channel.ts`.
@Module({
  imports: [forwardRef(() => UsersModule), forwardRef(() => PostsModule)],
  controllers: [NotificationsController],
  providers: [
    NotificationsService,
    NotificationsListener,
    NotificationHydrator,
    { provide: NOTIFICATION_CHANNELS, useValue: [] },
  ],
})
export class NotificationsModule {}
