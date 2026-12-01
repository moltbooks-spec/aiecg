/**
 * Vision-model client for the ECG reader — one call, multiple providers.
 *
 * Providers, tried in order until one answers:
 *   1. NVIDIA direct (every NVIDIA_API_KEY_<n> env var) — primary.
 *      nemotron-3.5-bolt-e4b: won the head-to-head on a ground-truth
 *      synthetic ECG (100/100/100 grading, perfectly stable HR across
 *      rounds) and runs 2-3x faster than super-vl. Each configured key
 *      adds one concurrent-analysis slot (the API routes enforce one
 *      analysis per user). Busy keys are skipped immediately — with a
 *      spare key free RIGHT NOW, waiting 8-45s on the busy one would
 *      multiply latency for nothing.
 *   2. OpenRouter (OPENROUTER_API_KEY env) — fallback chain:
 *      nemotron-3.5-super-vl → ling-3.2-flash → gemma-4-31b → gemma-4-26b.
 *      Every request carries an explicit max_tokens: without it OpenRouter
 *      pre-checks the request's maximum possible cost against the key's
 *      credits and rejects keys with low credits via HTTP 402 even when the
 *      real usage would fit. 8192 covers the full reading JSON (~6.7k tokens
 *      observed) with headroom.
 *   2. z.ai internal API — only used when a real API key is present
 *      (.z-ai-config / ZAI_API_KEY longer than a placeholder). The sandbox
 *      config carries apiKey "Z.ai" (auth there is via the X-Token JWT),
 *      which 401s from outside the z.ai network, so it is skipped.
 *
 * The wire format follows each provider's OpenAI-compatible
 * chat/completions endpoint; the response is normalized to
 * { choices: [{ message: { content } }] } everywhere.
 */
import { existsSync, readFileSync } from 'fs'
import os from 'os'
import path from 'path'

// ---------------------------------------------------------------- types

export interface VisionMessage {
  role: 'system' | 'user' | 'assistant'
  content: string | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>
}

interface VisionChoice {
  message?: { content?: string | null }
}

export interface VisionResponse {
  choices: VisionChoice[]
  model?: string
}

interface Provider {
  name: string
  model: string
  url: string
  headers: Record<string, string>
}

// ---------------------------------------------------------------- providers

/** OpenRouter model chain, ordered by ECG reading quality (tested). */
const OPENROUTER_MODELS = [
  'nvidia/nemotron-3.5-super-vl:free',
  'inclusionai/ling-3.2-flash:free',
  'google/gemma-4-31b-it:free',
  'google/gemma-4-26b-a4b-it:free',
]

interface ZaiCreds {
  baseUrl: string
  apiKey: string
  chatId?: string
  userId?: string
  token?: string
}

/** Cached verdict: real creds, or an explicit "unusable" marker so a
 *  placeholder key found once is never re-added to the chain later. */
let cachedZai: { unusable: true; creds: null } | { unusable: false; creds: ZaiCreds } | null = null

/** z.ai credentials from config file or ZAI_* env (null when unusable). */
function zaiCreds(): ZaiCreds | null {
  if (cachedZai) return cachedZai.unusable ? null : cachedZai.creds
  const candidates = [
    path.join(process.cwd(), '.z-ai-config'),
    path.join(os.homedir(), '.z-ai-config'),
    '/etc/.z-ai-config',
  ]
  for (const p of candidates) {
    try {
      if (!existsSync(p)) continue
      const cfg = JSON.parse(readFileSync(p, 'utf-8'))
      if (cfg.baseUrl && cfg.apiKey) {
        // the sandbox config carries a placeholder apiKey ("Z.ai"); auth on
        // that host is via the X-Token JWT and 401s from outside z.ai
        if (isPlaceholderKey(cfg.apiKey)) {
          cachedZai = { unusable: true, creds: null }
          return null
        }
        cachedZai = {
          unusable: false,
          creds: {
            baseUrl: cfg.baseUrl,
            apiKey: cfg.apiKey,
            chatId: cfg.chatId,
            userId: cfg.userId,
            token: cfg.token,
          },
        }
        return cachedZai.creds
      }
    } catch {
      // try next candidate
    }
  }
  if (process.env.ZAI_API_KEY) {
    // placeholder keys ("Z.ai", "z.ai") never authenticate — skip them
    if (isPlaceholderKey(process.env.ZAI_API_KEY)) {
      cachedZai = { unusable: true, creds: null }
      return null
    }
    cachedZai = {
      unusable: false,
      creds: {
        baseUrl: process.env.ZAI_BASE_URL || 'https://internal-api.z.ai/v1',
        apiKey: process.env.ZAI_API_KEY,
        chatId: process.env.ZAI_CHAT_ID,
        userId: process.env.ZAI_USER_ID,
        token: process.env.ZAI_TOKEN,
      },
    }
    return cachedZai.creds
  }
  return null
}

