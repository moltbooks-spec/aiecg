/**
 * Head-to-head benchmark: nvidia/nemotron-3.5-bolt-e4b (NVIDIA direct API)
 * vs the current production model nvidia/nemotron-3.5-super-vl (OpenRouter).
 *
 * Same real ECG image (from the production DB), same SYSTEM_PROMPT and
 * user prompt the app sends. Each model runs 2 rounds; we grade:
 *   - JSON validity + all required keys
 *   - exactly 12 per-lead entries
 *   - plausibility of heartRate / intervals (HR 30-200, PR 80-400ms,
 *     QRS 40-200ms, QT 250-550ms, QTc 300-550ms)
 *   - non-empty conclusion/recommendations/regional summary
 *
 * Run: bun /home/z/my-project/scripts/bench-nemotron-bolt.ts
 */
import { readFileSync } from 'fs'

const NV_KEY = process.env.NVAPI_KEY || ''
const OR_KEY = process.env.OPENROUTER_API_KEY || ''
const IMG_B64 = readFileSync('/tmp/synth-ecg-80bpm.png').toString('base64')

const SYSTEM_PROMPT = `You are a cardiac electrophysiologist with 25 years of experience reading electrocardiograms. Your task is to analyze the attached ECG image and produce a structured, accurate medical reading in professional English, with a MANDATORY per-lead analysis.

Strict rules:
1. First verify that the image is a real, readable ECG. If it is not, return only {"isEcg": false, "reason": "rejection reason"}.
2. Rely exclusively on what is visible in the image. Never invent numbers that are not present; if precise measurement is impossible, give the closest estimate and mention it in the quality field.
3. Read EVERY lead INDIVIDUALLY before forming any overall impression. For each of the 12 standard leads (I, II, III, aVR, aVL, aVF, V1, V2, V3, V4, V5, V6), describe what that specific lead shows (amplitude, morphology, ST/T appearance, Q waves, R progression) and give it a severity.
4. Anchor per-lead findings to the provided SCP-ECG reference codes (PTB-XL) where applicable: assign the closest scpCode for each abnormal lead finding.
5. Assess global measurements: rhythm, heart rate, P wave, PR interval, QRS complex, QT and QTc intervals, electrical axis, ST segment, T wave, and cycle regularity.
6. Look for pathological signs: ischemia/infarction (ST elevation or depression, T inversion, pathological Q waves), arrhythmias, chamber enlargement, conduction disorders (blocks), QT prolongation, and other classic visible signs.
7. Perform the REGIONAL CROSS-CHECK: verify that regional statements are internally consistent (e.g., inferior STE in II/III/aVF with reciprocal STD in I/aVL; tall R + upright T + STD in V1-V3 suggesting posterior MI; STE in aVR with widespread STD suggesting left-main pattern). Report any discrepancies between what single leads show and what the regional summary claims.
8. Write in concise, correct medical English. The conclusion must be diagnostic and the recommendations practical.

Return JSON only, with no text outside it and no markdown fences:
{
  "isEcg": true,
  "quality": "brief description of recording quality and clarity",
  "heartRate": 75,
  "rhythm": "detailed rhythm",
  "pWave": "P wave description",
  "prInterval": "value with unit",
  "qrsDuration": "value with unit",
  "qtInterval": "value with unit",
  "qtcInterval": "value with unit",
  "axis": "electrical axis assessment",
  "stSegment": "ST segment and T wave assessment",
  "leadFindings": [
    {"lead": "I",   "scpCode": null,     "finding": "Normal P, QRS and T; no ST deviation", "severity": "Normal"},
    {"lead": "V2",  "scpCode": "STD-De", "finding": "ST depression 1.5 mm with upright T",  "severity": "Abnormal"}
  ],
  "regionalSummary": [
    {"region": "Inferior wall (II, III, aVF)", "leads": ["II","III","aVF"], "verdict": "Normal",     "evidenceLeads": [],           "note": "No inferior ischemic changes"},
    {"region": "Posterior (mirror V1-V3)",     "leads": ["V1","V2","V3"],   "verdict": "Suggestive", "evidenceLeads": ["V1","V2"],  "note": "Mirror changes consistent with posterior involvement"}
  ],
  "crossCheck": {
    "regionalConsistency": "Consistent",
    "discrepancies": [],
    "notes": "Regional statements match individual lead findings; reciprocal patterns verified."
  },
  "findings": ["finding 1", "finding 2"],
  "conclusion": "concise diagnostic conclusion",
  "normality": "Normal | Borderline | Abnormal",
  "urgency": "Routine | Urgent | Emergency",
  "recommendations": ["recommendation 1", "recommendation 2"],
  "confidence": "High | Medium | Low"
}

PER-LEAD REQUIREMENTS (critical):
- "leadFindings" MUST contain exactly one entry for each of the 12 leads present in the tracing (use the standard names I, II, III, aVR, aVL, aVF, V1..V6; if a lead is unreadable, say so explicitly in its finding with severity "Borderline").
- "regionalSummary" MUST cover at least: Anterior (V3-V4), Septal (V1-V2), Lateral (I, aVL, V5-V6), Inferior (II, III, aVF), and a posterior assessment (mirror of V1-V3).
- "crossCheck" MUST reflect an actual comparison of the per-lead findings with the regional summary; list any inconsistency in "discrepancies".`

