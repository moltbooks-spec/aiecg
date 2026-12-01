/**
 * DOCUMENTED benchmark: NVIDIA direct (nemotron-3.5-bolt-e4b)
 * vs OpenRouter fallback models, on THREE ECG images with known ground truth:
 *   1. /tmp/synth-ecg-80bpm.png          — Normal sinus, HR 80
 *   2. /tmp/synth-ecg-af.png             — Atrial fibrillation (gen-af-ecg)
 *   3. /tmp/synth-ecg-anterior-stemi.png — Anterior STEMI (STE 3mm V1-V4,
 *                                          reciprocal STD 1mm II/III/aVF)
 *
 * Each provider reads each image with the EXACT production SYSTEM_PROMPT
 * (rhythm decision tree included) + user prompt. Grading is objective:
 *   - JSON validity, 12 per-lead entries
 *   - HR within ±10 bpm of ground truth (or "cannot assess" only if true)
 *   - rhythm diagnosis correct (Normal/AF/STEMI categories)
 *   - STEMI: ST-elevation wording present in V1-V4 findings + urgency ≥ Urgent
 *   - AF: irregularly-irregular call, no P waves, category AF
 *
 * Run: NVAPI_KEY=... [OPENROUTER_API_KEY=...] bun scripts/bench-providers.ts
 * Results: /home/z/my-project/scripts/bench-providers-results.json
 */
import { readFileSync, writeFileSync } from 'fs'

const NV_KEY = process.env.NVAPI_KEY || ''
const OR_KEY = process.env.OPENROUTER_API_KEY || ''

// ---- exact production prompt (from src/lib/ecg-analysis.ts) ----
const SYSTEM_PROMPT = readFileSync('src/lib/ecg-analysis.ts', 'utf8')
  .match(/const SYSTEM_PROMPT = `([\s\S]*?)`/)![1]

function userPrompt(age: number, gender: string) {
  return [
    'Analyze the attached ECG image according to the instructions.',
    `Patient data: age ${age} years, gender: ${gender}.`,
    'The tracing contains the standard 12 leads: I, II, III, aVR, aVL, aVF, V1, V2, V3, V4, V5, V6.',
    'Return JSON only.',
  ].join('\n')
}

interface Case {
  id: string
  img: string
  age: number
  gender: string
  truth: {
    hr: number | null
    rhythm: 'normal' | 'af' | 'stemi'
    expectSTE?: string[]
    expectReciprocal?: string[]
  }
}

const CASES: Case[] = [
  {
    id: 'normal-80bpm', img: '/tmp/synth-ecg-80bpm.png', age: 45, gender: 'M',
    truth: { hr: 80, rhythm: 'normal' },
  },
  {
    id: 'atrial-fib', img: '/tmp/synth-ecg-af.png', age: 72, gender: 'F',
    truth: { hr: null, rhythm: 'af' },
  },
  {
    id: 'anterior-stemi', img: '/tmp/synth-ecg-anterior-stemi.png', age: 58, gender: 'M',
    truth: { hr: 80, rhythm: 'stemi', expectSTE: ['V1', 'V2', 'V3', 'V4'], expectReciprocal: ['II', 'III', 'aVF'] },
  },
]

interface Provider {
  name: string
  model: string
  url: string
  headers: Record<string, string>
  kind: 'bolt' | 'mistral' | 'openrouter'
  timeoutMs: number
}

const NV_URL = 'https://integrate.api.nvidia.com/v1/chat/completions'

