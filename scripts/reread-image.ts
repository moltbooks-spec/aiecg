/**
 * Re-read a real ECG image with the EXACT production prompt through
 * bolt-e4b AND mistral-large, to reproduce the "normal" misreading.
 * Usage: bun scripts/reread-image.ts <image-path>
 */
import { readFileSync } from 'fs'

const imgPath = process.argv[2] || '/home/z/my-project/upload/images (3).jpeg'
const KEYS = [
  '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',
  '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',
]
const URL_ = 'https://integrate.api.nvidia.com/v1/chat/completions'

const SYSTEM_PROMPT = readFileSync('src/lib/ecg-analysis.ts', 'utf8')
  .match(/const SYSTEM_PROMPT = `([\s\S]*?)`/)![1]

const userPrompt = `Analyze the attached ECG image according to the instructions.
Patient data: age 55 years, gender: M.
The tracing contains the standard 12 leads: I, II, III, aVR, aVL, aVF, V1, V2, V3, V4, V5, V6.
Return JSON only.`

function extractJson(raw: string): any | null {
  if (!raw) return null
  let text = raw.trim()
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/)
  if (fence) text = fence[1].trim()
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start === -1 || end === -1) return null
  try { return JSON.parse(text.slice(start, end + 1)) } catch { return null }
}

async function run(name: string, model: string, key: string, extra: Record<string, unknown>) {
  const imgB64 = readFileSync(imgPath).toString('base64')
  const body = {
    model,
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: `${SYSTEM_PROMPT}\n\n${userPrompt}` },
        { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${imgB64}` } },
      ],
    }],
    ...extra,
  }
  const t0 = Date.now()
  const ctrl = new AbortController()
  setTimeout(() => ctrl.abort(), 360000)
  try {
    const r = await fetch(URL_, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    })
    if (!r.ok) return { name, error: `HTTP ${r.status}: ${(await r.text()).slice(0, 120)}` }
    const data = await r.json()
    const raw = data.choices?.[0]?.message?.content || ''
    const j = extractJson(raw)
    if (!j) return { name, error: 'unparseable', rawStart: raw.slice(0, 120) }
    return {
      name, elapsed: +((Date.now() - t0) / 1000).toFixed(0) + 's',
      isEcg: j.isEcg, hr: j.heartRate, rhythm: String(j.rhythm || '').slice(0, 120),
      rhythmCategory: j.rhythmAssessment?.category, rhythmScp: j.rhythmAssessment?.scpCode,
      normality: j.normality, urgency: j.urgency, confidence: j.confidence,
      conclusion: String(j.conclusion || '').slice(0, 200),
    }
  } catch (e: any) {
    return { name, error: `${e.name}: ${String(e.message).slice(0, 100)}` }
  }
}

const results = [
  await run('bolt-e4b', 'nvidia/nemotron-3.5-bolt-e4b', KEYS[0], { max_tokens: 8192, temperature: 0.2, top_p: 0.95, stream: false }),
  await run('mistral-large', 'mistralai/mistral-large-4-1t-a52b', KEYS[1], { max_tokens: 16384, temperature: 0.2, reasoning_effort: 'low', stream: false }),
]
console.log(JSON.stringify({ image: imgPath, results }, null, 2))
