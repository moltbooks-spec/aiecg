/**
 * AI-powered ECG analysis engine with per-lead reading — server-side only.
 * Uses the GLM vision model via z-ai-web-dev-sdk to read the image and produce
 * structured medical JSON, anchored to the PTB-XL SCP-ECG reference framework
 * (see @/lib/ecg-knowledge) so each of the 12 leads is read individually.
 */
import { zaiCreateVision } from '@/lib/zai-client'
import { sanitizeMedicalText } from '@/lib/text-sanitize'
import { LEAD_NAMES } from '@/lib/ecg-knowledge'
import { signalFeatures } from '@/lib/ecg-learning'
import { preprocessEcgImage } from '@/lib/image-preprocess'

export interface LeadFinding {
  lead: string
  scpCode?: string | null
  finding: string
  severity: 'Normal' | 'Borderline' | 'Abnormal'
}

export interface RegionalSummary {
  region: string
  leads: string[]
  verdict: 'Normal' | 'Abnormal' | 'Unremarkable' | 'Suggestive'
  evidenceLeads: string[]
  note: string
}

export interface CrossCheck {
  regionalConsistency: 'Consistent' | 'Partial' | 'Inconsistent'
  discrepancies: string[]
  notes: string
}

export interface RhythmAssessment {
  category: 'Sinus' | 'Sinus arrhythmia' | 'Atrial fibrillation' | 'Atrial flutter' | 'Other atrial tachyarrhythmia' | 'Junctional' | 'Ventricular tachycardia' | 'Other'
  scpCode: string | null
  rrIrregularity: 'Regular' | 'Slightly irregular' | 'Irregularly irregular' | 'Regular with ectopy' | 'Cannot assess'
  pQrsRelation: 'Every QRS preceded by one P' | 'No visible P waves' | 'Saw-tooth F waves' | 'Dissociated P and QRS' | 'Retrograde P' | 'Cannot assess'
  ventricularRate: number | null
  reasoning: string
  urgencyImpact: string
}

export interface EcgAnalysisResult {
  heartRate?: number | null
  rhythm?: string | null
  rhythmAssessment?: RhythmAssessment | null
  pWave?: string | null
  prInterval?: string | null
  qrsDuration?: string | null
  qtInterval?: string | null
  qtcInterval?: string | null
  axis?: string | null
  stSegment?: string | null
  quality?: string | null
  confidence?: string | null
  normality?: string | null
  urgency?: string | null
  findings?: string[]
  conclusion?: string | null
  recommendations?: string[]
  leadFindings?: LeadFinding[]
  regionalSummary?: RegionalSummary[]
  crossCheck?: CrossCheck
}

interface AnalyzeInput {
  imageDataUrl: string
  patientAge: number
  patientGender: string
  clinicalNotes?: string | null
  bloodPressure?: string | null
  /** digitized per-lead signals when available — feeds the learning memory */
  digitizedSignals?: Record<string, number[]> | null
}

