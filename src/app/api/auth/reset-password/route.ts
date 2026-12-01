import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { db } from '@/lib/db'
import { hashPassword } from '@/lib/auth'
import { verifyOtp } from '@/lib/otp'

const schema = z.object({
  email: z.string().trim().toLowerCase().email('Invalid email address'),
  otp: z.string().trim().min(6, 'Enter the 6-digit code sent to your email').max(10),
  newPassword: z.string().min(8, 'Password must be at least 8 characters').max(100),
})

/** POST /api/auth/reset-password — set a new password using a reset OTP. */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null)
    if (!body) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })

    const parsed = schema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message || 'Invalid data' }, { status: 400 })
    }
    const { email, otp, newPassword } = parsed.data

    const user = await db.user.findUnique({ where: { email }, select: { id: true } })
    if (!user) {
      // generic answer: do not reveal whether the email exists
      return NextResponse.json({ error: 'Invalid code or email' }, { status: 400 })
    }

    const v = await verifyOtp(email, 'reset_password', otp)
    if (!v.ok) return NextResponse.json({ error: v.reason || 'Invalid code' }, { status: 400 })

    // set the new password and kill every existing session (the reset
    // invalidates all signed-in devices)
    await db.user.update({ where: { id: user.id }, data: { passwordHash: hashPassword(newPassword) } })
    await db.session.deleteMany({ where: { userId: user.id } })

    return NextResponse.json({ ok: true, message: 'Password updated — sign in with your new password' })
  } catch (e) {
    console.error('reset-password error:', e)
    return NextResponse.json({ error: 'Could not reset the password, please try again' }, { status: 500 })
  }
}

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
