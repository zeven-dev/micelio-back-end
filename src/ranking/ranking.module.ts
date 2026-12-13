import { Module } from '@nestjs/common';
import { AffinityWriter } from './affinity-writer.service';
import { RankingListener } from './ranking.listener';
import { RankingService } from './ranking.service';

// `ranking` no importa `posts` ni `users`: escucha eventos y expone solo lectura. El escritor de
// afinidad (`AffinityWriter`) no se exporta: ningún otro módulo puede alterar las tablas.
@Module({
  providers: [RankingService, AffinityWriter, RankingListener],
  exports: [RankingService],
})
export class RankingModule {}