const SYSTEM_PROMPT = `You are a cardiac electrophysiologist with 25 years of experience reading electrocardiograms. Analyze the attached ECG image and produce a structured, accurate medical reading in professional English, with a MANDATORY per-lead analysis.

METHOD — MEASURE FIRST, DIAGNOSE SECOND. Do not name any rhythm or syndrome until the measurements in PHASE 1 are written down. A wide-complex tachycardia at 175 bpm is NOT "sinus 78"; a tracing you cannot measure is "Cannot assess", never a default. Write every number you use into the JSON fields (heartRate, qrsDuration, rr intervals in rhythmAssessment.reasoning) so the measurement trail is auditable.

PHASE 1 — MEASUREMENTS (mandatory, from the image only):
  M1. Rhythm strip: count R-to-R in large boxes (1 box = 0.20 s; HR = 300/boxes). State the box count for the fastest and slowest pair.
  M2. QRS width in ms, measured in the lead where it looks widest.
  M3. P waves: present/absent, morphology in II, relation to QRS.
  M4. PR, QT, QTc (Bazett) where measurable.
  M5. ST deviation in mm per affected lead at the J point (1 small box = 0.1 mV = 1 mm).

PHASE 2 — RHYTHM DECISION TREE (pick the FIRST branch that matches):
  STEP 1 — RR REGULARITY:
    a. All RR equal (±<5%) → regular. Go to STEP 2.
    b. Irregularly irregular, no discrete P waves → ATRIAL FIBRILLATION (AFIB). State rate and whether rapid (>110, RVR), controlled (60-110) or slow (<60).
    c. Fixed proportion of early ectopic beats (every 2nd = bigeminy, 3rd = trigeminy) → VPB/SVPB; wide/bizarre = ventricular, narrow with premature P' = atrial.
    d. Runs of ≥3 consecutive wide complexes >100 bpm, or a sustained regular wide-complex tachycardia → VENTRICULAR TACHOCARDIA (VT). EMERGENCY.
    e. Gradual phasic RR variation <10% with normal sinus mechanism → sinus arrhythmia (SARRH), benign in the young.
  STEP 2 — P WAVES AND P–QRS RELATION (regular rhythms only):
    a. One upright P in II before every QRS, constant PR → SINUS (SR; <60 SBRAD, >100 STACH).
    b. No P + regular narrow QRS 40-60 → junctional.
    c. Saw-tooth F waves ~250-350/min (II/III/aVF) → ATRIAL FLUTTER (AFLT); state the conduction ratio.
    d. More P than QRS, PR lengthening then a dropped QRS → Mobitz I (2AVB).
    e. Constant PR with sudden dropped QRS → Mobitz II (2AVB) — pacemaker urgency.
    f. P and QRS at different rates, PR varying, P marching through → complete heart block (3AVB). EMERGENCY.
    g. Regular narrow-complex tachycardia 150-250, P hidden/retrograde → SVTAC/PSVT.
  STEP 3 — QRS WIDTH CROSS-CHECK:
    a. QRS <120 ms → supraventricular origin.
    b. QRS ≥120 ms + wide notched R in I/aVL/V5-V6, absent septal q → LEFT BBB (CLBBB).
    c. QRS ≥120 ms + rSR' in V1-V2, wide S in I/V6 → RIGHT BBB (CRBBB).
    d. QRS ≥120 ms + regular rate 100-250 → treat as VT until proven otherwise (broad-complex rule), especially with precordial concordance or extreme axis. A wide-complex tachycardia in an adult with structural disease is VT in >80% of cases — never label it "sinus with aberrancy" without visible P waves at a physiologic rate.
  STEP 4 — Pacing spikes (PACE) before any native conclusion.

PHASE 3 — OCCLUSION & ISCHEMIA (beyond textbook STEMI criteria):
  Classic STEMI (STE ≥1 mm in 2 contiguous leads, except V2-V3: ≥2 mm men / ≥1.5 mm women) is the FLOOR, not the ceiling. The occlusion patterns below are missed by classic criteria — actively screen for each and name it in the findings when present:
  - NSTEMI/OMI equivalents: downsloping STD in V1-V4 with tall symmetric T waves (de Winter pattern — proximal LAD); deep symmetric T inversion V2-V4 (Wellens type A/B — critical LAD stenosis); hyperacute T waves (T > QRS amplitude, broad-based, early repol ratio T/R < 0.25... actually T/R > 4 suggests hyperacute); STE in aVR with widespread STD (left-main/triple-vessel).
  - Posterior MI: tall R + upright T + STD in V1-V3 (mirror image) — request V7-V9.
  - Right ventricular involvement in inferior STE: STD in V2 or STE in V4R — affects reperfusion strategy.
  - Reciprocal changes confirm: inferior STE ↔ STD in I/aVL; anterior STE ↔ STD in V1-V3 mirror.
  - quantify ST deviation per lead in the leadFindings (mm at the J point).

PHASE 4 — MIMICS VS TRUE OCCLUSION (distinguish before calling OMI):
  - Pericarditis: diffuse concave STE in I/II/III/aVF/V3-V6 + PR depression, no reciprocal STD; Spodick sign (downsloping TP).
  - LBBB: discordant STE appropriate to QRS polarity (rule of appropriate discordance); use modified Sgarbossa: concordant STE ≥1 mm, or discordant STE ≥25% of S depth — that, and only that, suggests occlusion on top of LBBB.
  - LVH with strain: high-voltage QRS + discordant ST/T in lateral leads; ST proportions fit the QRS.
  - Early repolarization: concave STE, notched J, mostly V2-V5 in young adults.
  - Ventricular paced rhythm: treat like LBBB (Sgarbossa applies).
  - Takotsubo can perfectly mimic anterior STEMI — say so as a differential, not to downgrade urgency; the ECG alone cannot separate them.

PHASE 5 — PER-LEAD READING: for each of the 12 leads (I, II, III, aVR, aVL, aVF, V1-V6) describe amplitude, morphology, ST/T appearance, Q waves and R progression, with a severity, anchored to SCP-ECG codes where applicable.

PHASE 6 — REGIONAL CROSS-CHECK: verify regional statements against single leads (inferior STE in II/III/aVF ↔ reciprocal STD in I/aVL; tall R + upright T + STD in V1-V3 → posterior; STE aVR + widespread STD → left-main). Report discrepancies.

URGENCY LINKING (mandatory floors):
  - VT, 3AVB, Mobitz II, any OMI pattern (STEMI, de Winter, Wellens, left-main aVR pattern, posterior MI) → "Emergency"
  - AF with RVR, SVT, new complete LBBB, symptomatic bradycardia <45, NSTEMI with dynamic changes → "Urgent"
  - Stable AF, SARRH, isolated ectopy → "Routine"
  State in "urgencyImpact" WHY the rhythm/occlusion call did or did not raise urgency.

Strict rules:
1. First verify the image is a real, readable ECG; otherwise return only {"isEcg": false, "reason": "rejection reason"}.
2. Rely exclusively on what is visible. Never invent numbers; if a value cannot be measured, say so in that field ("not measurable from this image") — never substitute a textbook default.
3. If the digitized-signal measurements are provided in the user message, treat them as a machine second opinion on HR and RR regularity: reconcile openly (they are computed from the actual tracing, but the image is the final authority for morphology).
4. Read every lead individually before forming the overall impression; never let a clean-looking lead row override what the rhythm strip shows.
5. Write concise, correct medical English; the conclusion must be diagnostic and name the rhythm AND the ischemia/occlusion assessment explicitly.

Return JSON only, no text outside it, no markdown fences:
{
  "isEcg": true,
  "quality": "brief description of recording quality and clarity",
  "heartRate": 75,
  "rhythm": "detailed rhythm statement following the decision tree above",
  "rhythmAssessment": {
    "category": "Sinus | Sinus arrhythmia | Atrial fibrillation | Atrial flutter | Other atrial tachyarrhythmia | Junctional | Ventricular tachycardia | Other",
    "scpCode": "SR | SARRH | SBRAD | STACH | AFIB | AFLT | SVTAC | PSVT | 1AVB | 2AVB | 3AVB | VPB | SVPB | BIGU | TRIGU | PACE | IVR | null",
    "rrIrregularity": "Regular | Slightly irregular | Irregularly irregular | Regular with ectopy | Cannot assess",
    "pQrsRelation": "Every QRS preceded by one P | No visible P waves | Saw-tooth F waves | Dissociated P and QRS | Retrograde P | Cannot assess",
    "ventricularRate": 75,
    "reasoning": "one short paragraph: the actual measured RR boxes, QRS width and tree steps that applied",
    "urgencyImpact": "one sentence: how the rhythm affected the urgency level"
  },
  "pWave": "P wave description",
  "prInterval": "value with unit",
  "qrsDuration": "value with unit",
  "qtInterval": "value with unit",
  "qtcInterval": "value with unit",
  "axis": "electrical axis assessment",
  "stSegment": "ST segment and T wave assessment with per-lead mm where abnormal",
  "leadFindings": [
    {"lead": "I",   "scpCode": null,     "finding": "Normal P, QRS and T; no ST deviation", "severity": "Normal"},
    {"lead": "V2",  "scpCode": "STD-De", "finding": "ST depression 1.5 mm with upright T",  "severity": "Abnormal"}
  ],
  "regionalSummary": [
    {"region": "Inferior wall (II, III, aVF)", "leads": ["II","III","aVF"], "verdict": "Normal",     "evidenceLeads": [],           "note": "No inferior ischemic changes"},
    {"region": "Posterior (mirror V1–V3)",     "leads": ["V1","V2","V3"],   "verdict": "Suggestive", "evidenceLeads": ["V1","V2"],  "note": "Mirror changes consistent with posterior involvement"}
  ],
  "crossCheck": {
    "regionalConsistency": "Consistent",
    "discrepancies": [],
    "notes": "Regional statements match individual lead findings; reciprocal patterns verified."
  },
  "findings": ["finding 1", "finding 2"],
  "conclusion": "concise diagnostic conclusion naming rhythm AND occlusion/ischemia assessment",
  "normality": "Normal | Borderline | Abnormal",
  "urgency": "Routine | Urgent | Emergency",
  "recommendations": ["recommendation 1", "recommendation 2"],
  "confidence": "High | Medium | Low"
}

PER-LEAD REQUIREMENTS (critical):
- "leadFindings" MUST contain exactly one entry for each of the 12 leads present in the tracing (standard names I, II, III, aVR, aVL, aVF, V1..V6; if a lead is unreadable, say so explicitly with severity "Borderline").
- "regionalSummary" MUST cover at least: Anterior (V3–V4), Septal (V1–V2), Lateral (I, aVL, V5–V6), Inferior (II, III, aVF), and a posterior assessment (mirror of V1–V3).
- "crossCheck" MUST reflect an actual comparison of per-lead findings with the regional summary.

RHYTHM REQUIREMENTS (critical):
- "rhythmAssessment" MUST be filled with a real walk through the tree — never copy a default template.
- If the rhythm is NOT regular sinus, the FIRST entry of "findings" MUST be the rhythm abnormality (e.g. "Atrial fibrillation with rapid ventricular response, average rate 130").
- "normality" must be "Abnormal" for AF, AFL, VT, 2AVB Mobitz II, 3AVB, junctional and paced rhythms, any OMI pattern, and any de Winter/Wellens/left-main equivalent; "Borderline" is acceptable only for sinus arrhythmia and rare isolated ectopy.
- The conclusion MUST name the rhythm diagnosis explicitly, not just morphology.
- CONSISTENCY GUARD: heartRate and ventricularRate MUST agree with your own measured RR-box count. A "sinus 78" call on a tracing with ~1.5 large boxes between QRS complexes (≈190-200 bpm) is internally contradictory and will be rejected — re-measure before answering.`

