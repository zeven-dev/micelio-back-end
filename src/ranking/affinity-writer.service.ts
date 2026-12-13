import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AFFINITY_HALF_LIFE_DAYS } from './ranking.constants';

/**
 * Única vía de escritura de las tablas de afinidad (no se exporta del módulo). Cada escritura
 * es un upsert **atómico** decay-then-add en SQL: el score guardado se decae hasta `now` y se le
 * suma el delta, con piso 0. No hay lectura previa en JS, así que dos eventos concurrentes del
 * mismo par no se pisan.
 */
@Injectable()
export class AffinityWriter {
  constructor(private readonly prisma: PrismaService) {}

  async applyAuthorDelta(
    userId: string,
    targetUserId: string,
    delta: number,
    now: Date,
  ): Promise<void> {
    if (userId === targetUserId || delta === 0) return;
    await this.prisma.$executeRaw`
      INSERT INTO "user_affinities" ("userId", "targetUserId", "score", "updatedAt")
      VALUES (${userId}, ${targetUserId}, GREATEST(0, ${delta}::double precision), (${now}::timestamptz AT TIME ZONE 'UTC'))
      ON CONFLICT ("userId", "targetUserId") DO UPDATE SET
        "score" = GREATEST(0, "user_affinities"."score"
          * POWER(0.5, GREATEST(0, EXTRACT(EPOCH FROM ((${now}::timestamptz AT TIME ZONE 'UTC') - "user_affinities"."updatedAt")) / 86400.0)
            / ${AFFINITY_HALF_LIFE_DAYS}::double precision)
          + ${delta}::double precision),
        "updatedAt" = (${now}::timestamptz AT TIME ZONE 'UTC')`;
  }

  async applyTagDeltas(userId: string, tags: string[], delta: number, now: Date): Promise<void> {
    const unique = [...new Set(tags)];
    if (unique.length === 0 || delta === 0) return;
    await this.prisma.$executeRaw`
      INSERT INTO "user_tag_affinities" ("userId", "tag", "score", "updatedAt")
      SELECT ${userId}, t, GREATEST(0, ${delta}::double precision), (${now}::timestamptz AT TIME ZONE 'UTC')
      FROM unnest(${unique}::text[]) AS t
      ON CONFLICT ("userId", "tag") DO UPDATE SET
        "score" = GREATEST(0, "user_tag_affinities"."score"
          * POWER(0.5, GREATEST(0, EXTRACT(EPOCH FROM ((${now}::timestamptz AT TIME ZONE 'UTC') - "user_tag_affinities"."updatedAt")) / 86400.0)
            / ${AFFINITY_HALF_LIFE_DAYS}::double precision)
          + ${delta}::double precision),
        "updatedAt" = (${now}::timestamptz AT TIME ZONE 'UTC')`;
  }
}
