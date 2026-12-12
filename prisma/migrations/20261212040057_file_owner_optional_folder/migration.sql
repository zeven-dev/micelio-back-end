-- Archivos con dueño propio y carpeta opcional (publicar sin carpeta, 2026-12-12).
-- 1) columna nullable, 2) backfill desde la carpeta, 3) NOT NULL.
ALTER TABLE "file_assets" ADD COLUMN "ownerId" TEXT;

UPDATE "file_assets" AS f
SET "ownerId" = fo."userId"
FROM "folders" AS fo
WHERE fo."id" = f."folderId";

ALTER TABLE "file_assets" ALTER COLUMN "ownerId" SET NOT NULL;
ALTER TABLE "file_assets" ALTER COLUMN "folderId" DROP NOT NULL;

-- CreateIndex
CREATE INDEX "file_assets_ownerId_idx" ON "file_assets"("ownerId");

-- AddForeignKey
ALTER TABLE "file_assets" ADD CONSTRAINT "file_assets_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