/** True for non-authenticating placeholder keys found in sandbox configs. */
function isPlaceholderKey(key: string): boolean {
  return /^(z\.ai)$/i.test(key.trim())
}

/** NVIDIA direct model — best ECG reader in head-to-head tests on a
 *  ground-truth synthetic (100/100/100, perfectly stable HR) and ~2-3x
 *  faster than super-vl via OpenRouter. Supports image input. */
const NVIDIA_MODEL = 'nvidia/nemotron-3.5-bolt-e4b'
const NVIDIA_URL = 'https://integrate.api.nvidia.com/v1/chat/completions'

/** NVIDIA direct reasoning model — second layer. Benchmark (scripts/bench-providers.ts,
 *  3 ground-truth images): 12/13 correct, matched bolt-e4b on normal + STEMI
 *  and even caught the reciprocal STD in III that bolt missed, BUT 6-12x
 *  slower (121-248s/case vs 17-26s) and one AF case exceeded 5 min. Used as
 *  a fallback layer, never primary. reasoning_effort must stay 'low' — 'high'
 *  exceeds 5 minutes on this prompt (timed out 6/6 in testing). */
const NVIDIA_MISTRAL_MODEL = 'mistralai/mistral-large-4-1t-a52b'

/** Build the provider chain for this request (NVIDIA direct first, OpenRouter as fallback). */
function providerChain(): Provider[] {
  const chain: Provider[] = []

  // NVIDIA direct, one entry per key: every NVIDIA_API_KEY_* env var adds
  // one more concurrent analysis slot (matches the per-user concurrency
  // guard in the API routes). Keys are picked up dynamically so adding a
  // key on Vercel needs no code change.
  const nvKeys = Object.keys(process.env)
    .filter(k => /^NVIDIA_API_KEY_\d+$/.test(k))
    .sort()
    .map(k => process.env[k])
    .filter(Boolean) as string[]
  for (const [i, key] of nvKeys.entries()) {
    chain.push({
      name: `nvidia:bolt-e4b#${i + 1}`,
      model: NVIDIA_MODEL,
      url: NVIDIA_URL,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
    })
  }
  // mistral-large fallback entries (after every bolt slot): slower but the
  // strongest reader when bolt is unavailable — a second layer of resilience
  for (const [i, key] of nvKeys.entries()) {
    chain.push({
      name: `nvidia:mistral-large#${i + 1}`,
      model: NVIDIA_MISTRAL_MODEL,
      url: NVIDIA_URL,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
    })
  }

  const orKey = process.env.OPENROUTER_API_KEY
  if (orKey) {
    for (const model of OPENROUTER_MODELS) {
      chain.push({
        name: `openrouter:${model}`,
        model,
        url: 'https://openrouter.ai/api/v1/chat/completions',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${orKey}`,
          'HTTP-Referer': process.env.OPENROUTER_REFERER || 'https://aiecg.app',
          'X-Title': 'AIECG',
        },
      })
    }
  }

  const zai = zaiCreds()
  if (zai) {
    const internal = /internal-api\.z\.ai/.test(zai.baseUrl)
    const base = zai.baseUrl.replace(/\/$/, '')
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${zai.apiKey}`,
    }
    if (internal) {
      headers['X-Z-AI-From'] = 'Z'
      if (zai.chatId) headers['X-Chat-Id'] = zai.chatId
      if (zai.userId) headers['X-User-Id'] = zai.userId
      if (zai.token) headers['X-Token'] = zai.token
    }
    chain.push({
      name: `zai:${internal ? 'glm-4.5v' : 'glm-4.5v'}`,
      model: 'glm-4.5v',
      url: internal ? `${base}/chat/completions/vision` : `${base}/chat/completions`,
      headers,
    })
  }

  return chain
}

// ---------------------------------------------------------------- call

/**
 * Transient provider errors worth retrying after a short wait:
 *  - 402 with "in-flight" wording: the free-tier key already has another
 *    request running; OpenRouter itself says "retry after in-flight
 *    requests settle".
 *  - 429 / 503: provider rate limits and momentary upstream outages.
 */
function isTransient(status: number, body: string): boolean {
  if (status === 429 || status === 503) return true
  if (status === 402 && /in-flight|in flight/i.test(body)) return true
  return false
}

/** True if a recorded error line describes a transient (retry-worthy) failure. */
function isTransientError(line: string): boolean {
  return /HTTP (429|503)\b/.test(line) || (/HTTP 402\b/.test(line) && /in-flight|in flight/i.test(line))
}

const RETRY_DELAYS_MS = [8_000, 20_000, 45_000] // ~73s of waiting max

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Send a vision chat completion across the provider chain. Transient errors
 * (concurrent-request 402, rate limits, provider hiccups) are retried with
 * backoff on the SAME model before moving down the chain, because the
 * primary model is by far the best ECG reader and the failure usually
 * clears within seconds.
 * @throws Error listing every provider failure when all of them fail.
 */
export async function zaiCreateVision(body: {
  model?: string
  messages: VisionMessage[]
  thinking?: { type: 'disabled' | 'enabled' }
}): Promise<VisionResponse> {
  const chain = providerChain()
  if (chain.length === 0) {
    throw new Error(
      'no AI provider configured: set OPENROUTER_API_KEY (or ZAI_API_KEY) in the environment'
    )
  }

  const errors: string[] = []
  // Two passes over the chain:
  //  pass 1 — try every NVIDIA key once, skipping busy ones immediately
  //           (with 4+ keys another key is free RIGHT NOW; waiting 8-45s on
  //           a busy key while a free one exists would multiply latency);
  //  pass 2 — one backoff round for transient errors (rate limits, hiccups)
  //           on the still-promising providers, then fall through to the
  //           OpenRouter fallback chain which retries with its own backoff.
  const passes: Array<{ backoff: boolean }> = [{ backoff: false }, { backoff: true }]
  let lastError = ''
  for (const pass of passes) {
    for (const p of chain) {
      const requestBody: Record<string, unknown> = {
        model: body.model || p.model,
        messages: body.messages,
      }
      if (p.name.startsWith('zai:')) {
        // thinking is a z.ai extension; other providers reject unknown fields
        requestBody.thinking = body.thinking ?? { type: 'disabled' }
      } else if (p.name.startsWith('nvidia:mistral')) {
        // reasoning model: 'low' effort completes in 2-4 min; 'high' exceeds
        // 5 minutes on this prompt (timed out 6/6 in the benchmark)
        requestBody.max_tokens = 16384
        requestBody.temperature = 0.2
        requestBody.reasoning_effort = 'low'
        requestBody.stream = false
      } else if (p.name.startsWith('nvidia:')) {
        // NVIDIA direct: explicit sampling params (their recommended defaults)
        requestBody.max_tokens = 8192
        requestBody.temperature = 0.2
        requestBody.top_p = 0.95
        requestBody.stream = false
      } else {
        // cap output tokens: OpenRouter pre-computes the request's maximum
        // possible cost from an uncapped completion and rejects low-credit
        // keys with 402 before running the request at all
        requestBody.max_tokens = 8192
      }

      // in the backoff pass, skip providers whose failure was permanent
      if (pass.backoff) {
        const prev = errors.find(e => e.startsWith(`${p.name}:`))
        if (prev && !isTransientError(prev)) continue
      }

      let response: Response
      try {
        response = await fetch(p.url, {
          method: 'POST',
          headers: p.headers,
          body: JSON.stringify(requestBody),
        })
      } catch (e) {
        lastError = `${p.name}: connection failed (${(e as Error).message})`
        errors.push(lastError)
        continue // network-level failure: next provider immediately
      }

      if (response.ok) {
        const json = (await response.json()) as VisionResponse
        const content = json.choices?.[0]?.message?.content
        if (content) {
          // permanent observability line: which provider actually answered
          console.log(`[vision] answered by ${p.name} in ${p.model}`)
          return json
        }
        lastError = `${p.name}: empty response`
        errors.push(lastError)
        continue
      }

      const t = await response.text().catch(() => '')
      lastError = `${p.name}: HTTP ${response.status} ${t.slice(0, 160)}`
      errors.push(lastError)
      // transient failure in the backoff pass: brief wait before the next
      // candidate (the OpenRouter tail of the chain still backs us up)
      if (pass.backoff && isTransient(response.status, t)) {
        await sleep(RETRY_DELAYS_MS[0])
      }
    }
  }

  // Human-friendly message; the technical log goes to the server console.
  const isBusy = errors.some((e) => /in-flight|429|503/i.test(e))
  console.error('[vision] all providers failed:', errors.join(' | '))
  if (isBusy) {
    throw new Error(
      'AI_BUSY: خوادم الذكاء الاصطناعي مشغولة حالياً بطلبات أخرى — انتظر دقيقة ثم أعد المحاولة'
    )
  }
  throw new Error(
    'AI_FAILED: تعذر إصدار التقرير من مزود الذكاء الاصطناعي — حاول مرة أخرى بعد قليل، وإن استمر الخطأ جرّب صورة أوضح'
  )
}