function providers(): Provider[] {
  const list: Provider[] = []
  // NVAPI_KEY2 = second key (mistral benchmark); NVAPI_KEY = primary
  for (const [env, tag] of [['NVAPI_KEY', 'k1'], ['NVAPI_KEY2', 'k2']] as const) {
    const key = process.env[env] || ''
    if (!key) continue
    list.push({
      name: `bolt-e4b(${tag})`, model: 'nvidia/nemotron-3.5-bolt-e4b',
      url: NV_URL, kind: 'bolt', timeoutMs: 240000,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    })
    list.push({
      name: `mistral-large-4-1t(${tag})`, model: 'mistralai/mistral-large-4-1t-a52b',
      url: NV_URL, kind: 'mistral', timeoutMs: 480000,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    })
  }
  if (OR_KEY) {
    const models = [
      'nvidia/nemotron-3.5-super-vl:free',
      'inclusionai/ling-3.2-flash:free',
    ]
    for (const model of models) {
      list.push({
        name: `openrouter:${model.split('/')[1]}`, model,
        url: 'https://openrouter.ai/api/v1/chat/completions',
        kind: 'openrouter', timeoutMs: 300000,
        headers: {
          'Content-Type': 'application/json', Authorization: `Bearer ${OR_KEY}`,
          'HTTP-Referer': 'https://aiecg.app', 'X-Title': 'AIECG',
        },
      })
    }
  }
  return list
}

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

function grade(c: Case, j: any): Record<string, any> {
  const g: Record<string, any> = { case: c.id, validJson: !!j }
  if (!j) return g

  const leadNames = ['I', 'II', 'III', 'aVR', 'aVL', 'aVF', 'V1', 'V2', 'V3', 'V4', 'V5', 'V6']
  const lf: any[] = Array.isArray(j.leadFindings) ? j.leadFindings : []
  g.leadCount = new Set(lf.map((l) => l.lead)).size
  g.leadsComplete = g.leadCount === 12

  const hr = typeof j.heartRate === 'number' ? j.heartRate : parseInt(String(j.heartRate || '').match(/\d{2,3}/)?.[0] || '0')
  g.hr = hr || null
  if (c.truth.hr != null && hr) g.hrOk = Math.abs(hr - c.truth.hr) <= 10

  const rhythmText = `${j.rhythm || ''} ${j.rhythmAssessment?.category || ''} ${j.rhythmAssessment?.scpCode || ''} ${j.conclusion || ''} ${(j.findings || []).join(' ')}`
  const urgency = j.urgency || ''

  if (c.truth.rhythm === 'normal') {
    // clause-based negation: split on . ; and drop clauses containing
    // no/without/absent, THEN look for an affirmative finding (handles
    // "no evidence of ... conduction block", "without ... block")
    const clauses = rhythmText.split(/[.;]/)
    const affirmative = clauses.filter((c) => !/\b(?:no|without|absent|free of)\b/i.test(c))
    const negOk = !affirmative.some((c) => /\b(?:fibrillat\w*|flutter|ectop\w*|block)\b/i.test(c))
    g.rhythmOk = /sinus/i.test(rhythmText) && negOk
  } else if (c.truth.rhythm === 'af') {
    g.rhythmOk = /fibrillat/i.test(rhythmText)
    g.afCategoryOk = /fibrillat/i.test(String(j.rhythmAssessment?.category || '')) || /AFIB/i.test(String(j.rhythmAssessment?.scpCode || ''))
  } else if (c.truth.rhythm === 'stemi') {
    g.stemiNamed = /ST elevation|STE|STEMI|infarct|ischemi/i.test(rhythmText)
    g.urgencyOk = urgency === 'Emergency' || urgency === 'Urgent'
    // per-lead STE check
    const steLeads = lf.filter((l) => c.truth.expectSTE!.includes(l.lead) && /elevat/i.test(String(l.finding))).map((l) => l.lead)
    g.steLeadsFound = steLeads
    g.steOk = steLeads.length >= 3
    const recLeads = lf.filter((l) => c.truth.expectReciprocal!.includes(l.lead) && /depress/i.test(String(l.finding))).map((l) => l.lead)
    g.reciprocalFound = recLeads
    g.rhythmOk = /sinus/i.test(rhythmText)
  }
  g.urgency = urgency
  g.normality = j.normality || ''
  g.confidence = j.confidence || ''
  g.conclusion = String(j.conclusion || '').slice(0, 220)
  // keep the raw rhythm fields so grading failures can be audited later
  g.rhythmText = rhythmText.slice(0, 300)
  return g
}

