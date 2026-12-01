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
  /** per-provider wall-clock timeout (ms) — a hanging provider must not eat
   *  the whole serverless window; the chain moves to the next provider. */
  timeoutMs: number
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

/** NVIDIA direct models for the ECG reading chain.
 *
 * PRIMARY — glm-5.3-flash: in head-to-head testing on real case photos
 * (Dec 2026) it was the only model that read every image correctly AND
 * consistently: VT read as "wide-complex tachycardia ~175 Emergency" on
 * every attempt, inferior/anterior STEMI caught with leads named, while
 * bolt-e4b intermittently claimed it "cannot see an image" yet still
 * returned a full hallucinated "Normal sinus 78" reading from the text
 * alone (production incident 2026-12-01: 8 consecutive chest-pain cases
 * collapsed to Normal-78/SinusTach-100 templates, one a circled anterior
 * STEMI). bolt is therefore removed from the reading chain. glm answers
 * in 60-160s with stream + reasoning_effort 'low' (first token ~2s).
 *
 * FALLBACK — mistral-large-4-1t (reasoning): correct on real photos
 * (VT read correctly on first try) but 150-250s per read under current
 * load, so it serves only when glm is unavailable, and streams (SSE) to
 * survive long reasoning phases. reasoning_effort MUST stay 'low'. */
const NVIDIA_PRIMARY_MODEL = 'z-ai/glm-5.3-flash'
const NVIDIA_FALLBACK_MODEL = 'mistralai/mistral-large-4-1t-a52b'
const NVIDIA_URL = 'https://integrate.api.nvidia.com/v1/chat/completions'

