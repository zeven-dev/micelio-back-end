import { Module } from '@nestjs/common';
import { FoldersModule } from '../folders/folders.module';
import { PostsModule } from '../posts/posts.module';
import { TrashController } from './trash.controller';
import { TrashPurgeJob } from './trash-purge.job';
import { TrashService } from './trash.service';

@Module({
  imports: [PostsModule, FoldersModule],
  controllers: [TrashController],
  providers: [TrashService, TrashPurgeJob],
})
export class TrashModule {}
