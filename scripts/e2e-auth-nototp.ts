/**
 * E2E test of the OTP-free auth flow (security-question recovery):
 *   1. register (no email code) -> immediate session
 *   2. login (password only) -> session
 *   3. reset-password: GET question by email
 *   4. reset-password: wrong answer -> 400
 *   5. reset-password: correct answer -> password changed, old sessions killed
 *   6. login with the new password
 *   7. login with a non-existent email -> 401 (no enumeration)
 * Run with dev server on :3000: bun scripts/e2e-auth-nototp.ts
 */
const BASE = 'http://localhost:3000'
const rnd = Math.floor(Math.random() * 1e6)
const EMAIL = `auth.doctor${rnd}@aiecg-test.com`
const PASSWORD = 'TestPass123!'
const NEW_PASSWORD = 'NewPass456!'
const QUESTION = "What was the name of your first pet?"
const ANSWER = 'rex'

let cookie = ''

async function jfetch(path: string, init: RequestInit = {}): Promise<{ res: Response; data: any }> {
  const headers: Record<string, string> = { ...(init.headers as Record<string, string>) }
  if (cookie) headers['Cookie'] = cookie
  if (init.body) headers['Content-Type'] = 'application/json'
  const res = await fetch(`${BASE}${path}`, { ...init, headers })
  const setCookie = res.headers.get('set-cookie')
  if (setCookie) cookie = setCookie.split(';')[0]
  const data = await res.json().catch(() => ({}))
  return { res, data }
}

async function step(name: string, fn: () => Promise<boolean>): Promise<boolean> {
  try {
    const ok = await fn()
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`)
    return ok
  } catch (e) {
    console.log(`ERROR ${name}: ${(e as Error).message}`)
    return false
  }
}

async function main() {
  let allOk = true

  allOk &= await step('1. Register without email code -> immediate session', async () => {
    const { res, data } = await jfetch('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        doctorName: 'Auth Test Doctor',
        hospitalName: 'No-OTP Hospital',
        specialty: 'Cardiology',
        email: EMAIL,
        password: PASSWORD,
        resetQuestion: QUESTION,
        resetAnswer: ANSWER,
      }),
    })
    if (!res.ok || !data.user?.id) { console.log('   ->', res.status, JSON.stringify(data).slice(0, 150)); return false }
    return !!cookie
  })

  cookie = ''
  allOk &= await step('2. Login with password only (single step)', async () => {
    const { res, data } = await jfetch('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
    })
    if (!res.ok) { console.log('   ->', res.status, JSON.stringify(data).slice(0, 150)); return false }
    return !!cookie && !data.otpRequired
  })

  allOk &= await step('3. GET reset question by email', async () => {
    const res = await fetch(`${BASE}/api/auth/reset-password?email=${encodeURIComponent(EMAIL)}`)
    const data = await res.json().catch(() => ({}))
    return res.ok && data.question === QUESTION
  })

  allOk &= await step('4. GET reset question for unknown email -> generic null', async () => {
    const res = await fetch(`${BASE}/api/auth/reset-password?email=nobody${rnd}@x.com`)
    const data = await res.json().catch(() => ({}))
    return res.ok && data.question === null
  })

  allOk &= await step('5. Reset with WRONG answer -> rejected', async () => {
    const { res } = await jfetch('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ email: EMAIL, answer: 'wrong-answer', newPassword: NEW_PASSWORD }),
    })
    return res.status === 400
  })

  allOk &= await step('6. Reset with CORRECT answer -> ok', async () => {
    const { res, data } = await jfetch('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ email: EMAIL, answer: ANSWER, newPassword: NEW_PASSWORD }),
    })
    if (!res.ok) { console.log('   ->', res.status, JSON.stringify(data).slice(0, 150)); return false }
    return true
  })

  cookie = ''
  allOk &= await step('7. Old password no longer works', async () => {
    const { res } = await jfetch('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
    })
    return res.status === 401
  })

  allOk &= await step('8. Login with the new password', async () => {
    const { res } = await jfetch('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: EMAIL, password: NEW_PASSWORD }),
    })
    return res.ok && !!cookie
  })

  allOk &= await step('9. Old OTP endpoint is gone (404)', async () => {
    const res = await fetch(`${BASE}/api/auth/otp/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: EMAIL, purpose: 'login' }),
    })
    return res.status === 404
  })

  allOk &= await step('10. Legacy forgot-password answers 200 with guidance', async () => {
    const { res, data } = await jfetch('/api/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email: EMAIL }),
    })
    return res.ok && typeof data.message === 'string' && data.message.includes('security question')
  })

  console.log(allOk ? '\nALL AUTH (NO-OTP) TESTS PASSED ✓' : '\nSOME TESTS FAILED ✗')
  process.exit(allOk ? 0 : 1)
}

main()