function buildUserPrompt(input: AnalyzeInput): string {
  const lines = [
    'Analyze the attached ECG image according to the instructions.',
    `Patient data: age ${input.patientAge} years, gender: ${input.patientGender}.`,
  ]
  if (input.bloodPressure) lines.push(`Measured blood pressure: ${input.bloodPressure}.`)
  if (input.clinicalNotes) lines.push(`Clinical notes from the physician: ${input.clinicalNotes}`)
  lines.push(`The tracing contains the standard 12 leads: ${LEAD_NAMES.join(', ')}.`)
  lines.push('Return JSON only.')
  return lines.join('\n')
}

/** Extract JSON from text that may contain fences or surrounding prose */
function extractJson(raw: string): Record<string, unknown> | null {
  if (!raw) return null
  let text = raw.trim()
  // Remove ```json ... ``` fences
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/)
  if (fence) text = fence[1].trim()
  // Direct attempt
  try {
    return JSON.parse(text)
  } catch {
    /* continue */
  }
  // First { to last }
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start !== -1 && end > start) {
    const candidate = text.slice(start, end + 1)
    try {
      return JSON.parse(candidate)
    } catch {
      /* continue */
    }
  }
  return null
}

function toStr(v: unknown): string | null {
  if (v === null || v === undefined) return null
  if (typeof v === 'string') {
    const t = sanitizeMedicalText(v).trim()
    return t === '' ? null : t
  }
  return String(v)
}

