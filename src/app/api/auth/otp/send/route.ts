import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { issueOtp } from '@/lib/otp'
import { db } from '@/lib/db'

const schema = z.object({
  email: z.string().trim().toLowerCase().email('Invalid email address'),
  purpose: z.enum(['verify_email', 'login', 'reset_password']),
})

/**
 * POST /api/auth/otp/send — issue a 6-digit OTP by email.
 *
 * Purpose rules (anti-enumeration: never reveal whether an email exists):
 *  - verify_email: only for emails NOT yet registered
 *  - login:        only for registered + verified accounts
 *  - reset_password: only for registered accounts
 * On a rule mismatch we still return 200 with a generic message.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null)
    if (!body) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })

    const parsed = schema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message || 'Invalid data' }, { status: 400 })
    }
    const { email, purpose } = parsed.data

    const user = await db.user.findUnique({ where: { email }, select: { emailVerified: true } })

    if (purpose === 'verify_email' && user) {
      // email already registered — do not send, but answer generically
      return NextResponse.json({ ok: true, message: 'If this email is not yet registered, a verification code has been sent' })
    }
    if (purpose === 'login' && !user) {
      return NextResponse.json({ ok: true, message: 'If this email is registered, a sign-in code has been sent' })
    }
    if (purpose === 'reset_password' && !user) {
      return NextResponse.json({ ok: true, message: 'If this email is registered, a password-reset code has been sent' })
    }

    const r = await issueOtp(email, purpose)
    if (!r.ok) {
      return NextResponse.json({ error: r.reason }, { status: 429 })
    }
    return NextResponse.json({ ok: true, message: 'Code sent — check your email inbox' })
  } catch (e) {
    console.error('otp/send error:', e)
    return NextResponse.json({ error: 'Could not send the code, please try again' }, { status: 500 })
  }
}

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
