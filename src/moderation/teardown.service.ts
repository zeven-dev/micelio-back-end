import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AccountStatus, AdminAuditAction } from '@prisma/client';
import { AdminService } from '../admin/admin.service';
import { STORAGE_SERVICE, StorageService } from '../storage/storage.service';
import { userPrefix } from '../storage/storage-keys';
import { SYSTEM_ACTOR_ID } from '../notifications/system-notifications';
import { UserAccountsService } from '../users/user-accounts.service';

const HOUR_MS = 60 * 60 * 1000;
const BATCH = 20;

/**
 * Desmonte programado de las cuentas dadas de baja (admin etapa 2): corre cada hora y procesa
 * las que cumplieron `teardownAt`. Primero S3 (idempotente), luego la base en una transacción:
 * si algo falla, la cuenta sigue pendiente y se reintenta en la siguiente pasada. Una baja
 * revertida (`unban`) deja de ser elegible. Desactivable con `TEARDOWN_JOB_ENABLED=false`.
 */
@Injectable()
export class TeardownService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TeardownService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly accounts: UserAccountsService,
    private readonly adminService: AdminService,
    private readonly configService: ConfigService,
    @Inject(STORAGE_SERVICE) private readonly storage: StorageService,
  ) {}

  onModuleInit(): void {
    const enabled = this.configService.get<string | boolean>('TEARDOWN_JOB_ENABLED') ?? true;
    if (String(enabled) === 'false' || process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.runDue(), HOUR_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Procesa las bajas vencidas; devuelve cuántas cuentas se desmontaron. */
  async runDue(now = new Date()): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let done = 0;
    try {
      const ids = await this.accounts.listDueTeardowns(now, BATCH);
      for (const id of ids) {
        try {
          // Se re-lee el estado justo antes: una reversión entre la lista y aquí lo cancela.
          const state = await this.accounts.getTeardownState(id);
          if (
            state?.status !== AccountStatus.BANNED ||
            !state.teardownAt ||
            state.teardownAt > now ||
            state.teardownDoneAt
          )
            continue;
          await this.storage.deleteByPrefix(userPrefix(id));
          await this.accounts.teardown(id);
          await this.adminService.recordAction(
            SYSTEM_ACTOR_ID,
            AdminAuditAction.USER_TEARDOWN,
            'USER',
            id,
            null,
          );
          done += 1;
        } catch (error) {
          this.logger.error(`Desmonte de ${id} falló: ${(error as Error).message}`);
        }
      }
    } finally {
      this.running = false;
    }
    return done;
  }
}
