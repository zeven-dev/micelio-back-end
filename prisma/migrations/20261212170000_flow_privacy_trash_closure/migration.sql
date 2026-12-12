-- CreateEnum
CREATE TYPE "PostVisibility" AS ENUM ('PUBLIC', 'FOLLOWERS', 'GROUP');

-- AlterEnum
ALTER TYPE "AccountStatus" ADD VALUE 'CLOSED';

-- DropIndex
DROP INDEX "folders_userId_parentId_name_key";

-- AlterTable
ALTER TABLE "folders" ADD COLUMN     "deletedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "posts" ADD COLUMN     "deletedAt" TIMESTAMP(3),
ADD COLUMN     "visibility" "PostVisibility" NOT NULL DEFAULT 'PUBLIC';

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "deletionScheduledAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "post_audiences" (
    "postId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "post_audiences_pkey" PRIMARY KEY ("postId","userId")
);

-- CreateIndex
CREATE INDEX "post_audiences_userId_idx" ON "post_audiences"("userId");

-- CreateIndex
CREATE INDEX "posts_authorId_deletedAt_idx" ON "posts"("authorId", "deletedAt");

-- CreateIndex
CREATE INDEX "posts_deletedAt_idx" ON "posts"("deletedAt");

-- CreateIndex
CREATE INDEX "users_status_deletionScheduledAt_idx" ON "users"("status", "deletionScheduledAt");

-- AddForeignKey
ALTER TABLE "post_audiences" ADD CONSTRAINT "post_audiences_postId_fkey" FOREIGN KEY ("postId") REFERENCES "posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_audiences" ADD CONSTRAINT "post_audiences_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Papelera de carpetas: el nombre debe ser único solo entre carpetas VIVAS (una carpeta en la
-- papelera conserva su nombre sin bloquear que se cree otra igual). Prisma no modela índices
-- parciales; mismo patrón que el índice de raíz de la migración 20260901000000.
DROP INDEX IF EXISTS "folders_userId_name_root_key";
CREATE UNIQUE INDEX "folders_userId_parentId_name_live_key"
  ON "folders"("userId", "parentId", "name") WHERE "deletedAt" IS NULL AND "parentId" IS NOT NULL;
CREATE UNIQUE INDEX "folders_userId_name_root_live_key"
  ON "folders"("userId", "name") WHERE "deletedAt" IS NULL AND "parentId" IS NULL;
