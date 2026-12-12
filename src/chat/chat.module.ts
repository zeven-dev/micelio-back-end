import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AdminModule } from '../admin/admin.module';
import { SocialModule } from '../social/social.module';
import { StorageModule } from '../storage/storage.module';
import { UsersModule } from '../users/users.module';
import { ChatAdminController } from './chat-admin.controller';
import { ChatController } from './chat.controller';
import { ChatService } from './chat.service';
import { ChatGateway } from './realtime/chat.gateway';
import { ChatRealtimeService } from './realtime/chat-realtime.service';
import { SocketAuthService } from './realtime/socket-auth.service';

@Module({
  imports: [JwtModule.register({}), UsersModule, SocialModule, StorageModule, AdminModule],
  controllers: [ChatController, ChatAdminController],
  providers: [ChatService, ChatRealtimeService, SocketAuthService, ChatGateway],
  exports: [ChatService],
})
export class ChatModule {}
