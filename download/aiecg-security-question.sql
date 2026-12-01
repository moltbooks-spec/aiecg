-- ============================================================
-- AIECG — security-question password recovery (replaces email OTP)
-- Run in Supabase SQL Editor (or psql). Idempotent: safe to re-run.
--
-- Background: no mail provider is configured (onboarding@resend.dev can
-- only deliver to the account owner), so email OTP codes never reached
-- real users. Password recovery now uses a security question the doctor
-- sets at registration. The OtpCode table becomes unused and is dropped.
-- ============================================================

-- 1) Security question + hashed answer on the user record
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "resetQuestion" TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "resetAnswerHash" TEXT;

-- 2) The OTP table is no longer used by the app — remove it
DROP TABLE IF EXISTS "OtpCode";
