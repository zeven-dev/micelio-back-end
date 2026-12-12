import { buildUserSearchText, escapeLike, normalizeSearch } from './search-text.util';

describe('search-text.util', () => {
  it('quita acentos y mayúsculas', () => {
    expect(normalizeSearch('  ÑANDÚ   Gómez ')).toBe('nandu gomez');
  });

  it('une username y nombre; el nombre es opcional', () => {
    expect(buildUserSearchText('MaríaV', 'María Vélez')).toBe('mariav maria velez');
    expect(buildUserSearchText('ana', null)).toBe('ana');
  });

  it('escapa los comodines de LIKE', () => {
    expect(escapeLike('100%_a\\b')).toBe('100\\%\\_a\\\\b');
  });
});