/** Build the provider chain for this request (glm fast primary, mistral
 * accuracy fallback, OpenRouter last resort). */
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
  // primary: glm-5.3-flash on every key — the only model that both sees
  // every real photo and stays consistent across repeats (see header note)
  for (const [i, key] of nvKeys.entries()) {
    chain.push({
      name: `nvidia:glm-5.3-flash#${i + 1}`,
      model: NVIDIA_PRIMARY_MODEL,
      url: NVIDIA_URL,
      timeoutMs: 270_000,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
    })
  }
  // accuracy fallback: mistral-large (reasoning) — slow, only when glm
  // fails or times out; streams to keep long reasoning phases alive
  const MISTRAL_TIMEOUT_MS = 270_000
  for (const [i, key] of nvKeys.entries()) {
    chain.push({
      name: `nvidia:mistral-large#${i + 1}`,
      model: NVIDIA_FALLBACK_MODEL,
      url: NVIDIA_URL,
      timeoutMs: MISTRAL_TIMEOUT_MS,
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
        timeoutMs: 120_000,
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
      timeoutMs: 120_000,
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

/**
 * Vision-failure tripwire. On 2026-12-01 the primary model intermittently
 * processed only the text part of the request (image silently dropped
 * server-side) and still produced a complete, confident reading from the
 * clinical notes alone — 8 consecutive chest-pain cases read as "Normal
 * sinus 78", including a circled anterior STEMI. A model that actually
 * sees the image never writes these phrases; one that didn't often
 * admits it. Such answers are failures, not readings: reject and fall
 * through to the next provider/key.
 */
const NO_IMAGE_PATTERNS: RegExp[] = [
  /cannot (?:see|view|determine|analyze)[^.]{0,60}(?:image|photograph|visual)/i,
  /(?:no|without) (?:image|photograph|visual)[^.]{0,40}(?:was )?(?:provided|attached|included)/i,
  /text-based (?:AI|model|assistant)/i,
  /(?:unable|cannot) to (?:see|view|access) (?:the )?(?:attached )?(?:image|photograph)/i,
  /image (?:appears to be )?(?:missing|not (?:provided|attached|visible|loaded))/i,
  /as a text (?:model|AI)/i,
]

function claimsNoImage(content: string): boolean {
  // scan only the head of the answer: blind answers declare themselves in
  // the first sentences; a real reading that later quotes "no image was
  // provided by the user" as a data-quality note must not be rejected
  return NO_IMAGE_PATTERNS.some((re) => re.test(content.slice(0, 400)))
}

const RETRY_DELAYS_MS = [8_000, 20_000, 45_000] // ~73s of waiting max

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Consume an OpenAI-compatible SSE stream (`data: {...}` lines ending with
 * `data: [DONE]`) and return the assembled assistant content. Reading the
 * body incrementally also keeps intermediate proxies from treating the
 * connection as idle during long reasoning phases. Returns null when the
 * stream carried no content tokens.
 */
async function consumeSseStream(response: Response, p: Provider): Promise<string | null> {
  const reader = response.body?.getReader()
  if (!reader) return null
  const decoder = new TextDecoder()
  let buffer = ''
  let content = ''
  let sawDone = false
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? '' // keep the trailing partial line
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed.startsWith('data:')) continue
        const payload = trimmed.slice(5).trim()
        if (payload === '[DONE]') {
          sawDone = true
          continue
        }
        try {
          const chunk = JSON.parse(payload) as {
            choices?: Array<{ delta?: { content?: string | null } }>
          }
          const piece = chunk.choices?.[0]?.delta?.content
          if (piece) content += piece
        } catch {
          // partial JSON split across chunks is completed by the next read
        }
      }
    }
  } catch (e) {
    // mid-stream abort/network drop: use whatever content arrived intact
    console.warn(`[vision] stream from ${p.name} ended early: ${(e as Error).message}`)
  }
  if (!sawDone && !content) return null
  return content || null
}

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
      } else if (p.name.startsWith('nvidia:')) {
        // NVIDIA direct reasoning-capable models (glm-5.3-flash primary,
        // mistral-large fallback): 'low' reasoning effort completes in
        // 60-250s; 'high' exceeds 5 minutes on this prompt.
        // STREAMING: these models can emit nothing for a long stretch
        // before the first byte; load balancers (and Bun's 300s idle
        // socket cut) drop idle non-streaming connections. SSE chunks
        // keep the socket alive.
        requestBody.max_tokens = 16384
        requestBody.temperature = 0.2
        requestBody.reasoning_effort = 'low'
        requestBody.stream = true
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
        // hard wall-clock timeout per provider: a hanging upstream must not
        // eat the serverless window — abort and move to the next provider
        const ctrl = new AbortController()
        const timer = setTimeout(() => ctrl.abort(), p.timeoutMs)
        try {
          response = await fetch(p.url, {
            method: 'POST',
            headers: p.headers,
            body: JSON.stringify(requestBody),
            signal: ctrl.signal,
          })
        } finally {
          clearTimeout(timer)
        }
      } catch (e) {
        const msg = (e as Error).name === 'AbortError'
          ? `timed out after ${Math.round(p.timeoutMs / 1000)}s`
          : (e as Error).message
        lastError = `${p.name}: ${msg}`
        errors.push(lastError)
        continue // network-level failure: next provider immediately
      }

      if (response.ok) {
        // streaming providers: consume the SSE body chunk-by-chunk (keeps
        // the socket warm through the minutes-long reasoning phase) and
        // reassemble the content into the non-streaming response shape
        if (requestBody.stream === true) {
          const content = await consumeSseStream(response, p)
          if (content && !claimsNoImage(content)) {
            console.log(`[vision] answered by ${p.name} in ${p.model}`)
            return { choices: [{ message: { content } }], model: p.model }
          }
          lastError = content
            ? `${p.name}: model claims it cannot see the image (blind answer)`
            : `${p.name}: empty stream`
          if (content) console.warn(`[vision] ${lastError}: ${content.slice(0, 120)}`)
          errors.push(lastError)
          continue
        }
        const json = (await response.json()) as VisionResponse
        const content = json.choices?.[0]?.message?.content
        if (content && !claimsNoImage(content)) {
          // permanent observability line: which provider actually answered
          console.log(`[vision] answered by ${p.name} in ${p.model}`)
          return json
        }
        lastError = content
          ? `${p.name}: model claims it cannot see the image (blind answer)`
          : `${p.name}: empty response`
        if (content) console.warn(`[vision] ${lastError}: ${content.slice(0, 120)}`)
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
