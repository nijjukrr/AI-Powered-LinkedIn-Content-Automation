-- CreateEnum
CREATE TYPE "LinkedInConnectionStatus" AS ENUM ('CONNECTED', 'DISCONNECTED', 'EXPIRED', 'REVOKED');

-- CreateEnum
CREATE TYPE "LinkedInPublishStatus" AS ENUM ('DRAFT', 'READY_TO_PUBLISH', 'PUBLISHING', 'PUBLISHED', 'PUBLISH_FAILED');

-- CreateTable
CREATE TABLE "LinkedInConnection" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "linkedinMemberId" TEXT NOT NULL,
    "authorUrn" TEXT NOT NULL,
    "displayName" TEXT,
    "email" TEXT,
    "profileImageUrl" TEXT,
    "encryptedAccessToken" TEXT NOT NULL,
    "encryptedRefreshToken" TEXT,
    "keyVersion" TEXT NOT NULL DEFAULT 'v1',
    "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "tokenExpiresAt" TIMESTAMP(3) NOT NULL,
    "refreshTokenExpiresAt" TIMESTAMP(3),
    "status" "LinkedInConnectionStatus" NOT NULL DEFAULT 'CONNECTED',
    "disconnectedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LinkedInConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LinkedInOAuthState" (
    "stateHash" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "redirectAfter" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LinkedInOAuthState_pkey" PRIMARY KEY ("stateHash")
);

-- CreateTable
CREATE TABLE "LinkedInPublishRecord" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "generatedPostId" TEXT,
    "jobId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "authorUrn" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "hashtags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "imageStorageKey" TEXT,
    "linkedinImageUrn" TEXT,
    "linkedinPostUrn" TEXT,
    "linkedinPostUrl" TEXT,
    "status" "LinkedInPublishStatus" NOT NULL DEFAULT 'READY_TO_PUBLISH',
    "errorMessage" TEXT,
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LinkedInPublishRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LinkedInConnection_userId_key" ON "LinkedInConnection"("userId");

-- CreateIndex
CREATE INDEX "LinkedInConnection_linkedinMemberId_idx" ON "LinkedInConnection"("linkedinMemberId");

-- CreateIndex
CREATE INDEX "LinkedInConnection_status_idx" ON "LinkedInConnection"("status");

-- CreateIndex
CREATE INDEX "LinkedInOAuthState_userId_expiresAt_idx" ON "LinkedInOAuthState"("userId", "expiresAt");

-- CreateIndex
CREATE INDEX "LinkedInOAuthState_expiresAt_idx" ON "LinkedInOAuthState"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "LinkedInPublishRecord_userId_idempotencyKey_key" ON "LinkedInPublishRecord"("userId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "LinkedInPublishRecord_userId_createdAt_idx" ON "LinkedInPublishRecord"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "LinkedInPublishRecord_generatedPostId_idx" ON "LinkedInPublishRecord"("generatedPostId");

-- CreateIndex
CREATE INDEX "LinkedInPublishRecord_status_idx" ON "LinkedInPublishRecord"("status");

-- AddForeignKey
ALTER TABLE "LinkedInConnection" ADD CONSTRAINT "LinkedInConnection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LinkedInOAuthState" ADD CONSTRAINT "LinkedInOAuthState_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LinkedInPublishRecord" ADD CONSTRAINT "LinkedInPublishRecord_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LinkedInPublishRecord" ADD CONSTRAINT "LinkedInPublishRecord_generatedPostId_fkey" FOREIGN KEY ("generatedPostId") REFERENCES "GeneratedPost"("id") ON DELETE SET NULL ON UPDATE CASCADE;