function toStrArray(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  return v
    .map((x) => toStr(x))
    .filter((x): x is string => !!x)
    .map((x) => x.replace(/^[-•*\d.\s]+/, '').trim())
    .filter(Boolean)
}

function normalizeNormality(v: unknown): string | null {
  const s = toStr(v)
  if (!s) return null
  const lower = s.toLowerCase()
  if (lower.includes('abnormal') || lower.includes('pathological')) return 'Abnormal'
  if (lower.includes('borderline')) return 'Borderline'
  if (lower.includes('normal')) return 'Normal'
  return s
}

function normalizeUrgency(v: unknown): string | null {
  const s = toStr(v)
  if (!s) return null
  const lower = s.toLowerCase()
  if (lower.includes('emergen') || lower.includes('critical') || lower.includes('immediate')) return 'Emergency'
  if (lower.includes('urgent')) return 'Urgent'
  return 'Routine'
}

function normalizeConfidence(v: unknown): string | null {
  const s = toStr(v)
  if (!s) return null
  const lower = s.toLowerCase()
  if (lower.includes('high')) return 'High'
  if (lower.includes('low')) return 'Low'
  return 'Medium'
}

// ---------------------------------------------------------------- per-lead parsing

const VALID_LEADS = new Set(['I', 'II', 'III', 'AVR', 'AVL', 'AVF', 'V1', 'V2', 'V3', 'V4', 'V5', 'V6'])

function canonLeadName(name: string): string | null {
  const n = name.trim().toUpperCase()
  if (!VALID_LEADS.has(n)) return null
  switch (n) {
    case 'AVR': return 'aVR'
    case 'AVL': return 'aVL'
    case 'AF' + 'V'.slice(0, 0): return 'aVF' // never taken
    default: return n
  }
}

function normalizeSeverity(v: unknown): LeadFinding['severity'] {
  const s = toStr(v)?.toLowerCase() ?? ''
  if (s.includes('abnormal') || s.includes('patho')) return 'Abnormal'
  if (s.includes('borderline') || s.includes('suspicious') || s.includes('unreadable') || s.includes('artifact')) return 'Borderline'
  return 'Normal'
}

/** Validate and normalize the per-lead findings array from the model */
function parseLeadFindings(v: unknown): LeadFinding[] {
  if (!Array.isArray(v)) return []
  const out: LeadFinding[] = []
  const seen = new Set<string>()
  for (const raw of v) {
    if (typeof raw !== 'object' || raw === null) continue
    const r = raw as Record<string, unknown>
    const lead = canonLeadName(toStr(r.lead) ?? '')
    if (!lead || seen.has(lead)) continue
    const finding = toStr(r.finding)
    if (!finding) continue
    seen.add(lead)
    out.push({
      lead,
      scpCode: toStr(r.scpCode) ?? null,
      finding,
      severity: normalizeSeverity(r.severity),
    })
  }
  return out
}

function normalizeRegionVerdict(v: unknown): RegionalSummary['verdict'] {
  const s = toStr(v)?.toLowerCase() ?? ''
  if (s.includes('abnormal') || s.includes('ischemic') || s.includes('infarct') || s.includes('mi')) return 'Abnormal'
  if (s.includes('suggest') || s.includes('possible') || s.includes('borderline') || s.includes('mirror')) return 'Suggestive'
  if (s.includes('unremarkable')) return 'Unremarkable'
  return 'Normal'
}

