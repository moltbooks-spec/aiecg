/**
 * EXPERIMENT: isolate which prompt block breaks mistral-large on the user's
 * real VT image. Same model, same image, three prompt variants:
 *   A) system only (short, no reference/learning)
 *   B) system + reference framework (production knowledge block)
 *   C) system + learning block (verified cases + reference anchors)
 * D) full production prompt (A+B+C) — reproduces the app behavior
 * Run: bun scripts/ablate-prompt.ts <image-path>
 */
import { readFileSync } from 'fs'

const imgPath = process.argv[2] || '/home/z/my-project/upload/images (3).jpeg'
const KEYS = [
  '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',
  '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',
]
const URL_ = 'https://integrate.api.nvidia.com/v1/chat/completions'

const ecgSrc = readFileSync('src/lib/ecg-analysis.ts', 'utf8')
const SYSTEM_PROMPT = ecgSrc.match(/const SYSTEM_PROMPT = `([\s\S]*?)`\n\nfunction buildUserPrompt/)![1]
// assemble the user prompt the same way the production code does
const leadNamesFix = [
  'Analyze the attached ECG image according to the instructions.',
  'Patient data: age 55 years, gender: Male.',
  'The tracing contains the standard 12 leads: I, II, III, aVR, aVL, aVF, V1, V2, V3, V4, V5, V6.',
  'Return JSON only.',
].join('\n')
console.log('user prompt assembled, length:', leadNamesFix.length)

// reference + learning blocks: extract via a tiny TS transpile-free hack —
// these are DB-backed; instead of importing, use the dev API? Simpler:
// capture them from the running app by calling the analysis route? Too heavy.
// Instead: approximate by calling the exported functions through bun's
// transpiler with tsconfig paths stubbed.
const knowledgeSrc = readFileSync('src/lib/ecg-knowledge.ts', 'utf8')
// buildReferencePrompt is async and imports @/lib/knowledge-db (DB) — for the
// ablation we inline a static reconstruction of its output structure with the
// static fallback table (no DB), same as the module does when DB is down.
// NOTE: the app DID have DB access, so block B here ~= static fallback.

async function run(name: string, prompt: string, keyIdx = 0) {
  const imgB64 = readFileSync(imgPath).toString('base64')
  const t0 = Date.now()
  const ctrl = new AbortController()
  setTimeout(() => ctrl.abort(), 360000)
  try {
    const r = await fetch(URL_, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEYS[keyIdx]}` },
      body: JSON.stringify({
        model: 'mistralai/mistral-large-4-1t-a52b',
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${imgB64}` } },
          ],
        }],
        max_tokens: 16384, temperature: 0.2, reasoning_effort: 'low', stream: false,
      }),
      signal: ctrl.signal,
    })
    if (!r.ok) return { name, error: `HTTP ${r.status}` }
    const d = await r.json()
    const raw = d.choices?.[0]?.message?.content || ''
    const s = raw.indexOf('{'), e = raw.lastIndexOf('}')
    if (s === -1) return { name, error: 'no json' }
    let j: any
    try { j = JSON.parse(raw.slice(s, e + 1)) } catch { return { name, error: 'unparseable' } }
    return {
      name, secs: Math.round((Date.now() - t0) / 1000),
      hr: j.heartRate, normality: j.normality, urgency: j.urgency,
      rhythm: String(j.rhythmAssessment?.category || j.rhythm || '').slice(0, 60),
      scp: j.rhythmAssessment?.scpCode,
      conclusion: String(j.conclusion || '').slice(0, 130),
    }
  } catch (e: any) {
    return { name, error: `${e.name}: ${String(e.message).slice(0, 60)}` }
  }
}

// Variant A: system + user only
const A = await run('A-system-only', `${SYSTEM_PROMPT}\n\n${leadNamesFix}`, 0)
console.log(JSON.stringify(A))

// Variant D: full production prompt — rebuild the exact text the app sent.
// The app's learning block for THIS patient was non-trivial (reference
// anchors + rhythm library). Reconstruct it from the dev server: we logged
// nothing, so instead grab equivalent text: call the module functions via
// the dev server API? Use a direct bun eval of the TS module with DATABASE_URL.
const learningBlock = await (async () => {
  try {
    const mod = await import('./src/lib/ecg-learning.ts')
    const block = await mod.buildLearningPrompt({ patientAge: 55, patientGender: 'Male', signals: null })
    return block
  } catch (e) {
    console.log('learning import failed:', String(e).slice(0, 100))
    return ''
  }
})()
const referenceBlock = await (async () => {
  try {
    const mod = await import('./src/lib/ecg-knowledge.ts')
    return await mod.buildReferencePrompt()
  } catch (e) {
    console.log('knowledge import failed:', String(e).slice(0, 100))
    return ''
  }
})()
console.log('reference block length:', referenceBlock.length, '| learning block length:', learningBlock.length)

const B = await run('B-system+reference', `${SYSTEM_PROMPT}\n\n${referenceBlock}\n\n${leadNamesFix}`, 0)
console.log(JSON.stringify(B))
const C = await run('C-system+learning', `${SYSTEM_PROMPT}\n\n${learningBlock}\n\n${leadNamesFix}`, 1)
console.log(JSON.stringify(C))
const D = await run('D-full-production', `${SYSTEM_PROMPT}\n\n${referenceBlock}\n\n${learningBlock}\n\n${leadNamesFix}`, 1)
console.log(JSON.stringify(D))
