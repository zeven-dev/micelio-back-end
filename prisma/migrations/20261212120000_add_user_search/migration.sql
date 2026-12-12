-- Fase 9: búsqueda de usuarios por username/nombre (sin acentos, sin mayúsculas).
CREATE EXTENSION IF NOT EXISTS pg_trgm;

ALTER TABLE "users" ADD COLUMN "searchText" TEXT NOT NULL DEFAULT '';

-- Relleno de las cuentas existentes: misma normalización que `buildUserSearchText` (minúsculas,
-- sin acentos del español). `translate` basta aquí y evita depender de la extensión `unaccent`.
UPDATE "users"
SET "searchText" = regexp_replace(
  trim(translate(
    lower("username" || ' ' || coalesce("name", '')),
    'áàäâãéèëêíìïîóòöôõúùüûñç',
    'aaaaaeeeeiiiiooooouuuunc'
  )),
  '\s+', ' ', 'g'
);

CREATE INDEX "users_searchText_trgm_idx" ON "users" USING GIN ("searchText" gin_trgm_ops);
