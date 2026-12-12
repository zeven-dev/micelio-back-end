import { forwardRef, Module } from '@nestjs/common';
import { PostsModule } from '../posts/posts.module';
import { SocialModule } from '../social/social.module';
import { StorageModule } from '../storage/storage.module';
import { AccountClosureService } from './account-closure.service';
import { UsersController } from './users.controller';
import { UserAccountsService } from './user-accounts.service';
import { UsersService } from './users.service';

// Sin Multer: desde la Fase 0.5 el avatar también se sube directo a S3 (presign + confirm),
// así que la API no recibe binarios. `UsersService` valida el peso contra `UPLOAD_MAX_AVATAR_MB`
// y, al confirmar, contra el tamaño real que reporta S3.
@Module({
  imports: [StorageModule, forwardRef(() => SocialModule), forwardRef(() => PostsModule)],
  controllers: [UsersController],
  providers: [UsersService, UserAccountsService, AccountClosureService],
  exports: [UsersService, UserAccountsService, AccountClosureService],
})
export class UsersModule {}
