-- Keep branch snapshots readable when the original conversation is deleted.
DO $migration$
BEGIN
  ALTER TABLE "Conversation" ADD COLUMN "branchPointId" TEXT;
  CREATE INDEX "Conversation_branchPointId_userId_idx" ON "Conversation"("branchPointId", "userId");
  ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_branchPointId_fkey" FOREIGN KEY ("branchPointId") REFERENCES "Message"("id") ON DELETE SET NULL ON UPDATE CASCADE;
END;
$migration$;
