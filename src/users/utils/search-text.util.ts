/**
 * Normaliza texto para buscar: minúsculas, sin acentos (`é`→`e`, `ñ`→`n`) y con los espacios
 * colapsados. La misma función normaliza lo que escribe quien busca y el `User.searchText` que
 * se guarda, así que "Ñandú", "nandu" y "NANDÚ" coinciden. La migración de la Fase 9 rellena
 * las cuentas existentes con el equivalente en SQL (`translate`).
 */
export function normalizeSearch(raw: string): string {
  return raw.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Valor de `User.searchText`: username y nombre normalizados, separados por un espacio. */
export function buildUserSearchText(username: string, name?: string | null): string {
  return normalizeSearch(`${username} ${name ?? ''}`);
}

/** Escapa `%`, `_` y `\` para usar texto del usuario dentro de un patrón `LIKE ... ESCAPE '\'`. */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}
