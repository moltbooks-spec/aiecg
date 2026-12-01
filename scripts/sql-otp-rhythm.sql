-- ============================================================
-- AIECG — OTP email verification + rhythm assessment storage
-- Run in Supabase SQL Editor (or psql). Idempotent: safe to re-run.
-- ============================================================

-- 1) One-time email OTP codes (registration verify, login verify, password reset)
CREATE TABLE IF NOT EXISTS "OtpCode" (
    "id"          TEXT PRIMARY KEY,
    "purpose"     TEXT NOT NULL,              -- 'verify_email' | 'login' | 'reset_password'
    "email"       TEXT NOT NULL,
    "codeHash"    TEXT NOT NULL,              -- sha256(code + email) — never the raw code
    "expiresAt"   TIMESTAMP(3) NOT NULL,      -- 10 minutes from issue
    "attempts"    INTEGER NOT NULL DEFAULT 0, -- wrong entries; max 5 then invalidated
    "consumedAt"  TIMESTAMP(3),               -- set when successfully used
    "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "OtpCode_email_purpose_idx" ON "OtpCode"("email", "purpose", "createdAt" DESC);

-- 2) Mark existing accounts as already verified (they pre-date OTP)
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "emailVerified" BOOLEAN NOT NULL DEFAULT FALSE;
UPDATE "User" SET "emailVerified" = TRUE WHERE "emailVerified" = FALSE;

-- 3) Store the dedicated rhythm assessment object per case
ALTER TABLE "EcgCase" ADD COLUMN IF NOT EXISTS "rhythmAssessmentJson" TEXT;
