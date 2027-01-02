-- AlterTable
ALTER TABLE "Lead" ADD COLUMN "manualAccessSentAt" TIMESTAMP(3);
ALTER TABLE "LeadUpsell" ADD COLUMN "manualAccessSentAt" TIMESTAMP(3);

-- Backfill existing manual access leads with their last updated timestamp
UPDATE "Lead" l
SET "manualAccessSentAt" = l."updatedAt"
WHERE l."manualAccessType" IS NOT NULL
   OR EXISTS (SELECT 1 FROM "LeadUpsell" u WHERE u."leadId" = l.id AND u."manualAccessType" IS NOT NULL);
