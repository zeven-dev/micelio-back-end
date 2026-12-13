import {
  AFFINITY_HALF_LIFE_DAYS,
  BOOST_CAPS_HOURS,
  DAY_MS,
  HOUR_MS,
  MAX_BOOST_MS,
  POPULARITY_LOG_FACTOR_HOURS,
  POPULARITY_WEIGHTS,
} from './ranking.constants';

/** Conteos de interacciones de **otras** personas sobre un post (el autor no cuenta). */
export interface EngagementCounts {
  likes: number;
  comments: number;
  saves: number;
}

export type RankStream = 'S' | 'D';

export interface RankInput {
  createdAt: Date;
  /** `S`: seguidos + propio (favorito suma, etiquetas no). `D`: descubrimiento/explore/búsqueda. */
  stream: RankStream;
  isFavorite?: boolean;
  /** Afinidad efectiva viewer → autor (ya decaída). */
  effA?: number;
  /** Suma de afinidades efectivas del viewer hacia las etiquetas del post. */
  tagEffSum?: number;
  engagement?: EngagementCounts;
}

/**
 * Valor actual de una afinidad guardada: `score × 0.5^(días / vida media)`. Un `updatedAt` en el
 * futuro (reloj desfasado) cuenta como 0 días: nunca amplifica el score.
 */
export function effective(score: number, updatedAt: Date, now: Date): number {
  if (score <= 0) return 0;
  const days = Math.max(0, (now.getTime() - updatedAt.getTime()) / DAY_MS);
  return score * Math.pow(0.5, days / AFFINITY_HALF_LIFE_DAYS);
}

/** `E = likes + 2·comentarios + 3·guardados`. */
export function engagementScore(engagement?: EngagementCounts): number {
  if (!engagement) return 0;
  return (
    engagement.likes * POPULARITY_WEIGHTS.like +
    engagement.comments * POPULARITY_WEIGHTS.comment +
    engagement.saves * POPULARITY_WEIGHTS.save
  );
}

/** Horas de boost por popularidad: `min(24, 4·log2(1 + E))`. */
export function popularityHours(e: number): number {
  if (!(e > 0)) return 0;
  return Math.min(BOOST_CAPS_HOURS.popularity, POPULARITY_LOG_FACTOR_HOURS * Math.log2(1 + e));
}

const toMs = (hours: number): number => Math.round(hours * HOUR_MS);

/** Boost total en milisegundos, ya acotado a `MAX_BOOST_MS` (96 h). */
export function boostMs(input: Omit<RankInput, 'createdAt'>): number {
  const author = Math.min(BOOST_CAPS_HOURS.author, Math.max(0, input.effA ?? 0));
  const popularity = popularityHours(engagementScore(input.engagement));
  let total = toMs(author) + toMs(popularity);
  if (input.stream === 'S') {
    if (input.isFavorite) total += toMs(BOOST_CAPS_HOURS.favorite);
  } else {
    total += toMs(Math.min(BOOST_CAPS_HOURS.tags, Math.max(0, input.tagEffSum ?? 0)));
  }
  return Math.min(MAX_BOOST_MS, total);
}

/** Clave de orden del feed: `createdAt` desplazada por el boost (1 punto = 1 hora). */
export function computeRankAt(input: RankInput): Date {
  return new Date(input.createdAt.getTime() + boostMs(input));
}