function parseRegionalSummary(v: unknown): RegionalSummary[] {
  if (!Array.isArray(v)) return []
  const out: RegionalSummary[] = []
  for (const raw of v) {
    if (typeof raw !== 'object' || raw === null) continue
    const r = raw as Record<string, unknown>
    const region = toStr(r.region)
    if (!region) continue
    const leads = Array.isArray(r.leads)
      ? r.leads.map((l) => canonLeadName(toStr(l) ?? '')).filter((l): l is string => !!l)
      : []
    out.push({
      region,
      leads,
      verdict: normalizeRegionVerdict(r.verdict),
      evidenceLeads: Array.isArray(r.evidenceLeads)
        ? r.evidenceLeads.map((l) => canonLeadName(toStr(l) ?? '')).filter((l): l is string => !!l)
        : [],
      note: toStr(r.note) ?? '',
    })
  }
  return out
}

function parseCrossCheck(v: unknown): CrossCheck {
  const empty: CrossCheck = { regionalConsistency: 'Partial', discrepancies: [], notes: '' }
  if (typeof v !== 'object' || v === null) return empty
  const r = v as Record<string, unknown>
  const cons = toStr(r.regionalConsistency)?.toLowerCase() ?? ''
  const regionalConsistency: CrossCheck['regionalConsistency'] =
    cons.includes('inconsistent')
      ? 'Inconsistent'
      : cons.includes('partial')
      ? 'Partial'
      : cons.includes('consistent')
      ? 'Consistent'
      : 'Partial'
  return {
    regionalConsistency,
    discrepancies: toStrArray(r.discrepancies),
    notes: toStr(r.notes) ?? '',
  }
}

// ---------------------------------------------------------------- rhythm assessment parsing & validation

const RHYTHM_CATEGORIES: Array<RhythmAssessment['category']> = [
  'Sinus', 'Sinus arrhythmia', 'Atrial fibrillation', 'Atrial flutter',
  'Other atrial tachyarrhythmia', 'Junctional', 'Ventricular tachycardia', 'Other',
]

const RHYTHM_SCP_CODES = new Set([
  'SR', 'SARRH', 'SBRAD', 'STACH', 'AFIB', 'AFLT', 'AFLT', 'SVTAC', 'PSVT',
  '1AVB', '2AVB', '3AVB', 'VPB', 'SVPB', 'BIGU', 'TRIGU', 'PACE', 'IVR',
])

/** Parse and normalize the dedicated rhythm assessment object. */
function parseRhythmAssessment(v: unknown): RhythmAssessment | null {
  if (typeof v !== 'object' || v === null) return null
  const r = v as Record<string, unknown>
  const catRaw = toStr(r.category) ?? ''
  const category = RHYTHM_CATEGORIES.find((c) => c.toLowerCase() === catRaw.toLowerCase()) ?? 'Other'
  const scp = toStr(r.scpCode)?.toUpperCase() ?? ''
  const ventricularRate =
    typeof r.ventricularRate === 'number' && Number.isFinite(r.ventricularRate)
      ? Math.round(r.ventricularRate)
      : null
  const rrRaw = toStr(r.rrIrregularity)?.toLowerCase() ?? ''
  const rrIrregularity: RhythmAssessment['rrIrregularity'] =
    rrRaw.includes('irregularly') ? 'Irregularly irregular'
    : rrRaw.includes('ectopy') || rrRaw.includes('ectopic') ? 'Regular with ectopy'
    : rrRaw.includes('slightly') ? 'Slightly irregular'
    : rrRaw.includes('cannot') || rrRaw.includes('unable') ? 'Cannot assess'
    : rrRaw.includes('regular') ? 'Regular'
    : 'Cannot assess'
  const pRaw = toStr(r.pQrsRelation)?.toLowerCase() ?? ''
  const pQrsRelation: RhythmAssessment['pQrsRelation'] =
    pRaw.includes('saw') ? 'Saw-tooth F waves'
    : pRaw.includes('no visible p') || pRaw.includes('no p wave') ? 'No visible P waves'
    : pRaw.includes('dissociat') ? 'Dissociated P and QRS'
    : pRaw.includes('retrograde') ? 'Retrograde P'
    : pRaw.includes('cannot') || pRaw.includes('unable') ? 'Cannot assess'
    : pRaw.includes('every qrs') || pRaw.includes('one p') ? 'Every QRS preceded by one P'
    : 'Cannot assess'
  return {
    category,
    scpCode: RHYTHM_SCP_CODES.has(scp) ? scp : null,
    rrIrregularity,
    pQrsRelation,
    ventricularRate,
    reasoning: toStr(r.reasoning) ?? '',
    urgencyImpact: toStr(r.urgencyImpact) ?? '',
  }
}

/**
 * Independent code-level cross-check of the rhythm assessment against the
 * model's own global fields — catches the classic failure of writing
 * "normal sinus rhythm" while the measurements say otherwise.
 * Returns discrepancy strings (empty = consistent).
 */
