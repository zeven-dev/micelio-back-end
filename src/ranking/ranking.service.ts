import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { effective } from './rank.util';

/**
 * API de **lectura** del módulo: afinidades efectivas (ya decaídas a `now`) para ordenar feed,
 * explore y búsqueda. Solo devuelve entradas con valor > 0. La escritura es privada del módulo
 * (`AffinityWriter`, usado únicamente por `RankingListener`).
 */
@Injectable()
export class RankingService {
  constructor(private readonly prisma: PrismaService) {}

  /** `effA` del viewer hacia cada autor/cuenta de `authorIds` (un solo query). */
  async getAuthorAffinities(
    viewerId: string,
    authorIds: string[],
    now: Date,
  ): Promise<Map<string, number>> {
    const result = new Map<string, number>();
    const ids = [...new Set(authorIds)].filter((id) => id !== viewerId);
    if (ids.length === 0) return result;
    const rows = await this.prisma.userAffinity.findMany({
      where: { userId: viewerId, targetUserId: { in: ids } },
      select: { targetUserId: true, score: true, updatedAt: true },
    });
    for (const row of rows) {
      const value = effective(row.score, row.updatedAt, now);
      if (value > 0) result.set(row.targetUserId, value);
    }
    return result;
  }

  /** `effT` del viewer hacia cada etiqueta de `tags` (un solo query). */
  async getTagAffinities(
    viewerId: string,
    tags: string[],
    now: Date,
  ): Promise<Map<string, number>> {
    const result = new Map<string, number>();
    const unique = [...new Set(tags)];
    if (unique.length === 0) return result;
    const rows = await this.prisma.userTagAffinity.findMany({
      where: { userId: viewerId, tag: { in: unique } },
      select: { tag: true, score: true, updatedAt: true },
    });
    for (const row of rows) {
      const value = effective(row.score, row.updatedAt, now);
      if (value > 0) result.set(row.tag, value);
    }
    return result;
  }
}
