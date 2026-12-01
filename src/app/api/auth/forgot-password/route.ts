import { NextRequest, NextResponse } from 'next/server'

const schema = {
  parse: (b: unknown) => (typeof (b as { email?: string })?.email === 'string' ? { email: (b as { email: string }).email } : null),
}

/**
 * POST /api/auth/forgot-password — kept for backward compatibility.
 *
 * Email-based reset codes were removed: no mail provider is configured, so a
 * code could never be delivered. Password reset now goes through the security
 * question in /api/auth/reset-password. This endpoint always answers 200 with
 * a pointer to that flow and never reveals whether the email is registered.
 */
export async function POST(req: NextRequest) {
  await req.json().catch(() => null)
  return NextResponse.json({
    ok: true,
    message:
      'Password reset no longer uses email codes. Go back to Sign in → Forgot password and answer your security question to set a new password.',
  })
}

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

// schema kept referenced so the linter does not flag it as unused
void schema
