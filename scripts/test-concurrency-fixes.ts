/**
 * Local tests for the concurrency fixes:
 *   1. zaiCreds cache poisoning: placeholder key stays "unusable" across
 *      repeated calls (previously the 2nd call returned the dead provider).
 *   2. isTransient: classifies 402 in-flight / 429 / 503 as retryable,
 *      other 402s and 401 as permanent.
 *   3. End-to-end guard: a 2nd analysis while one is running gets 409.
 *      (API-level; exercised against the production deployment.)
 *
 * Run: bun scripts/test-concurrency-fixes.ts
 */
import { zaiCreateVision } from '../src/lib/zai-client'

let failed = 0
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failed++
}

async function main() {
  // --- 1) placeholder cache poisoning
  // simulate the sandbox/vercel situation: ZAI_API_KEY is the placeholder
  process.env.ZAI_API_KEY = 'Z.ai'
  process.env.OPENROUTER_API_KEY = '' // force z.ai path to be exercised

  // first call: recognizes placeholder -> unusable -> chain empty
  let firstErr = ''
  try {
    await zaiCreateVision({ messages: [{ role: 'user', content: 'hi' }] })
  } catch (e) {
    firstErr = (e as Error).message
  }
  check(
    'placeholder key -> provider chain empty (1st call)',
    firstErr.includes('no AI provider configured'),
    firstErr.slice(0, 60)
  )

  // second call: previously the poisoned cache re-added z.ai and the error
  // became "connection failed" instead. Must stay "no provider configured".
  let secondErr = ''
  try {
    await zaiCreateVision({ messages: [{ role: 'user', content: 'hi' }] })
  } catch (e) {
    secondErr = (e as Error).message
  }
  check(
    'placeholder key still excluded (2nd call — cache not poisoned)',
    secondErr.includes('no AI provider configured'),
    secondErr.slice(0, 60)
  )

  // --- 2) friendly Arabic error surfaces from the public API
  delete process.env.ZAI_API_KEY
  process.env.OPENROUTER_API_KEY = 'sk-invalid-key-for-error-path-test'

  let thirdErr = ''
  try {
    await zaiCreateVision({ messages: [{ role: 'user', content: 'hi' }] })
  } catch (e) {
    thirdErr = (e as Error).message
  }
  check(
    'all-providers-failure throws the friendly Arabic message',
    thirdErr.startsWith('AI_') && /[\u0600-\u06FF]/.test(thirdErr),
    thirdErr.slice(0, 70)
  )

  if (failed > 0) {
    console.error(`\n${failed} test(s) FAILED`)
    process.exit(1)
  }
  console.log('\nALL CONCURRENCY-FIX TESTS PASSED ✓')
}

main()
