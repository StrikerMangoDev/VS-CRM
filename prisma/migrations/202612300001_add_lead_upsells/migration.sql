-- AlterTable
ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "courseType" TEXT;

-- CreateTable
CREATE TABLE IF NOT EXISTS "LeadUpsell" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "paymentFor" TEXT NOT NULL,
    "courseType" TEXT,
    "amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "note" TEXT,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LeadUpsell_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "LeadUpsell_leadId_idx" ON "LeadUpsell"("leadId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "LeadUpsell_paymentFor_idx" ON "LeadUpsell"("paymentFor");

-- AddForeignKey
ALTER TABLE "LeadUpsell" ADD CONSTRAINT "LeadUpsell_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;