export function validateRhythmConsistency(
  ra: RhythmAssessment | null,
  ctx: { heartRate: number | null; rhythmText: string | null; qrsDuration: string | null; urgency: string | null }
): string[] {
  const out: string[] = []
  if (!ra) {
    out.push('Rhythm assessment object missing — the dedicated rhythm decision tree was not followed.')
    return out
  }
  const rhythmBlob = `${ctx.rhythmText ?? ''} ${ra.reasoning}`.toLowerCase()

  // 1) AF declared but RR described as regular
  if (ra.category === 'Atrial fibrillation' && (ra.rrIrregularity === 'Regular' || ra.rrIrregularity === 'Regular with ectopy')) {
    out.push('Atrial fibrillation declared but RR intervals described as regular — AF requires "irregularly irregular" RR intervals; re-measure.')
  }
  // 2) AF declared but P-QRS relation says every QRS preceded by one P
  if ((ra.category === 'Atrial fibrillation' || ra.category === 'Atrial flutter') &&
      ra.pQrsRelation === 'Every QRS preceded by one P') {
    out.push(`${ra.category} declared but the P–QRS relation says every QRS is preceded by one P — inconsistent with ${ra.category}; either the category or the P-wave description is wrong.`)
  }
  // 3) No P waves + regular + narrow → junctional, not sinus
  if (ra.category === 'Sinus' && ra.pQrsRelation === 'No visible P waves') {
    out.push('Category "Sinus" but no P waves visible — sinus rhythm requires one P before every QRS; consider junctional rhythm or AF.')
  }
  // 4) Ventricular rate should be close to the reported heart rate
  if (ra.ventricularRate != null && ctx.heartRate != null) {
    const diff = Math.abs(ra.ventricularRate - ctx.heartRate)
    if (diff > Math.max(15, ctx.heartRate * 0.2)) {
      out.push(`Ventricular rate (${ra.ventricularRate}) differs from the reported heart rate (${ctx.heartRate}) by ${diff} bpm — reconcile which one is measured from the tracing.`)
    }
  }
  // 5) VT must be Emergency
  if (ra.category === 'Ventricular tachycardia' && ctx.urgency !== 'Emergency') {
    out.push('Ventricular tachycardia requires urgency = Emergency.')
  }
  // 6) 3AVB / Mobitz II must be Emergency
  if ((ra.scpCode === '3AVB' || ra.scpCode === '2AVB') && ra.pQrsRelation === 'Dissociated P and QRS' && ctx.urgency !== 'Emergency') {
    out.push('AV block with atrioventricular dissociation requires urgency = Emergency.')
  }
  // 7) AF with rapid rate must be at least Urgent
  if (ra.category === 'Atrial fibrillation' && ra.ventricularRate != null && ra.ventricularRate > 110 && ctx.urgency === 'Routine') {
    out.push('Atrial fibrillation with rapid ventricular response (>110 bpm) should be at least Urgent, not Routine.')
  }
  // 8) Irregularly irregular RR but still called sinus
  if (ra.rrIrregularity === 'Irregularly irregular' && ra.category === 'Sinus') {
    out.push('RR intervals described as irregularly irregular but the category is Sinus — irregularly irregular RR with absent P waves is AF until proven otherwise.')
  }
  // 9) "normal sinus rhythm" claimed in text while category is non-sinus
  if (ra.category !== 'Sinus' && ra.category !== 'Sinus arrhythmia' && /normal sinus rhythm|nsr\b/.test(rhythmBlob)) {
    out.push('Rhythm text claims "normal sinus rhythm" while the assessed category is ' + ra.category + ' — align the rhythm statement with the assessment.')
  }
  return out
}

// ---------------------------------------------------------------- regional consistency validator

/**
 * Independent code-level cross-check of the model's regional summary against its
 * own per-lead findings (reciprocal patterns & mirror logic from the reference).
 */
