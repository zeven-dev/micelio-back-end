import { Module } from '@nestjs/common';
import { PostsModule } from '../posts/posts.module';
import { RankingModule } from '../ranking/ranking.module';
import { UsersModule } from '../users/users.module';
import { SearchController } from './search.controller';
import { SearchService } from './search.service';

@Module({
  imports: [UsersModule, PostsModule, RankingModule],
  controllers: [SearchController],
  providers: [SearchService],
})
export class SearchModule {}
