import { PrismaService } from '../prisma/prisma.service';
import { RankingService } from './ranking.service';

const NOW = new Date('2026-12-13T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

describe('RankingService (lectura)', () => {
  const prisma = {
    userAffinity: { findMany: jest.fn() },
    userTagAffinity: { findMany: jest.fn() },
  };
  let service: RankingService;

  beforeEach(() => {
    jest.resetAllMocks();
    service = new RankingService(prisma as unknown as PrismaService);
  });

  it('afinidad hacia autores: decae por lote en una sola consulta y omite ceros', async () => {
    prisma.userAffinity.findMany.mockResolvedValue([
      { targetUserId: 'a', score: 8, updatedAt: new Date(NOW.getTime() - 90 * DAY) },
      { targetUserId: 'b', score: 0, updatedAt: NOW },
    ]);
    const result = await service.getAuthorAffinities('viewer', ['a', 'b', 'a', 'viewer'], NOW);
    expect(prisma.userAffinity.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.userAffinity.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'viewer', targetUserId: { in: ['a', 'b'] } } }),
    );
    expect(result.get('a')).toBeCloseTo(4, 10);
    expect(result.has('b')).toBe(false);
  });

  it('sin autores no consulta', async () => {
    expect((await service.getAuthorAffinities('viewer', [], NOW)).size).toBe(0);
    expect((await service.getAuthorAffinities('viewer', ['viewer'], NOW)).size).toBe(0);
    expect(prisma.userAffinity.findMany).not.toHaveBeenCalled();
  });

  it('afinidad hacia etiquetas: decae y deduplica las pedidas', async () => {
    prisma.userTagAffinity.findMany.mockResolvedValue([
      { tag: 'arte', score: 4, updatedAt: new Date(NOW.getTime() - 180 * DAY) },
    ]);
    const result = await service.getTagAffinities('viewer', ['arte', 'arte', 'foto'], NOW);
    expect(prisma.userTagAffinity.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'viewer', tag: { in: ['arte', 'foto'] } } }),
    );
    expect(result.get('arte')).toBeCloseTo(1, 10);
  });

  it('un updatedAt futuro cuenta como 0 días', async () => {
    prisma.userAffinity.findMany.mockResolvedValue([
      { targetUserId: 'a', score: 3, updatedAt: new Date(NOW.getTime() + 5 * DAY) },
    ]);
    expect((await service.getAuthorAffinities('viewer', ['a'], NOW)).get('a')).toBe(3);
  });

  it('sin etiquetas no consulta', async () => {
    expect((await service.getTagAffinities('viewer', [], NOW)).size).toBe(0);
    expect(prisma.userTagAffinity.findMany).not.toHaveBeenCalled();
  });
});
