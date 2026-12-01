#!/usr/bin/env python3
"""
Inventory all ECG cases in the production DB: export images to /tmp/db-ecgs/,
list their readings (normality/urgency/rhythm/HR), so every case read as
"Normal" can be re-checked independently.
"""
import base64, json, os
import psycopg2

url = [l.split('=', 1)[1].strip() for l in open('/tmp/my-project/.env')
       if l.startswith('DATABASE_URL=postgresql')][0].split('?')[0]
conn = psycopg2.connect(url)
cur = conn.cursor()

cur.execute("""
    SELECT "caseNumber", "patientAge", "patientGender", status, "heartRate",
           rhythm, normality, urgency, confidence, "imageBase64", "imageMimeType",
           left("conclusion", 110) AS conclusion, "createdAt"
    FROM "EcgCase" ORDER BY "createdAt"
""")
rows = cur.fetchall()
os.makedirs('/tmp/db-ecgs', exist_ok=True)

out = []
for r in rows:
    case_no, age, gender, status, hr, rhythm, normality, urgency, conf, img, mime, conclusion, created = r
    ext = 'png' if 'png' in (mime or 'png') else 'jpeg'
    path = f"/tmp/db-ecgs/{case_no}.{ext}"
    try:
        with open(path, 'wb') as f:
            f.write(base64.b64decode(img))
    except Exception as e:
        path = f'ERROR: {e}'
    out.append({
        'case': case_no, 'age': age, 'gender': gender, 'status': status,
        'hr': hr, 'rhythm': str(rhythm)[:80] if rhythm else None,
        'normality': normality, 'urgency': urgency, 'confidence': conf,
        'conclusion': conclusion, 'image': path, 'created': str(created),
    })

json.dump(out, open('/tmp/db-cases-inventory.json', 'w'), indent=1)
print(f"total cases: {len(out)}")
for c in out:
    print(f"{c['case']} [{c['status']:9}] norm={str(c['normality']):9} urg={str(c['urgency']):8} "
          f"HR={str(c['hr']):4} rhythm={c['rhythm']}")
conn.close()
