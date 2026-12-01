#!/usr/bin/env python3
"""
Compare physician-confirmed reading quality BEFORE vs AFTER the provider
switch, using the production database:
  - Era A (OpenRouter era): cases created before the NVIDIA switch
    (commit 0066d4ee, ~2026-11-28) — provider: openrouter super-vl chain
  - Era B (NVIDIA era): cases after — provider: nvidia bolt-e4b

Metrics per era:
  - cases completed, physician feedback rate
  - physician agreement rate (verdict=agree)
  - normality accuracy when physician gave ground truth
  - urgency accuracy when physician gave ground truth
  - rhythm fields: how often a rhythmAssessment category was filled
    (the 3-layer arrhythmia prompt shipped in d6d0fbf9, era B only)
"""
import os, json, statistics
from datetime import datetime, timezone

import psycopg2

def get_url():
    # prefer the production Supabase URL from /tmp snapshot; .env has a local file DB
    try:
        for line in open('/tmp/my-project/.env'):
            if line.startswith('DATABASE_URL=postgresql'):
                url = line.split('=', 1)[1].strip()
                # drop non-libpq URI params (pgbouncer=true etc.)
                if '?' in url:
                    url = url.split('?')[0]
                return url
    except FileNotFoundError:
        pass
    for line in open('/home/z/my-project/.env'):
        if line.startswith('DATABASE_URL=postgresql'):
            url = line.split('=', 1)[1].strip()
            if '?' in url:
                url = url.split('?')[0]
            return url
    raise SystemExit('no postgres DATABASE_URL found')

conn = psycopg2.connect(get_url())
cur = conn.cursor()

# switch timestamp: commit 0066d4ee date
cur.execute("SELECT max(\"createdAt\") FROM \"EcgCase\" WHERE \"createdAt\" < '2026-11-28 00:00:00+00'")
row = cur.fetchone()

NVIDIA_SWITCH = datetime(2026, 11, 28, tzinfo=timezone.utc)

def era_stats(start, end, label):
    cur.execute("""
        SELECT c.id, c.status, c.normality, c.urgency, c.\"rhythmAssessmentJson\",
               c.\"createdAt\", f.verdict, f.\"correctNormality\", f.\"correctUrgency\"
        FROM \"EcgCase\" c
        LEFT JOIN \"DoctorFeedback\" f ON f.\"caseId\" = c.id
        WHERE c.\"createdAt\" >= %s AND c.\"createdAt\" < %s
    """, (start, end))
    rows = cur.fetchall()
    total = len(rows)
    fb = [r for r in rows if r[6]]
    agree = [r for r in fb if r[6] == 'agree']
    # normality accuracy
    n_ok = n_tot = 0
    u_ok = u_tot = 0
    for r in fb:
        if r[7] and r[2]:
            n_tot += 1
            if r[7] == r[2]: n_ok += 1
        if r[8] and r[3]:
            u_tot += 1
            if r[8] == r[3]: u_ok += 1
    rhythm_filled = sum(1 for r in rows if r[4])
    completed = sum(1 for r in rows if r[1] == 'completed')
    print(f"{label}: cases={total} completed={completed} rhythmAssessmentFilled={rhythm_filled} "
          f"feedbacks={len(fb)} agree={len(agree)} ({100*len(agree)/len(fb):.0f}% of fb)" if fb else
          f"{label}: cases={total} completed={completed} rhythmAssessmentFilled={rhythm_filled} feedbacks=0")
    if n_tot: print(f"   normality accuracy: {n_ok}/{n_tot} = {100*n_ok/n_tot:.0f}%")
    if u_tot: print(f"   urgency accuracy:   {u_ok}/{u_tot} = {100*u_ok/u_tot:.0f}%")
    return rows

print("=== Era A: OpenRouter (super-vl chain) — before 2026-11-28 ===")
eraA = era_stats(datetime(2000,1,1,tzinfo=timezone.utc), NVIDIA_SWITCH, 'A')
print("\n=== Era B: NVIDIA direct (bolt-e4b) — since 2026-11-28 ===")
eraB = era_stats(NVIDIA_SWITCH, datetime(2100,1,1,tzinfo=timezone.utc), 'B')

# sample a few recent conclusions for qualitative check
cur.execute("""
    SELECT \"createdAt\", normality, urgency, rhythm, conclusion
    FROM \"EcgCase\" WHERE status='completed' ORDER BY \"createdAt\" DESC LIMIT 6
""")
print("\n=== latest completed cases (qualitative) ===")
for r in cur.fetchall():
    print(f"[{r[0].date()}] norm={r[1]} urg={r[2]} rhythm={str(r[3])[:60]}")
    print(f"   {str(r[4])[:140]}")

conn.close()