const USER_PROMPT = `Analyze the attached ECG image according to the instructions.
Patient data: age 58 years, gender: Male.
The tracing contains the standard 12 leads: I, II, III, aVR, aVL, aVF, V1, V2, V3, V4, V5, V6.
Return JSON only.`

const LEADS = ['I','II','III','aVR','aVL','aVF','V1','V2','V3','V4','V5','V6']

function extractJson(raw: string): Record<string, unknown> | null {
  const text = raw.trim()
  try { return JSON.parse(text) } catch {}
  const m = text.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (m) { try { return JSON.parse(m[1]) } catch {} }
  const s = text.indexOf('{'), e = text.lastIndexOf('}')
  if (s >= 0 && e > s) { try { return JSON.parse(text.slice(s, e + 1)) } catch {} }
  return null
}

function grade(name: string, raw: string, ms: number) {
  const d = extractJson(raw)
  if (!d || d.isEcg === false) {
    return { name, ms, valid: false, score: 0, detail: d ? `isEcg:false (${String(d.reason).slice(0,60)})` : 'invalid JSON', rawHead: raw.slice(0, 300) }
  }
  let score = 0
  const notes: string[] = []
  // required keys
  const req = ['quality','heartRate','rhythm','pWave','prInterval','qrsDuration','qtInterval','qtcInterval','axis','stSegment','leadFindings','regionalSummary','crossCheck','findings','conclusion','normality','urgency','recommendations','confidence']
  const missing = req.filter(k => d[k] === undefined || d[k] === null || (Array.isArray(d[k]) && (d[k] as unknown[]).length === 0))
  if (missing.length === 0) { score += 25 } else notes.push(`missing: ${missing.slice(0,4).join(',')}`)
  // 12 leads
  const lf = (d.leadFindings || []) as Array<{ lead: string }>
  const leadNames = lf.map(x => x.lead)
  const allLeads = LEADS.every(l => leadNames.includes(l))
  if (lf.length === 12 && allLeads) { score += 25 } else notes.push(`leads: ${lf.length}/12`)
  // plausible numbers
  const hr = Number(d.heartRate)
  const numMs = (v: unknown) => {
    const s = String(v ?? '')
    const n = parseFloat(s.replace(/[^0-9.]/g, ''))
    if (isNaN(n)) return NaN
    return /\bsec|\bs\b/i.test(s) && n < 1 ? n * 1000 : n  // "0.16 s" -> 160 ms
  }
  const pr = numMs(d.prInterval), qrs = numMs(d.qrsDuration), qt = numMs(d.qtInterval), qtc = numMs(d.qtcInterval)
  const hrOk = hr >= 30 && hr <= 200
  const prOk = pr >= 80 && pr <= 400, qrsOk = qrs >= 40 && qrs <= 200
  const qtOk = qt >= 250 && qt <= 550, qtcOk = qtc >= 300 && qtc <= 550
  const numsOk = [hrOk, prOk, qrsOk, qtOk, qtcOk]
  score += Math.round((numsOk.filter(Boolean).length / 5) * 25)
  if (!hrOk) notes.push(`HR implausible: ${d.heartRate}`)
  if (!prOk) notes.push(`PR implausible: ${d.prInterval}`)
  if (!qrsOk) notes.push(`QRS implausible: ${d.qrsDuration}`)
  if (!qtOk) notes.push(`QT implausible: ${d.qtInterval}`)
  if (!qtcOk) notes.push(`QTc implausible: ${d.qtcInterval}`)
  // substance
  const conclusion = String(d.conclusion || '')
  const recs = (d.recommendations || []) as string[]
  const rs = (d.regionalSummary || []) as unknown[]
  if (conclusion.length > 60 && recs.length >= 2 && rs.length >= 5) score += 25
  else notes.push(`thin content (concl ${conclusion.length}ch, ${recs.length} recs, ${rs.length} regions)`)
  return { name, ms, valid: true, score, detail: notes.join('; ') || 'clean', hr, rhythm: String(d.rhythm).slice(0,50), normality: d.normality, urgency: d.urgency }
}

