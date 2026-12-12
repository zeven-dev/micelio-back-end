import { Module } from '@nestjs/common';
import { AdminModule } from '../admin/admin.module';
import { SocialModule } from '../social/social.module';
import { StorageModule } from '../storage/storage.module';
import { UsersModule } from '../users/users.module';
import { ChatAdminController } from './chat-admin.controller';
import { ChatController } from './chat.controller';
import { ChatService } from './chat.service';

@Module({
  imports: [UsersModule, SocialModule, StorageModule, AdminModule],
  controllers: [ChatController, ChatAdminController],
  providers: [ChatService],
  exports: [ChatService],
})
export class ChatModule {}
