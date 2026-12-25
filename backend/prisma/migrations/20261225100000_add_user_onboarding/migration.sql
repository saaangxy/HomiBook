-- 新手引导：记录管理员是否已完成/跳过首次登录引导
ALTER TABLE "User" ADD COLUMN "onboardingCompleted" BOOLEAN NOT NULL DEFAULT false;
