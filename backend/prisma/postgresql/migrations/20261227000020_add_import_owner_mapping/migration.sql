-- 导入归属人映射：将账单中的归属人名称映射到账本成员
CREATE TABLE "ImportOwnerMapping" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "sourceOwnerName" TEXT NOT NULL,
    "targetOwnerId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImportOwnerMapping_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ImportOwnerMapping_source_sourceOwnerName_key" ON "ImportOwnerMapping"("source", "sourceOwnerName");
