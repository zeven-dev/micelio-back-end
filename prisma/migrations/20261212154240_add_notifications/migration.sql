-- CreateEnum
CREATE TYPE "NotificationType" AS ENUM ('FOLLOW', 'FOLLOW_BACK', 'MUTUAL', 'LIKE', 'COMMENT', 'REPLY');

-- CreateTable
CREATE TABLE "notification_items" (
    "id" TEXT NOT NULL,
    "recipientId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "type" "NotificationType" NOT NULL,
    "postId" TEXT,
    "commentId" TEXT,
    "preview" TEXT,
    "dedupeKey" TEXT NOT NULL,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "notification_items_recipientId_createdAt_id_idx" ON "notification_items"("recipientId", "createdAt", "id");

-- CreateIndex
CREATE INDEX "notification_items_recipientId_readAt_idx" ON "notification_items"("recipientId", "readAt");

-- CreateIndex
CREATE INDEX "notification_items_postId_idx" ON "notification_items"("postId");

-- CreateIndex
CREATE UNIQUE INDEX "notification_items_recipientId_dedupeKey_key" ON "notification_items"("recipientId", "dedupeKey");
