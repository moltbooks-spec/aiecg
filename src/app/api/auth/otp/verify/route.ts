import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { verifyOtp } from '@/lib/otp'

const schema = z.object({
  email: z.string().trim().toLowerCase().email('Invalid email address'),
  purpose: z.enum(['verify_email', 'login', 'reset_password']),
  code: z.string().trim().min(6, 'The code must be 6 digits').max(10),
})

/** POST /api/auth/otp/verify — check a submitted OTP (does NOT create a session). */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null)
    if (!body) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })

    const parsed = schema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message || 'Invalid data' }, { status: 400 })
    }

    const r = await verifyOtp(parsed.data.email, parsed.data.purpose, parsed.data.code)
    if (!r.ok) return NextResponse.json({ error: r.reason || 'Invalid code' }, { status: 400 })
    return NextResponse.json({ ok: true })
  } catch (e) {
    console.error('otp/verify error:', e)
    return NextResponse.json({ error: 'Could not verify the code, please try again' }, { status: 500 })
  }
}

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