async function callNvidia(): Promise<{ raw: string; ms: number }> {
  const t0 = Date.now()
  const r = await fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${NV_KEY}` },
    body: JSON.stringify({
      model: 'nvidia/nemotron-3.5-bolt-e4b',
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: [
          { type: 'text', text: USER_PROMPT },
          { type: 'image_url', image_url: { url: `data:image/png;base64,${IMG_B64}` } },
        ] },
      ],
      temperature: 0.2, top_p: 0.95, max_tokens: 8192, stream: false,
    }),
  })
  const j = await r.json() as { choices?: Array<{ message?: { content?: string } }>; error?: unknown }
  if (!r.ok || j.error) throw new Error(`HTTP ${r.status} ${JSON.stringify(j.error).slice(0,150)}`)
  return { raw: j.choices?.[0]?.message?.content || '', ms: Date.now() - t0 }
}

async function callOpenRouter(): Promise<{ raw: string; ms: number }> {
  const t0 = Date.now()
  const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${OR_KEY}` },
    body: JSON.stringify({
      model: 'nvidia/nemotron-3.5-super-vl:free',
      max_tokens: 8192,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: [
          { type: 'text', text: USER_PROMPT },
          { type: 'image_url', image_url: { url: `data:image/png;base64,${IMG_B64}` } },
        ] },
      ],
    }),
  })
  const j = await r.json() as { choices?: Array<{ message?: { content?: string; reasoning?: string } }>; error?: unknown }
  if (!r.ok || j.error) throw new Error(`HTTP ${r.status} ${JSON.stringify(j.error).slice(0,150)}`)
  const c = j.choices?.[0]?.message?.content || ''
  return { raw: c, ms: Date.now() - t0 }
}

async function main() {
  if (!NV_KEY || !OR_KEY) { console.error('need NVAPI_KEY and OPENROUTER_API_KEY env'); process.exit(1) }
  const results: Array<ReturnType<typeof grade> & { round: number }> = []

  for (let round = 1; round <= 3; round++) {
    // run one from each provider in parallel
    const [nv, or] = await Promise.all([
      callNvidia().then(r => grade('bolt-e4b (NVIDIA direct)', r.raw, r.ms)).catch(e => ({ name: 'bolt-e4b (NVIDIA direct)', ms: 0, valid: false, score: 0, detail: String(e.message).slice(0,100) })),
      callOpenRouter().then(r => grade('super-vl (OpenRouter current)', r.raw, r.ms)).catch(e => ({ name: 'super-vl (OpenRouter current)', ms: 0, valid: false, score: 0, detail: String(e.message).slice(0,100) })),
    ])
    results.push({ ...nv, round }, { ...or, round })
    console.log(`round ${round}: bolt-e4b score=${nv.score} (${nv.ms}ms) | super-vl score=${or.score} (${or.ms}ms)`)
  }

  console.log('\n===== FINAL REPORT =====')
  for (const g of ['bolt-e4b (NVIDIA direct)', 'super-vl (OpenRouter current)']) {
    const rs = results.filter(r => r.name === g)
    const avg = rs.reduce((a, r) => a + r.score, 0) / rs.length
    const avgMs = rs.reduce((a, r) => a + r.ms, 0) / rs.length
    console.log(`${g}: avg score ${avg.toFixed(1)}/100 | avg ${Math.round(avgMs)}ms | rounds: ${rs.map(r => r.score).join(', ')}`)
    for (const r of rs) console.log(`   r${r.round}: score=${r.score} | HR=${(r as { hr?: number }).hr ?? '-'} | ${r.detail}`)
    // dump raw JSON lengths for invalid rounds
    for (const r of rs) if (!r.valid) console.log(`   r${r.round} INVALID — raw head: ${String((r as { rawHead?: string }).rawHead || '').slice(0, 200)}`)
  }
}

main()