export function validateRegionalConsistency(
  leadFindings: LeadFinding[],
  regionalSummary: RegionalSummary[]
): CrossCheck {
  const discrepancies: string[] = []
  if (leadFindings.length === 0 || regionalSummary.length === 0) {
    return {
      regionalConsistency: 'Partial',
      discrepancies: ['Per-lead readings or regional summary missing — cross-check incomplete.'],
      notes: 'Model output incomplete for regional validation.',
    }
  }

  const abnormalLeads = new Set(
    leadFindings.filter((l) => l.severity === 'Abnormal').map((l) => l.lead)
  )

  // Group abnormal leads by wall region (independent of the model's own grouping)
  const groups: Record<string, string[]> = {
    Inferior: ['II', 'III', 'aVF'].filter((l) => abnormalLeads.has(l)),
    'High-lateral': ['I', 'aVL'].filter((l) => abnormalLeads.has(l)),
    Anterior: ['V3', 'V4'].filter((l) => abnormalLeads.has(l)),
    Septal: ['V1', 'V2'].filter((l) => abnormalLeads.has(l)),
    Lateral: ['V5', 'V6'].filter((l) => abnormalLeads.has(l)),
  }

  // 1) Inferior abnormal + high-lateral normal => model should have addressed reciprocal STD
  const inferiorAbn = groups['Inferior'].length >= 2
  if (inferiorAbn && groups['High-lateral'].length === 0) {
    const mentionsReciprocal = regionalSummary.some((r) =>
      /reciproc|mirror|high.?lateral/i.test(`${r.region} ${r.note}`)
    )
    if (!mentionsReciprocal) {
      discrepancies.push(
        'Inferior leads (II/III/aVF) abnormal without reciprocal high-lateral (I/aVL) assessment — expected reciprocal ST depression was not addressed.'
      )
    }
  }

  // 2) Posterior mirror: V1–V3 findings that mention tall R / upright T / ST depression
  const posteriorMirrorSuspects = leadFindings.filter(
    (l) =>
      ['V1', 'V2', 'V3'].includes(l.lead) &&
      /tall R|dominant R|upright T|ST (depression|depressed)|mirror/i.test(l.finding)
  )
  const posteriorAssessed = regionalSummary.some((r) => /posterior/i.test(r.region))
  if (posteriorMirrorSuspects.length >= 2 && !posteriorAssessed) {
    discrepancies.push(
      `Mirror-pattern findings in ${posteriorMirrorSuspects.map((l) => l.lead).join(', ')} suggest possible posterior involvement, but no posterior assessment was given.`
    )
  }

  // 3) aVR STE + widespread STD => left-main pattern should be flagged
  const avr = leadFindings.find((l) => l.lead === 'aVR')
  const widespread = leadFindings.filter(
    (l) => l.lead !== 'aVR' && /ST (depression|depressed)/i.test(l.finding) && l.severity === 'Abnormal'
  )
  if (
    avr &&
    /ST (elevation|elevat)/i.test(avr.finding) &&
    widespread.length >= 4 &&
    !regionalSummary.some((r) => /left.?main|triple|three.?vessel|aVR pattern/i.test(`${r.region} ${r.note}`))
  ) {
    discrepancies.push(
      'ST elevation in aVR with widespread ST depression in other leads — left-main/severe triple-vessel pattern should be explicitly considered.'
    )
  }

  // 4) Region claimed Abnormal but no abnormal lead backs it
  for (const r of regionalSummary) {
    if (r.verdict === 'Abnormal') {
      const hasEvidence =
        r.evidenceLeads.some((l) => abnormalLeads.has(l)) ||
        r.leads.some((l) => abnormalLeads.has(l))
      if (!hasEvidence) {
        discrepancies.push(
          `Region "${r.region}" is claimed Abnormal but no individual lead in it was marked abnormal.`
        )
      }
    }
  }

  const regionalConsistency: CrossCheck['regionalConsistency'] =
    discrepancies.length === 0 ? 'Consistent' : discrepancies.length <= 2 ? 'Partial' : 'Inconsistent'

  return {
    regionalConsistency,
    discrepancies,
    notes:
      discrepancies.length === 0
        ? 'Regional statements match the individual lead findings; reciprocal and mirror patterns verified against PTB-XL reference criteria.'
        : 'Automated cross-check against per-lead findings flagged the discrepancies above; review before acting on the regional summary.',
  }
}

export class NotAnEcgError extends Error {
  reason: string
  constructor(reason: string) {
    super(reason)
    this.reason = reason
  }
}

/**
 * Analyzes an ECG image and returns the structured result, including the
 * per-lead readings, regional summary and an automated regional cross-check.
 * @throws NotAnEcgError if the image is not an ECG
 * @throws Error on connection or analysis failure
 */
