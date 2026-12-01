import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { hashPassword } from '@/lib/auth'

/**
 * GET /api/auth/reset-password?email=... — fetch the security question for an
 * account (does not reveal whether the email exists beyond the question text).
 */
export async function GET(req: NextRequest) {
  const email = (req.nextUrl.searchParams.get('email') || '').trim().toLowerCase()
  if (!email) return NextResponse.json({ error: 'Email is required' }, { status: 400 })

  const user = await db.user.findUnique({
    where: { email },
    select: { resetQuestion: true },
  })
  if (!user || !user.resetQuestion) {
    // generic answer: do not reveal whether the email is registered
    return NextResponse.json({ question: null })
  }
  return NextResponse.json({ question: user.resetQuestion })
}

/**
 * POST /api/auth/reset-password — set a new password by answering the
 * account's security question. (Email OTP reset was removed: no mail
 * provider is configured, so codes could not be delivered.)
 */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => null)) as {
      email?: string
      answer?: string
      newPassword?: string
    } | null
    if (!body?.email || !body?.answer || !body?.newPassword) {
      return NextResponse.json({ error: 'Email, security answer and new password are required' }, { status: 400 })
    }
    const email = body.email.trim().toLowerCase()
    const answer = body.answer.trim().toLowerCase()
    if (body.newPassword.length < 8 || body.newPassword.length > 100) {
      return NextResponse.json({ error: 'Password must be at least 8 characters' }, { status: 400 })
    }

    const user = await db.user.findUnique({ where: { email }, select: { id: true, resetAnswerHash: true } })
    if (!user || !user.resetAnswerHash) {
      // generic answer: do not reveal whether the email exists
      return NextResponse.json({ error: 'Incorrect email or security answer' }, { status: 400 })
    }

    // hash the answer with the same one-way function used for passwords
    const { verifyPassword } = await import('@/lib/auth')
    if (!verifyPassword(answer, user.resetAnswerHash)) {
      return NextResponse.json({ error: 'Incorrect email or security answer' }, { status: 400 })
    }

    // set the new password and kill every existing session (the reset
    // invalidates all signed-in devices)
    await db.user.update({ where: { id: user.id }, data: { passwordHash: hashPassword(body.newPassword) } })
    await db.session.deleteMany({ where: { userId: user.id } })

    return NextResponse.json({ ok: true, message: 'Password updated — sign in with your new password' })
  } catch (e) {
    console.error('reset-password error:', e)
    return NextResponse.json({ error: 'Could not reset the password, please try again' }, { status: 500 })
  }
}

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