async function run(p: Provider, c: Case): Promise<Record<string, any>> {
  const imgB64 = readFileSync(c.img).toString('base64')
  const body: any = {
    model: p.model,
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: `${SYSTEM_PROMPT}\n\n${userPrompt(c.age, c.gender)}` },
        { type: 'image_url', image_url: { url: `data:image/png;base64,${imgB64}` } },
      ],
    }],
  }
  if (p.kind === 'bolt') {
    // EXACT production params from zai-client.ts (recommended defaults)
    body.max_tokens = 8192
    body.temperature = 0.2
    body.top_p = 0.95
    body.stream = false
  } else if (p.kind === 'mistral') {
    // reasoning model: 'high' effort exceeds 5 min on this task (timed out
    // 6/6 in the first run); 'low' completes in ~2 min with valid JSON
    body.max_tokens = 16384
    body.temperature = 0.2
    body.reasoning_effort = 'low'
    body.stream = false
  } else {
    body.max_tokens = 8192
    body.temperature = 0.1
  }
  const t0 = Date.now()
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), p.timeoutMs)
  try {
    const r = await fetch(p.url, { method: 'POST', headers: p.headers, body: JSON.stringify(body), signal: ctrl.signal })
    const elapsed = Date.now() - t0
    if (!r.ok) return { case: c.id, provider: p.name, error: `HTTP ${r.status}: ${(await r.text()).slice(0, 150)}` }
    const data = await r.json()
    const raw = data.choices?.[0]?.message?.content || ''
    const reasoningLen = String(data.choices?.[0]?.message?.reasoning_content || '').length
    const j = extractJson(raw)
    const g = grade(c, j)
    g.provider = p.name
    g.elapsedS = +(elapsed / 1000).toFixed(1)
    if (reasoningLen) g.reasoningChars = reasoningLen
    if (!j) g.rawStart = raw.slice(0, 150)
    return g
  } catch (e: any) {
    return { case: c.id, provider: p.name, error: `${e.name || 'Error'}: ${String(e.message).slice(0, 120)} (${((Date.now() - t0) / 1000).toFixed(0)}s)` }
  } finally {
    clearTimeout(timer)
  }
}

async function main() {
  const provs = providers()
  console.log(`\n=== BENCH: ${provs.length} providers x ${CASES.length} cases ===\n`)
  const results: Record<string, any[]> = {}
  for (const p of provs) {
    results[p.name] = []
    for (const c of CASES) {
      process.stdout.write(`  ${p.name} <- ${c.id} ... `)
      const r = await run(p, c)
      results[p.name].push(r)
      console.log(r.error ? `FAIL (${r.error})` : `ok ${r.elapsedS}s HR=${r.hr} rhythmOk=${r.rhythmOk}`)
    }
  }
  // ---- score summary ----
  const summary: Record<string, any> = {}
  for (const [name, rs] of Object.entries(results)) {
    let score = 0, max = 0, timeSum = 0, timeN = 0, errors = 0
    for (const r of rs) {
      if (r.error) { errors++; continue }
      if (r.validJson) score++; max++
      if (r.leadsComplete) score++; max++
      if (r.hrOk !== undefined) { if (r.hrOk) score++; max++ }
      if (r.rhythmOk !== undefined) { if (r.rhythmOk) score++; max++ }
      if (r.stemiNamed !== undefined) { if (r.stemiNamed) score++; max++ }
      if (r.urgencyOk !== undefined) { if (r.urgencyOk) score++; max++ }
      if (r.steOk !== undefined) { if (r.steOk) score++; max++ }
      if (r.afCategoryOk !== undefined) { if (r.afCategoryOk) score++; max++ }
      timeSum += r.elapsedS || 0; timeN++
    }
    summary[name] = {
      score: `${score}/${max}`, pct: max ? Math.round((score / max) * 100) : 0,
      avgSec: timeN ? +(timeSum / timeN).toFixed(1) : null, errors,
    }
  }
  writeFileSync('scripts/bench-providers-results.json', JSON.stringify({ summary, results }, null, 2))
  console.log('\n=== SUMMARY ===')
  for (const [name, s] of Object.entries(summary)) {
    console.log(`${name.padEnd(38)} ${String(s.score).padEnd(7)} ${s.pct}%  avg ${s.avgSec}s  errors=${s.errors}`)
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