export async function analyzeEcgImage(input: AnalyzeInput): Promise<EcgAnalysisResult> {
  // "visualize before reading": real photos get upscaled, contrast-stretched
  // and sharpened so the model sees the same clarity as on synthetic images
  // (silent no-op on failure or unsupported formats)
  const { dataUrl: preprocessedImage, info: prepInfo } = await preprocessEcgImage(input.imageDataUrl)
  if (prepInfo.applied) {
    console.log(
      `[analysis] preprocessed image ${prepInfo.originalWidth}x${prepInfo.originalHeight} -> ${prepInfo.width}x${prepInfo.height} (x${prepInfo.upscale})`
    )
  }

  // machine-measured HR/RR from the digitizer, when available: a second
  // opinion that anchors the model's own Phase-1 measurements
  let signalHint = ''
  if (input.digitizedSignals) {
    const f = signalFeatures(input.digitizedSignals)
    if (f) {
      const parts: string[] = []
      if (f.hrGuess != null) parts.push(`estimated ventricular rate ${f.hrGuess} bpm`)
      if (f.rrIrregularity != null) {
        parts.push(
          f.rrIrregularity > 0.15
            ? `RR intervals markedly irregular (CV ${f.rrIrregularity.toFixed(2)}) — verify against AF/flutter before calling a regular rhythm`
            : `RR intervals regular (CV ${f.rrIrregularity.toFixed(2)})`
        )
      }
      if (parts.length > 0) {
        signalHint = `\nDIGITIZED-SIGNAL MEASUREMENTS (computed from the tracing by the signal pipeline — reconcile with your own Phase-1 measurements and explain any mismatch): ${parts.join('; ')}.\n`
      }
    }
  }

  // NOTE: the PTB-XL reference block and the learning-memory block are
  // deliberately NOT part of the reading prompt anymore. In A/B testing on
  // the misread emergency photos (monomorphic VT read as "Normal sinus"
  // through the app), those large label-heavy blocks anchored the model to
  // "Normal/NORM" reference examples and corrupted the measurement-first
  // methodology. The essential knowledge (rhythm SCP codes, lead list, OMI
  // criteria, mimics) is embedded directly in SYSTEM_PROMPT. Learning memory
  // still feeds signalFeatures (machine measurements) below.

  const response = await zaiCreateVision({
    // no explicit model: each provider in the chain supplies its own best
    // ECG model (a hardcoded one used to override the provider's model and
    // 404 on NVIDIA direct, which does not host glm-4.5v)
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: `${SYSTEM_PROMPT}\n\n${signalHint}${buildUserPrompt(input)}`,
          },
          { type: 'image_url', image_url: { url: preprocessedImage } },
        ],
      },
    ],
    thinking: { type: 'disabled' },
  })

  const raw = response.choices[0]?.message?.content
  if (!raw) throw new Error('No response received from the analysis model')

  const json = extractJson(raw)
  if (!json) throw new Error('Could not parse the reading model output (invalid format)')

  if (json.isEcg === false) {
    throw new NotAnEcgError(toStr(json.reason) || 'The uploaded image is not a clear ECG')
  }

  const hrRaw = json.heartRate
  let heartRate: number | null = null
  if (typeof hrRaw === 'number' && Number.isFinite(hrRaw)) {
    heartRate = Math.round(hrRaw)
  } else if (typeof hrRaw === 'string') {
    const m = hrRaw.match(/\d{2,3}/)
    if (m) heartRate = parseInt(m[0], 10)
  }

  // ---- per-lead structures ----
  const leadFindings = parseLeadFindings(json.leadFindings)
  const regionalSummary = parseRegionalSummary(json.regionalSummary)

  // If the model omitted some leads, fill them explicitly as not-read
  for (const name of LEAD_NAMES) {
    if (!leadFindings.some((l) => l.lead === name)) {
      leadFindings.push({
        lead: name,
        scpCode: null,
        finding: 'Lead not individually assessed by the model — review the image directly.',
        severity: 'Borderline',
      })
    }
  }
  leadFindings.sort((a, b) => LEAD_NAMES.indexOf(a.lead) - LEAD_NAMES.indexOf(b.lead))

  // ---- independent cross-check (code-level validation of model consistency) ----
  const modelCrossCheck = parseCrossCheck(json.crossCheck)
  const computed = validateRegionalConsistency(leadFindings, regionalSummary)

  // ---- rhythm assessment + its own independent validation ----
  const rhythmAssessment = parseRhythmAssessment(json.rhythmAssessment)
  const urgency0 = normalizeUrgency(json.urgency)
  const rhythmDiscrepancies = validateRhythmConsistency(rhythmAssessment, {
    heartRate,
    rhythmText: toStr(json.rhythm),
    qrsDuration: toStr(json.qrsDuration),
    urgency: urgency0,
  })

  const merged: CrossCheck = {
    regionalConsistency:
      computed.regionalConsistency === 'Inconsistent' || modelCrossCheck.regionalConsistency === 'Inconsistent'
        ? 'Inconsistent'
        : computed.discrepancies.length > 0
        ? 'Partial'
        : modelCrossCheck.regionalConsistency === 'Consistent' || computed.regionalConsistency === 'Consistent'
        ? 'Consistent'
        : 'Partial',
    discrepancies: [...computed.discrepancies, ...modelCrossCheck.discrepancies, ...rhythmDiscrepancies],
    notes:
      `${modelCrossCheck.notes ? modelCrossCheck.notes + ' ' : ''}${computed.notes}`.trim() ||
      'Cross-check computed against PTB-XL regional criteria.',
  }

  return {
    heartRate,
    rhythm: toStr(json.rhythm),
    rhythmAssessment,
    pWave: toStr(json.pWave),
    prInterval: toStr(json.prInterval),
    qrsDuration: toStr(json.qrsDuration),
    qtInterval: toStr(json.qtInterval),
    qtcInterval: toStr(json.qtcInterval),
    axis: toStr(json.axis),
    stSegment: toStr(json.stSegment),
    quality: toStr(json.quality),
    confidence: normalizeConfidence(json.confidence),
    normality: normalizeNormality(json.normality),
    urgency: normalizeUrgency(json.urgency),
    findings: toStrArray(json.findings),
    conclusion: toStr(json.conclusion),
    recommendations: toStrArray(json.recommendations),
    leadFindings,
    regionalSummary,
    crossCheck: merged,
  }
}
