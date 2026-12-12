import { Module } from '@nestjs/common';
import { AdminModule } from '../admin/admin.module';
import { ChatModule } from '../chat/chat.module';
import { PostsModule } from '../posts/posts.module';
import { ReportsModule } from '../reports/reports.module';
import { StorageModule } from '../storage/storage.module';
import { SupportModule } from '../support/support.module';
import { UsersModule } from '../users/users.module';
import { AdminTicketsController } from './admin-tickets.controller';
import {
  AdminModerationController,
  AdminReportsController,
  AdminSupportGrantsController,
} from './moderation.controller';
import { ModerationService } from './moderation.service';
import { SupportGrantsService } from './support-grants.service';
import { SupportScopeGuard } from './support-scope.guard';
import { TeardownService } from './teardown.service';

/** Admin etapa 2: cola de moderación, delegaciones a soporte, bandeja de tickets y baja definitiva. */
@Module({
  imports: [
    AdminModule,
    ChatModule,
    PostsModule,
    ReportsModule,
    StorageModule,
    SupportModule,
    UsersModule,
  ],
  controllers: [
    AdminReportsController,
    AdminModerationController,
    AdminSupportGrantsController,
    AdminTicketsController,
  ],
  providers: [ModerationService, SupportGrantsService, SupportScopeGuard, TeardownService],
})
export class ModerationModule {}
