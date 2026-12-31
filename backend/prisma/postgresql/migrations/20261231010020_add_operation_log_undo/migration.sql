-- A8 批量操作撤销：记录批次被撤销的时间与操作人
ALTER TABLE "OperationLog" ADD COLUMN "undoneAt" TIMESTAMP(3);
ALTER TABLE "OperationLog" ADD COLUMN "undoneBy" TEXT;
