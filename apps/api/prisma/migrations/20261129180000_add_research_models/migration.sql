-- CreateEnum
CREATE TYPE "ResearchMode" AS ENUM ('AUTO', 'MANUAL', 'COMBINED');

-- CreateEnum
CREATE TYPE "ResearchStatus" AS ENUM ('PENDING', 'IN_PROGRESS', 'COMPLETED', 'FAILED');

-- CreateTable
CREATE TABLE "ResearchSession" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "mode" "ResearchMode" NOT NULL DEFAULT 'AUTO',
    "status" "ResearchStatus" NOT NULL DEFAULT 'PENDING',
    "summary" TEXT,
    "findings" JSONB,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ResearchSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResearchSource" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "title" TEXT,
    "url" TEXT NOT NULL,
    "finalUrl" TEXT,
    "siteName" TEXT,
    "snippet" TEXT,
    "extractedContent" TEXT,
    "summary" TEXT,
    "retrievedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ResearchSource_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ResearchSession_userId_createdAt_idx" ON "ResearchSession"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "ResearchSession_status_idx" ON "ResearchSession"("status");

-- CreateIndex
CREATE INDEX "ResearchSource_sessionId_idx" ON "ResearchSource"("sessionId");

-- CreateIndex
CREATE INDEX "ResearchSource_url_idx" ON "ResearchSource"("url");

-- AddForeignKey
ALTER TABLE "ResearchSession" ADD CONSTRAINT "ResearchSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchSource" ADD CONSTRAINT "ResearchSource_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ResearchSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
