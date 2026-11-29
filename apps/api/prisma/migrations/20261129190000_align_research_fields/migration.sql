-- AlterTable
ALTER TABLE "ResearchSession" ADD COLUMN "purpose" TEXT;

-- AlterTable
ALTER TABLE "ResearchSource" ADD COLUMN "errorMessage" TEXT,
ADD COLUMN "retrievalStatus" TEXT NOT NULL DEFAULT 'FETCHED';
