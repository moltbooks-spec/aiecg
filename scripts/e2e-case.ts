/**
 * E2E test: register a doctor, create a case with a real image, wait for
 * the analysis, print the final reading. Usage:
 *   bun scripts/e2e-case.ts <image-path> <patient-name>
 */
import { readFileSync } from 'fs'

const imgPath = process.argv[2]
const patientName = process.argv[3] || 'E2E Patient'
const rnd = Math.floor(Math.random() * 1e6)

let r = await fetch('http://localhost:3000/api/auth/register', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    doctorName: `E2E Doctor ${rnd}`,
    hospitalName: 'E2E Hospital',
    specialty: 'Cardiology',
    email: `e2e.${rnd}@aiecg-test.com`,
    password: 'E2ePass123!',
    resetQuestion: 'First pet?',
    resetAnswer: 'rex',
  }),
})
const cookie = r.headers.get('set-cookie')!.split(';')[0]
console.log('register:', r.status)

const img = `data:image/jpeg;base64,${readFileSync(imgPath).toString('base64')}`
const t0 = Date.now()
r = await fetch('http://localhost:3000/api/cases', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Cookie: cookie },
  body: JSON.stringify({
    patientName,
    patientAge: 55,
    patientGender: 'Male',
    imageDataUrl: img,
  }),
})
const created = await r.json()
console.log('create:', r.status, created.case?.caseNumber)
const caseId = created.case?.id

let done: any = null
for (let i = 0; i < 40; i++) {
  await new Promise((res) => setTimeout(res, 10000))
  const c = await fetch('http://localhost:3000/api/cases', { headers: { Cookie: cookie } })
  const j = await c.json()
  const mine = (j.cases || []).find((x: any) => x.id === caseId)
  if (mine && (mine.status === 'completed' || mine.status === 'failed')) {
    done = mine
    break
  }
}
if (!done) {
  console.log('NOT DONE after 400s')
  process.exit(1)
}
console.log('FINAL:', done.status, `(${Math.round((Date.now() - t0) / 1000)}s)`)
console.log('normality:', done.normality, '| urgency:', done.urgency, '| HR:', done.heartRate)
console.log('rhythm:', String(done.rhythm || '').slice(0, 120))
console.log('conclusion:', String(done.conclusion || '').slice(0, 200))
