import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { TrashService } from './trash.service';

/** Job diario (03:00 del servidor): purga lo vencido de la papelera. Idempotente. */
@Injectable()
export class TrashPurgeJob {
  private readonly logger = new Logger(TrashPurgeJob.name);

  constructor(private readonly trashService: TrashService) {}

  @Cron('0 3 * * *')
  async run(): Promise<void> {
    try {
      const { posts, folders } = await this.trashService.purgeExpired();
      if (posts + folders > 0) {
        this.logger.log(`Papelera: purgadas ${posts} publicaciones y ${folders} carpetas`);
      }
    } catch (error) {
      this.logger.error(`La purga de la papelera falló: ${String(error)}`);
    }
  }
}
