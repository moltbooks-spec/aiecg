import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { db } from '@/lib/db'
import { verifyPassword, createSession, sessionCookieOptions } from '@/lib/auth'
import { verifyOtp } from '@/lib/otp'

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('Invalid email address'),
  password: z.string().min(1, 'Password is required'),
  otp: z.string().trim().min(6, 'Enter the 6-digit code sent to your email').max(10).optional(),
})

/**
 * Two-step login (email + password, then OTP) in ONE request when the client
 * already has the code, or in two calls: first without otp -> { otpRequired },
 * then with it. The password is checked first so an OTP is never sent to
 * someone who does not know the password.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null)
    if (!body) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })

    const parsed = loginSchema.safeParse(body)
    if (!parsed.success) {
      const msg = parsed.error.issues[0]?.message || 'Invalid data'
      return NextResponse.json({ error: msg }, { status: 400 })
    }
    const { email, password, otp } = parsed.data

    const user = await db.user.findUnique({ where: { email } })
    if (!user || !verifyPassword(password, user.passwordHash)) {
      return NextResponse.json({ error: 'Incorrect email address or password' }, { status: 401 })
    }

    // ---- step 1: password OK -> ask for an email OTP ----
    if (!otp) {
      const { issueOtp } = await import('@/lib/otp')
      const sent = await issueOtp(email, 'login')
      if (!sent.ok) return NextResponse.json({ error: sent.reason }, { status: 429 })
      return NextResponse.json({ otpRequired: true, message: 'Verification code sent to your email' })
    }

    // ---- step 2: verify the OTP, then open the session ----
    const v = await verifyOtp(email, 'login', otp)
    if (!v.ok) return NextResponse.json({ error: v.reason || 'Invalid code' }, { status: 400 })

    const token = await createSession(user.id)
    const res = NextResponse.json({
      user: {
        id: user.id,
        email: user.email,
        doctorName: user.doctorName,
        hospitalName: user.hospitalName,
        specialty: user.specialty,
        createdAt: user.createdAt,
      },
    })
    res.cookies.set({ ...sessionCookieOptions(), value: token })
    return res
  } catch (e) {
    console.error('login error:', e)
    return NextResponse.json({ error: 'An error occurred while signing in, please try again' }, { status: 500 })
  }
}

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
