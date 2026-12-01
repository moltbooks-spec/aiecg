/**
 * Email delivery + one-time password (OTP) codes — server-side only.
 *
 * Delivery order (first configured wins):
 *   1. Resend HTTP API  (RESEND_API_KEY + MAIL_FROM set)
 *   2. SMTP            (SMTP_HOST + SMTP_PORT + SMTP_USER + SMTP_PASS [+ MAIL_FROM])
 *   3. Console log     (nothing configured — code printed to server logs, fine for dev)
 *
 * OTP rules:
 *   - 6 digits, stored ONLY as sha256(code + email), never in plain text
 *   - valid 10 minutes; max 5 wrong attempts then the code is dead
 *   - min 60 s between two sends to the same email+purpose
 *   - single use: consumed on success
 */
import { createHash, randomInt, timingSafeEqual } from 'crypto'
import { db } from '@/lib/db'

// ---------------------------------------------------------------- delivery

export type MailPurpose = 'verify_email' | 'login' | 'reset_password'

const OTP_TTL_MIN = 10
const OTP_MAX_ATTEMPTS = 5
const OTP_RESEND_COOLDOWN_S = 60

interface MailInput {
  to: string
  subject: string
  text: string
  html: string
}

type NodemailerModule = typeof import('nodemailer')
let nodemailerPromise: Promise<NodemailerModule | null> | null = null
async function getNodemailer() {
  if (!nodemailerPromise) {
    nodemailerPromise = import('nodemailer').catch(() => null)
  }
  return nodemailerPromise
}

