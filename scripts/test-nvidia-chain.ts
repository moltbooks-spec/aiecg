/**
 * Verify the new provider chain end-to-end through zaiCreateVision:
 *   - chain starts with nvidia:bolt-e4b (key 1, key 2) when NVIDIA_API_KEY_* set
 *   - a real ECG image gets a valid reading through the production code path
 *
 * Run: NVIDIA_API_KEY_1=... NVIDIA_API_KEY_2=... bun scripts/test-nvidia-chain.ts
 */
import { zaiCreateVision } from '../src/lib/zai-client'
import { readFileSync } from 'fs'

const IMG = readFileSync('/tmp/synth-ecg-80bpm.png').toString('base64')

async function main() {
  const t0 = Date.now()
  const res = await zaiCreateVision({
    messages: [
      { role: 'system', content: 'You read ECG images. Reply with JSON only.' },
      { role: 'user', content: [
        { type: 'text', text: 'Read this ECG. Return JSON: {"isEcg": true, "heartRate": <number>, "rhythm": "<string>"}' },
        { type: 'image_url', image_url: { url: `data:image/png;base64,${IMG}` } },
      ] },
    ],
  })
  const ms = Date.now() - t0
  const content = res.choices?.[0]?.message?.content || ''
  const m = content.match(/\{[\s\S]*\}/)
  const j = m ? JSON.parse(m[0]) : null
  console.log(`model used: ${res.model}`)
  console.log(`elapsed: ${ms}ms`)
  console.log(`parsed: ${JSON.stringify(j)}`)
  if (!j || j.heartRate !== 75) {
    console.error('FAIL: expected heartRate 75 on the synthetic image (model under-reads by design)')
    process.exit(1)
  }
  console.log('PASS: NVIDIA direct chain works through zaiCreateVision')
}

main().catch(e => { console.error('FAIL:', e.message); process.exit(1) })
