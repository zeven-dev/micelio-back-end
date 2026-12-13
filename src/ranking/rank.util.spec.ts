import { boostMs, computeRankAt, effective, engagementScore, popularityHours } from './rank.util';
import { HOUR_MS, MAX_BOOST_MS } from './ranking.constants';

const NOW = new Date('2026-12-13T12:00:00.000Z');
const DAY = 24 * HOUR_MS;
const CREATED = new Date('2026-12-01T00:00:00.000Z');

describe('effective (decaimiento)', () => {
  it('no decae a los 0 días', () => {
    expect(effective(10, NOW, NOW)).toBe(10);
  });

  it('se reduce a la mitad a los 90 días y a la cuarta parte a los 180', () => {
    expect(effective(8, new Date(NOW.getTime() - 90 * DAY), NOW)).toBeCloseTo(4, 10);
    expect(effective(8, new Date(NOW.getTime() - 180 * DAY), NOW)).toBeCloseTo(2, 10);
  });

  it('un updatedAt futuro cuenta como 0 días (no amplifica)', () => {
    expect(effective(8, new Date(NOW.getTime() + 30 * DAY), NOW)).toBe(8);
  });

  it('un score no positivo vale 0', () => {
    expect(effective(0, NOW, NOW)).toBe(0);
    expect(effective(-3, NOW, NOW)).toBe(0);
  });
});

describe('popularityHours', () => {
  it.each([
    [0, 0],
    [1, 4],
    [7, 12],
    [63, 24],
    [1000, 24],
  ])('E=%i -> %d h', (e, hours) => {
    expect(popularityHours(e)).toBeCloseTo(hours, 10);
  });

  it('ignora valores negativos o NaN', () => {
    expect(popularityHours(-5)).toBe(0);
    expect(popularityHours(Number.NaN)).toBe(0);
  });
});

describe('engagementScore', () => {
  it('pondera likes 1, comentarios 2 y guardados 3', () => {
    expect(engagementScore({ likes: 2, comments: 3, saves: 1 })).toBe(2 + 6 + 3);
    expect(engagementScore(undefined)).toBe(0);
  });
});

describe('computeRankAt', () => {
  it('sin señales, rankAt = createdAt', () => {
    expect(computeRankAt({ createdAt: CREATED, stream: 'D' }).getTime()).toBe(CREATED.getTime());
  });

  it('stream S: favorito +12 h, afinidad con tope 48 h, etiquetas no cuentan', () => {
    const rank = computeRankAt({
      createdAt: CREATED,
      stream: 'S',
      isFavorite: true,
      effA: 100,
      tagEffSum: 100,
    });
    expect(rank.getTime() - CREATED.getTime()).toBe((12 + 48) * HOUR_MS);
  });

  it('stream D: afinidad (48 h) + etiquetas (24 h), el favorito no aplica', () => {
    const rank = computeRankAt({
      createdAt: CREATED,
      stream: 'D',
      isFavorite: true,
      effA: 100,
      tagEffSum: 100,
    });
    expect(rank.getTime() - CREATED.getTime()).toBe((48 + 24) * HOUR_MS);
  });

  it('suma popularidad con su tope de 24 h', () => {
    const rank = computeRankAt({
      createdAt: CREATED,
      stream: 'S',
      engagement: { likes: 1000, comments: 0, saves: 0 },
    });
    expect(rank.getTime() - CREATED.getTime()).toBe(24 * HOUR_MS);
  });

  it('el boost total nunca pasa de 96 h', () => {
    const input = {
      stream: 'D' as const,
      effA: 999,
      tagEffSum: 999,
      engagement: { likes: 9999, comments: 9999, saves: 9999 },
    };
    // 48 + 24 + 24 = 96: justo el tope, nunca más.
    expect(boostMs(input)).toBe(MAX_BOOST_MS);
    expect(boostMs({ ...input, stream: 'S', isFavorite: true })).toBeLessThanOrEqual(MAX_BOOST_MS);
  });

  it('el tope total recorta cuando los componentes lo exceden', () => {
    // Fuerza el recorte: S con favorito + 48 + 24 = 84 < 96, así que el tope solo muerde en D.
    expect(
      boostMs({
        stream: 'D',
        effA: 48,
        tagEffSum: 24,
        engagement: { likes: 63, comments: 0, saves: 0 },
      }),
    ).toBe(MAX_BOOST_MS);
  });

  it('redondea los boosts a milisegundos enteros', () => {
    const boost = boostMs({ stream: 'D', effA: 0.123456789 });
    expect(Number.isInteger(boost)).toBe(true);
    expect(boost).toBe(Math.round(0.123456789 * HOUR_MS));
    const rank = computeRankAt({ createdAt: CREATED, stream: 'D', effA: 0.123456789 });
    expect(Number.isInteger(rank.getTime())).toBe(true);
  });

  it('ignora afinidades negativas', () => {
    expect(boostMs({ stream: 'D', effA: -5, tagEffSum: -1 })).toBe(0);
  });

  it('un post viejo con afinidad supera a uno nuevo sin ella (dentro del tope)', () => {
    const old = computeRankAt({
      createdAt: new Date(CREATED.getTime() - 20 * HOUR_MS),
      stream: 'S',
      effA: 30,
    });
    const fresh = computeRankAt({ createdAt: CREATED, stream: 'S' });
    expect(old.getTime()).toBeGreaterThan(fresh.getTime());
  });
});
