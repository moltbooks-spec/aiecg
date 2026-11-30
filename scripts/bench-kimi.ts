/**
 * Benchmark kimi-k3.1-pro (NVIDIA direct, streaming — non-stream hangs)
 * on the ground-truth synthetic ECG (HR=80) with the FULL production prompt.
 * Same grading as bench-nemotron-bolt.ts so results are comparable.
 *
 * Run: NVAPI_KEY=... bun /home/z/my-project/scripts/bench-kimi.ts
 */
import { readFileSync } from 'fs'

const NV_KEY = process.env.NVAPI_KEY || ''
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
    {"region": "Inferior wall (II, III, aVF)", "leads": ["II","III","aVF"], "verdict": "Normal", "evidenceLeads": [], "note": "No inferior ischemic changes"},
    {"region": "Posterior (mirror V1-V3)", "leads": ["V1","V2","V3"], "verdict": "Suggestive", "evidenceLeads": ["V1","V2"], "note": "Mirror changes consistent with posterior involvement"}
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
- "crossCheck" MUST reflect an actual comparison of the per-lead findings with the regional summary; list any inconsistency in "discrecies" or "discrepancies".`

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

function grade(raw: string, ms: number) {
  const d = extractJson(raw)
  if (!d || d.isEcg === false) {
    return { ms, valid: false, score: 0, detail: d ? `isEcg:false (${String(d.reason).slice(0,60)})` : 'invalid JSON', hr: undefined as number | undefined }
  }
  let score = 0
  const notes: string[] = []
  const req = ['quality','heartRate','rhythm','pWave','prInterval','qrsDuration','qtInterval','qtcInterval','axis','stSegment','leadFindings','regionalSummary','crossCheck','findings','conclusion','normality','urgency','recommendations','confidence']
  const missing = req.filter(k => d[k] === undefined || d[k] === null || (Array.isArray(d[k]) && (d[k] as unknown[]).length === 0))
  if (missing.length === 0) { score += 25 } else notes.push(`missing: ${missing.slice(0,4).join(',')}`)
  const lf = (d.leadFindings || []) as Array<{ lead: string }>
  const allLeads = LEADS.every(l => lf.map(x => x.lead).includes(l))
  if (lf.length === 12 && allLeads) { score += 25 } else notes.push(`leads: ${lf.length}/12`)
  const numMs = (v: unknown) => {
    const s = String(v ?? '')
    const n = parseFloat(s.replace(/[^0-9.]/g, ''))
    if (isNaN(n)) return NaN
    return /\bsec|\bs\b/i.test(s) && n < 1 ? n * 1000 : n
  }
  const hr = Number(d.heartRate)
  const pr = numMs(d.prInterval), qrs = numMs(d.qrsDuration), qt = numMs(d.qtInterval), qtc = numMs(d.qtcInterval)
  const numsOk = [hr >= 30 && hr <= 200, pr >= 80 && pr <= 400, qrs >= 40 && qrs <= 200, qt >= 250 && qt <= 550, qtc >= 300 && qtc <= 550]
  score += Math.round((numsOk.filter(Boolean).length / 5) * 25)
  if (!numsOk[0]) notes.push(`HR implausible: ${d.heartRate}`)
  const conclusion = String(d.conclusion || '')
  const recs = (d.recommendations || []) as string[]
  const rs = (d.regionalSummary || []) as unknown[]
  if (conclusion.length > 60 && recs.length >= 2 && rs.length >= 5) score += 25
  else notes.push(`thin content (concl ${conclusion.length}ch, ${recs.length} recs, ${rs.length} regions)`)
  return { ms, valid: true, score, detail: notes.join('; ') || 'clean', hr }
}

async function callKimi(): Promise<{ raw: string; ms: number }> {
  const t0 = Date.now()
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 300_000) // 5min hard cap per round
  const r = await fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
    method: 'POST',
    signal: ctrl.signal,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${NV_KEY}`, Accept: 'text/event-stream' },
    body: JSON.stringify({
      model: 'moonshotai/kimi-k3.1-pro',
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: [
          { type: 'text', text: USER_PROMPT },
          { type: 'image_url', image_url: { url: `data:image/png;base64,${IMG_B64}` } },
        ] },
      ],
      max_tokens: 16384,
      temperature: 0.6,
      top_p: 0.95,
      stream: true,
      reasoning_effort: 'low',
    }),
  })
  if (!r.ok || !r.body) throw new Error(`HTTP ${r.status} ${(await r.text()).slice(0, 150)}`)
  // parse SSE
  const reader = r.body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  let content = ''
  let reasoningWords = 0
  let done = false
  while (!done) {
    const { done: streamDone, value } = await reader.read()
    if (streamDone) break
    buf += dec.decode(value, { stream: true })
    const lines = buf.split('\n')
    buf = lines.pop() || ''
    for (const line of lines) {
      const s = line.trim()
      if (!s.startsWith('data: ')) continue
      if (s === 'data: [DONE]') { done = true; continue }
      try {
        const d = JSON.parse(s.slice(6))
        const ch = d.choices?.[0]
        const delta = ch?.delta || {}
        if (delta.content) content += delta.content
        if (delta.reasoning_content) reasoningWords += delta.reasoning_content.split(/\s+/).length
      } catch {}
    }
  }
  clearTimeout(timer)
  return { raw: content, ms: Date.now() - t0, reasoningWords } as { raw: string; ms: number; reasoningWords: number }
}

async function main() {
  if (!NV_KEY) { console.error('need NVAPI_KEY'); process.exit(1) }
  for (let round = 1; round <= 3; round++) {
    try {
      const r = await callKimi()
      const g = grade(r.raw, r.ms)
      console.log(`round ${round}: score=${g.score} (${r.ms}ms, reasoning ~${(r as { reasoningWords: number }).reasoningWords}w) | HR=${g.hr ?? '-'} | ${g.detail}`)
    } catch (e) {
      console.log(`round ${round}: FAILED — ${String((e as Error).message).slice(0, 120)}`)
    }
  }
}

main()
