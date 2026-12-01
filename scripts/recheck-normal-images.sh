#!/bin/bash
# Independent VLM re-check of each unique image that the app read as
# Normal or Borderline. One compact verdict per image.
set -u
declare -A IMGS=(
  [9772585c]="/tmp/db-ecgs/ECG-2026-0002.jpeg"
  [8b6eeed2]="/tmp/db-ecgs/ECG-2026-0006.jpeg"
  [0e51ff83]="/tmp/db-ecgs/ECG-2026-0015.png"
  [f8ea22d8]="/tmp/db-ecgs/ECG-2026-0018.jpeg"
  [fd156dca]="/tmp/db-ecgs/ECG-2026-0019.jpeg"
  [7e7131d8]="/tmp/db-ecgs/ECG-2026-0022.jpeg"
)
PROMPT='You are a cardiac electrophysiologist giving a second opinion. Look at this ECG and answer in max 6 lines: (1) rate and rhythm; (2) any ST elevation/depression, T-wave inversion, pathological Q waves — name the leads; (3) QRS width and any conduction abnormality; (4) FINAL VERDICT line at the end in exactly this format: VERDICT: NORMAL or VERDICT: ABNORMAL (<most likely diagnosis>)'
for key in "${!IMGS[@]}"; do
  img="${IMGS[$key]}"
  echo "=== $key : $img ==="
  z-ai vision -p "$PROMPT" -i "$img" -o "/tmp/vlm-${key}.json" >/dev/null 2>&1
  python3 -c "
import json
try:
    d = json.load(open('/tmp/vlm-${key}.json'))
    c = d['choices'][0]['message']['content']
    # print the last lines containing the verdict + a short excerpt
    lines = [l for l in c.splitlines() if l.strip()]
    verdict = [l for l in lines if 'VERDICT' in l.upper()]
    print('VERDICT LINE:', verdict[0] if verdict else 'NONE')
    print('EXCERPT:', ' '.join(lines[:3])[:220])
except Exception as e:
    print('PARSE FAIL:', e)
"
done