/** Send an email through the first configured transport. Returns how it went. */
export async function sendMail(input: MailInput): Promise<{ delivered: boolean; via: string }> {
  const from = process.env.MAIL_FROM || 'AIECG <onboarding@resend.dev>'

  // 1) Resend
  const resendKey = process.env.RESEND_API_KEY
  if (resendKey) {
    try {
      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${resendKey}` },
        body: JSON.stringify({ from, to: [input.to], subject: input.subject, text: input.text, html: input.html }),
      })
      if (r.ok) return { delivered: true, via: 'resend' }
      console.error('[mail] resend error:', r.status, (await r.text()).slice(0, 200))
    } catch (e) {
      console.error('[mail] resend exception:', (e as Error).message)
    }
  }

  // 2) SMTP
  if (process.env.SMTP_HOST && process.env.SMTP_PORT && process.env.SMTP_USER && process.env.SMTP_PASS) {
    const nodemailer = await getNodemailer()
    if (nodemailer) {
      try {
        const transport = nodemailer.createTransport({
          host: process.env.SMTP_HOST,
          port: parseInt(process.env.SMTP_PORT, 10),
          secure: parseInt(process.env.SMTP_PORT, 10) === 465,
          auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
        })
        await transport.sendMail({ from, to: input.to, subject: input.subject, text: input.text, html: input.html })
        return { delivered: true, via: 'smtp' }
      } catch (e) {
        console.error('[mail] smtp error:', (e as Error).message)
      }
    }
  }

  // 3) Dev fallback: log only (the caller still gets a valid code flow)
  console.log(`[mail:dev] to=${input.to} subject="${input.subject}"\n${input.text}`)
  return { delivered: false, via: 'log' }
}

// ---------------------------------------------------------------- OTP codes

function hashCode(code: string, email: string): string {
  return createHash('sha256').update(`${code}:${email.toLowerCase()}`).digest('hex')
}

function purposeText(p: MailPurpose): { subject: string; body: (code: string) => string } {
  switch (p) {
    case 'verify_email':
      return {
        subject: 'AIECG — verify your email',
        body: (c) => `Your AIECG verification code is ${c}. It expires in 10 minutes. If you did not create this account, ignore this email.`,
      }
    case 'login':
      return {
        subject: 'AIECG — sign-in code',
        body: (c) => `Your AIECG sign-in code is ${c}. It expires in 10 minutes. If you did not try to sign in, change your password immediately.`,
      }
    case 'reset_password':
      return {
        subject: 'AIECG — password reset code',
        body: (c) => `Your AIECG password-reset code is ${c}. It expires in 10 minutes. If you did not request a reset, ignore this email.`,
      }
  }
}

/**
 * Issue a new OTP for email+purpose. Deletes any previous live codes for the
 * same email+purpose first (one live code per purpose at a time).
 * @returns ok:false + reason when on the 60 s resend cooldown.
 */
export async function issueOtp(email: string, purpose: MailPurpose): Promise<{ ok: boolean; reason?: string }> {
  const mail = email.trim().toLowerCase()

  // cooldown: any code for this email+purpose issued in the last 60 s
  const recent = await db.otpCode.findFirst({
    where: { email: mail, purpose, createdAt: { gt: new Date(Date.now() - OTP_RESEND_COOLDOWN_S * 1000) } },
    select: { createdAt: true },
  })
  if (recent) {
    const wait = Math.ceil((recent.createdAt.getTime() + OTP_RESEND_COOLDOWN_S * 1000 - Date.now()) / 1000)
    return { ok: false, reason: `Please wait ${wait}s before requesting another code` }
  }

  const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
  const { subject, body } = purposeText(purpose)

  // delete previous live (unconsumed, unexpired) codes for this email+purpose
  await db.otpCode.deleteMany({
    where: { email: mail, purpose, consumedAt: null },
  })

  await db.otpCode.create({
    data: {
      purpose,
      email: mail,
      codeHash: hashCode(code, mail),
      expiresAt: new Date(Date.now() + OTP_TTL_MIN * 60 * 1000),
    },
  })

  const res = await sendMail({
    to: mail,
    subject,
    text: body(code),
    html: `<div style="font-family:system-ui,sans-serif;max-width:480px;margin:auto;padding:24px;border:1px solid #e5e7eb;border-radius:12px">
      <h2 style="margin:0 0 12px;color:#0f172a">AIECG</h2>
      <p style="color:#334155;font-size:15px">${body(code).split('. ')[0]}.</p>
      <p style="font-size:34px;letter-spacing:10px;font-weight:700;color:#0f172a;margin:18px 0">${code}</p>
      <p style="color:#64748b;font-size:13px">This code expires in 10 minutes.</p>
    </div>`,
  })
  // dev mode (no transport): surface the code in server logs only
  if (!res.delivered) {
    console.log(`[otp:dev] code for ${mail} (${purpose}) — check the [mail:dev] log line above`)
  }
  return { ok: true }
}

/**
 * Verify a submitted OTP. Handles attempt counting, expiry and single-use.
 * @returns ok:true when the code matched and was consumed.
 */
export async function verifyOtp(email: string, purpose: MailPurpose, code: string): Promise<{ ok: boolean; reason?: string }> {
  const mail = email.trim().toLowerCase()
  const clean = code.replace(/\D/g, '')
  if (clean.length !== 6) return { ok: false, reason: 'The code must be 6 digits' }

  const row = await db.otpCode.findFirst({
    where: { email: mail, purpose, consumedAt: null },
    orderBy: { createdAt: 'desc' },
  })
  if (!row) return { ok: false, reason: 'No active code — request a new one' }
  if (row.expiresAt < new Date()) return { ok: false, reason: 'This code has expired — request a new one' }
  if (row.attempts >= OTP_MAX_ATTEMPTS) {
    return { ok: false, reason: 'Too many wrong attempts — request a new code' }
  }

  const given = Buffer.from(hashCode(clean, mail))
  const stored = Buffer.from(row.codeHash)
  if (given.length !== stored.length || !timingSafeEqual(given, stored)) {
    await db.otpCode.update({ where: { id: row.id }, data: { attempts: { increment: 1 } } })
    const left = OTP_MAX_ATTEMPTS - row.attempts - 1
    return { ok: false, reason: left > 0 ? `Incorrect code — ${left} attempts left` : 'Too many wrong attempts — request a new code' }
  }

  // matched: consume it
  await db.otpCode.update({ where: { id: row.id }, data: { consumedAt: new Date() } })
  return { ok: true }
}
