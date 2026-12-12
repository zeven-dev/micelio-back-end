import { ForbiddenException, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { AccountStatus, Role } from '@prisma/client';
import { Cron } from '@nestjs/schedule';
import { DOMAIN_EVENTS, UserDeletedEvent } from '../events/domain-events';
import { PrismaService } from '../prisma/prisma.service';
import { STORAGE_SERVICE, StorageService } from '../storage/storage.service';
import { userPrefix } from '../storage/storage-keys';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Cierre definitivo de la cuenta por su dueño (Configuración → "Cerrar cuenta").
 *
 * 1. `close`: la cuenta pasa a `CLOSED` con `deletionScheduledAt` = ahora + gracia
 *    (`ACCOUNT_DELETION_GRACE_DAYS`) y se cierran todas sus sesiones (`tokenVersion++`). Queda
 *    oculta de inmediato (`activeAccountWhere`, `canViewContentOf`, perfil `404`).
 * 2. `reactivate`: iniciar sesión **dentro** de la gracia la devuelve a `ACTIVE`.
 * 3. `purgeDue` (job diario): pasada la fecha borra los archivos de S3 (`users/{id}/`) y la fila
 *    del usuario; la cascada de la base se lleva sus carpetas, publicaciones, follows, chats…
 *    El evento `user.deleted` limpia lo que no tiene FK (avisos).
 *
 * Solo `Role.USER` puede cerrar su cuenta: la baja de un admin/soporte es decisión de otro admin.
 */
@Injectable()
export class AccountClosureService {
  private readonly logger = new Logger(AccountClosureService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly eventEmitter: EventEmitter2,
    @Inject(STORAGE_SERVICE) private readonly storageService: StorageService,
  ) {}

  private get graceDays(): number {
    return this.configService.get<number>('retention.accountDeletionGraceDays') ?? 30;
  }

  /** Cierra la cuenta y devuelve la fecha del borrado definitivo. */
  async close(userId: string, now: Date = new Date()): Promise<Date> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { role: true },
    });
    if (user.role !== Role.USER) {
      throw new ForbiddenException(
        'Las cuentas de administración y soporte no se cierran desde aquí',
      );
    }
    const scheduledAt = new Date(now.getTime() + this.graceDays * MS_PER_DAY);
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        status: AccountStatus.CLOSED,
        deletionScheduledAt: scheduledAt,
        suspendedUntil: null,
        statusReason: null,
        tokenVersion: { increment: 1 },
      },
    });
    return scheduledAt;
  }

  /** Vuelve una cuenta `CLOSED` a `ACTIVE` (solo se llama dentro de la gracia). */
  async reactivate(userId: string): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: { status: AccountStatus.ACTIVE, deletionScheduledAt: null },
    });
  }

  /** ¿Sigue vigente la gracia de una cuenta cerrada? */
  isWithinGrace(user: { deletionScheduledAt: Date | null }, now: Date = new Date()): boolean {
    return user.deletionScheduledAt !== null && user.deletionScheduledAt.getTime() > now.getTime();
  }

  /** Borra las cuentas cerradas cuya gracia venció. Tolera fallos por cuenta. */
  async purgeDue(now: Date = new Date(), batch = 50): Promise<number> {
    const due = await this.prisma.user.findMany({
      where: {
        status: AccountStatus.CLOSED,
        deletionScheduledAt: { lte: now },
        role: Role.USER,
      },
      orderBy: { deletionScheduledAt: 'asc' },
      take: batch,
      select: { id: true },
    });
    let purged = 0;
    for (const { id } of due) {
      try {
        // Archivos primero: sin la fila ya nadie sabría qué prefijo limpiar. Si S3 falla, la
        // cuenta queda `CLOSED` y el job reintenta mañana.
        await this.storageService.deleteByPrefix(userPrefix(id));
        await this.prisma.user.delete({ where: { id } });
        this.eventEmitter.emit(DOMAIN_EVENTS.USER_DELETED, {
          userId: id,
        } satisfies UserDeletedEvent);
        purged += 1;
      } catch (error) {
        this.logger.error(`No se pudo borrar la cuenta ${id}: ${String(error)}`);
      }
    }
    return purged;
  }

  /** Job diario (03:30 del servidor). Idempotente. */
  @Cron('30 3 * * *')
  async runPurgeJob(): Promise<void> {
    try {
      const purged = await this.purgeDue();
      if (purged > 0) this.logger.log(`Cuentas cerradas borradas definitivamente: ${purged}`);
    } catch (error) {
      this.logger.error(`El borrado de cuentas cerradas falló: ${String(error)}`);
    }
  }
}
