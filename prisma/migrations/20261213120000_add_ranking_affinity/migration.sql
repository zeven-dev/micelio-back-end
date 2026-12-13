-- CreateTable
CREATE TABLE "user_affinities" (
    "userId" TEXT NOT NULL,
    "targetUserId" TEXT NOT NULL,
    "score" DOUBLE PRECISION NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_affinities_pkey" PRIMARY KEY ("userId","targetUserId")
);

-- CreateTable
CREATE TABLE "user_tag_affinities" (
    "userId" TEXT NOT NULL,
    "tag" TEXT NOT NULL,
    "score" DOUBLE PRECISION NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_tag_affinities_pkey" PRIMARY KEY ("userId","tag")
);

-- CreateIndex
CREATE INDEX "user_affinities_targetUserId_idx" ON "user_affinities"("targetUserId");

-- AddForeignKey
ALTER TABLE "user_affinities" ADD CONSTRAINT "user_affinities_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_affinities" ADD CONSTRAINT "user_affinities_targetUserId_fkey" FOREIGN KEY ("targetUserId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_tag_affinities" ADD CONSTRAINT "user_tag_affinities_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Backfill de afinidad (feed v2): reproduce decay-then-add sobre las interacciones existentes.
-- Cada interaccion aporta `peso * 0.5^(edad_dias / 90)` (vida media de 90 dias); `updatedAt` = ahora
-- (UTC, como los demas timestamp(3) de Prisma). Se ignoran las interacciones con lo propio y con
-- publicaciones en la papelera; los comentarios ocultos no cuentan. Pesos: like 1, guardar 3,
-- comentar 2, seguir 5 (este ultimo solo hacia la persona, sin etiquetas).
INSERT INTO "user_affinities" ("userId", "targetUserId", "score", "updatedAt")
SELECT i."userId", i."targetUserId",
       SUM(i."weight" * POWER(0.5, GREATEST(0, EXTRACT(EPOCH FROM ((now() AT TIME ZONE 'UTC') - i."at")) / 86400.0) / 90.0)),
       (now() AT TIME ZONE 'UTC')
FROM (
  SELECT l."userId" AS "userId", p."authorId" AS "targetUserId", 1.0 AS "weight", l."createdAt" AS "at"
  FROM "likes" l JOIN "posts" p ON p."id" = l."postId"
  WHERE p."deletedAt" IS NULL AND l."userId" <> p."authorId"
  UNION ALL
  SELECT s."userId", p."authorId", 3.0, s."createdAt"
  FROM "saved_posts" s JOIN "posts" p ON p."id" = s."postId"
  WHERE p."deletedAt" IS NULL AND s."userId" <> p."authorId"
  UNION ALL
  SELECT c."authorId", p."authorId", 2.0, c."createdAt"
  FROM "comments" c JOIN "posts" p ON p."id" = c."postId"
  WHERE p."deletedAt" IS NULL AND c."hiddenAt" IS NULL AND c."authorId" <> p."authorId"
  UNION ALL
  SELECT f."followerId", f."followedId", 5.0, f."createdAt"
  FROM "follows" f
  WHERE f."followerId" <> f."followedId"
) i
GROUP BY i."userId", i."targetUserId";

INSERT INTO "user_tag_affinities" ("userId", "tag", "score", "updatedAt")
SELECT i."userId", i."tag",
       SUM(i."weight" * POWER(0.5, GREATEST(0, EXTRACT(EPOCH FROM ((now() AT TIME ZONE 'UTC') - i."at")) / 86400.0) / 90.0)),
       (now() AT TIME ZONE 'UTC')
FROM (
  SELECT l."userId" AS "userId", UNNEST(p."tags") AS "tag", 1.0 AS "weight", l."createdAt" AS "at"
  FROM "likes" l JOIN "posts" p ON p."id" = l."postId"
  WHERE p."deletedAt" IS NULL AND l."userId" <> p."authorId"
  UNION ALL
  SELECT s."userId", UNNEST(p."tags"), 3.0, s."createdAt"
  FROM "saved_posts" s JOIN "posts" p ON p."id" = s."postId"
  WHERE p."deletedAt" IS NULL AND s."userId" <> p."authorId"
  UNION ALL
  SELECT c."authorId", UNNEST(p."tags"), 2.0, c."createdAt"
  FROM "comments" c JOIN "posts" p ON p."id" = c."postId"
  WHERE p."deletedAt" IS NULL AND c."hiddenAt" IS NULL AND c."authorId" <> p."authorId"
) i
GROUP BY i."userId", i."tag";
