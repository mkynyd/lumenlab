-- Keep the existing pgvector HNSW index. Legacy files have no import batch.
-- A single statement stays atomic even when a caller already owns the transaction.
DO $migration$
BEGIN
  -- AlterTable
  ALTER TABLE "FileAsset" ADD COLUMN "importBatchId" TEXT,
  ADD COLUMN "importIndex" INTEGER;

  -- AlterTable
  ALTER TABLE "FileParseJob" ADD COLUMN "leaseId" TEXT;

  -- CreateTable
  CREATE TABLE "FileImportBatch" (
      "id" TEXT NOT NULL,
      "userId" TEXT NOT NULL,
      "projectId" TEXT NOT NULL,
      "requestHash" TEXT NOT NULL,
      "rejections" JSONB NOT NULL DEFAULT '[]',
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

      CONSTRAINT "FileImportBatch_pkey" PRIMARY KEY ("id")
  );

  -- CreateIndex
  CREATE INDEX "FileImportBatch_projectId_userId_idx" ON "FileImportBatch"("projectId", "userId");

  -- CreateIndex
  CREATE UNIQUE INDEX "FileAsset_importBatchId_importIndex_key" ON "FileAsset"("importBatchId", "importIndex");

  -- CreateIndex
  CREATE INDEX "FileParseJob_status_updatedAt_idx" ON "FileParseJob"("status", "updatedAt");

  -- AddForeignKey
  ALTER TABLE "FileImportBatch" ADD CONSTRAINT "FileImportBatch_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

  -- AddForeignKey
  ALTER TABLE "FileAsset" ADD CONSTRAINT "FileAsset_importBatchId_fkey" FOREIGN KEY ("importBatchId") REFERENCES "FileImportBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;
END;
$migration$;
