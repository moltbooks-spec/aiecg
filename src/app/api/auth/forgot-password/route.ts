import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { issueOtp } from '@/lib/otp'
import { db } from '@/lib/db'

const schema = z.object({
  email: z.string().trim().toLowerCase().email('Invalid email address'),
})

/**
 * POST /api/auth/forgot-password — send a reset OTP.
 * Anti-enumeration: always answers 200 with the same generic message,
 * whether or not the email is registered.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null)
    if (!body) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })

    const parsed = schema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message || 'Invalid email' }, { status: 400 })
    }
    const { email } = parsed.data

    const user = await db.user.findUnique({ where: { email }, select: { id: true } })
    if (user) {
      const r = await issueOtp(email, 'reset_password')
      if (!r.ok) return NextResponse.json({ error: r.reason }, { status: 429 })
    }
    return NextResponse.json({ ok: true, message: 'If this email is registered, a password-reset code has been sent' })
  } catch (e) {
    console.error('forgot-password error:', e)
    return NextResponse.json({ error: 'Could not send the reset code, please try again' }, { status: 500 })
  }
}

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
