/**
 * Todas las constantes del feed v2 (afinidad, popularidad y topes). Un solo lugar: ajustar el
 * algoritmo es cambiar números aquí. Las fórmulas viven en `rank.util.ts` y su contrato en
 * `docs/API-CONTRACTS.md` ("Afinidad y ranking").
 */

/** Pesos de cada señal sobre la afinidad (un evento inverso resta el mismo peso). */
export const AFFINITY_WEIGHTS = {
  like: 1,
  comment: 2,
  save: 3,
  share: 2,
  /** Seguir solo suma a la afinidad hacia la persona (`UserAffinity`), nunca a etiquetas. */
  follow: 5,
} as const;

/** Vida media de la afinidad, en días: cada 90 días sin interactuar el valor se reduce a la mitad. */
export const AFFINITY_HALF_LIFE_DAYS = 90;

/** Pesos de la popularidad: `E = likes + 2·comentarios + 3·guardados` (de otras personas). */
export const POPULARITY_WEIGHTS = {
  like: 1,
  comment: 2,
  save: 3,
} as const;

/** Factor de `popHoras = min(tope, factor·log2(1 + E))`: E=1 → 4 h, E=7 → 12 h, E=63 → 24 h. */
export const POPULARITY_LOG_FACTOR_HOURS = 4;

/** Tope de cada componente del boost, en horas (1 punto de ranking = 1 hora de antigüedad). */
export const BOOST_CAPS_HOURS = {
  /** Boost fijo de los favoritos en el stream de seguidos. */
  favorite: 12,
  /** Afinidad hacia el autor. */
  author: 48,
  /** Suma de afinidades hacia las etiquetas del post. */
  tags: 24,
  popularity: 24,
} as const;

export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;

/** Tope del boost total (todas las señales juntas): un post nunca sube más de 96 h. */
export const MAX_BOOST_HOURS = 96;
export const MAX_BOOST_MS = MAX_BOOST_HOURS * HOUR_MS;

/** Filas leídas por lote al recolectar candidatos ordenados por `createdAt`. */
export const RANK_BATCH_SIZE = 100;

/**
 * Tope de filas que se escanean por stream y petición. Límite conocido: si un stream tiene más
 * de este número de posts "entre" la marca y lo que debería subir por afinidad, lo que quede
 * más allá no compite en esa página.
 */
export const RANK_SCAN_LIMIT = 1000;

/**
 * Tope duro mientras la página sigue vacía: se lee más allá de `RANK_SCAN_LIMIT` para no
 * devolver `items: []` con cursor (los clientes paginan al hacer scroll y quedarían quietos).
 */
export const RANK_SCAN_HARD_LIMIT = 10_000;
