#!/usr/bin/env python3
"""
Direct test of the NEW analysis stack (rewritten SYSTEM_PROMPT + preprocessed
image) against mistral-large, bypassing Bun's 300s idle fetch timeout.
Usage: python3 scripts/test-new-stack.py <image-path> [model]
"""
import base64, json, re, sys, time, urllib.request

img_path = sys.argv[1] if len(sys.argv) > 1 else '/home/z/my-project/upload/images (3).jpeg'
model = sys.argv[2] if len(sys.argv) > 2 else 'mistralai/mistral-large-4-1t-a52b'
KEY = sys.argv[3] if len(sys.argv) > 3 else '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'

IS_BOLT = 'bolt' in model

# --- extract the CURRENT SYSTEM_PROMPT from the edited module ---
src = open('/home/z/my-project/src/lib/ecg-analysis.ts').read()
m = re.search(r"const SYSTEM_PROMPT = `([\s\S]*?)`\n\nfunction buildUserPrompt", src)
assert m, 'SYSTEM_PROMPT not found'
SYSTEM_PROMPT = m.group(1)

user_prompt = (
    'Analyze the attached ECG image according to the instructions.\n'
    'Patient data: age 55 years, gender: Male.\n'
    'The tracing contains the standard 12 leads: I, II, III, aVR, aVL, aVF, V1, V2, V3, V4, V5, V6.\n'
    'Return JSON only.'
)

# --- image: argv[3] = optional preprocessed image path, argv[4] = api key ---
preprocessed = sys.argv[4] if len(sys.argv) > 4 else (sys.argv[3] if len(sys.argv) > 3 and sys.argv[3].startswith('/') else None)
if len(sys.argv) > 3 and not sys.argv[3].startswith('/'):
    KEY = sys.argv[3]
if preprocessed:
    img_b64 = base64.b64encode(open(preprocessed, 'rb').read()).decode()
else:
    img_b64 = base64.b64encode(open(img_path, 'rb').read()).decode()

params = {
    'max_tokens': 8192 if IS_BOLT else 16384,
    'temperature': 0.2,
    'stream': True,
}
if IS_BOLT:
    params['top_p'] = 0.95
else:
    params['reasoning_effort'] = 'low'

body = json.dumps({
    'model': model,
    'messages': [{'role': 'user', 'content': [
        {'type': 'text', 'text': f'{SYSTEM_PROMPT}\n\n{user_prompt}'},
        {'type': 'image_url', 'image_url': {'url': f'data:image/jpeg;base64,{img_b64}'}},
    ]}],
    **params,
}).encode()

req = urllib.request.Request(
    'https://integrate.api.nvidia.com/v1/chat/completions',
    data=body, headers={'Content-Type': 'application/json', 'Authorization': f'Bearer {KEY}', 'Accept': 'text/event-stream'},
)
t0 = time.time()
try:
    resp = urllib.request.urlopen(req, timeout=560)
except urllib.error.HTTPError as e:
    print(f'HTTP {e.code}: {e.read()[:200]}')
    sys.exit(1)

# consume SSE stream, reassembling content deltas
content = ''
tFirst = None
for raw_line in resp:
    line = raw_line.decode('utf-8', 'replace').strip()
    if not line.startswith('data:'):
        continue
    payload = line[5:].strip()
    if payload == '[DONE]':
        break
    try:
        chunk = json.loads(payload)
        piece = (chunk.get('choices') or [{}])[0].get('delta', {}).get('content')
        if piece:
            if tFirst is None:
                tFirst = round(time.time() - t0)
            content += piece
    except Exception:
        pass

elapsed = round(time.time() - t0)
raw = content
s, e_ = raw.find('{'), raw.rfind('}')
try:
    j = json.loads(raw[s:e_+1])
    print(json.dumps({
        'elapsed_s': elapsed,
        'first_token_s': tFirst,
        'hr': j.get('heartRate'),
        'normality': j.get('normality'),
        'urgency': j.get('urgency'),
        'rhythmCategory': j.get('rhythmAssessment', {}).get('category'),
        'scpCode': j.get('rhythmAssessment', {}).get('scpCode'),
        'qrs': j.get('qrsDuration'),
        'conclusion': str(j.get('conclusion', ''))[:220],
    }, ensure_ascii=False, indent=1))
    if not j.get('normality'):
        print('RAW RESPONSE:', raw[:400])
except Exception as ex:
    print(f'parse fail after {elapsed}s: {ex}; raw start: {raw[:400]}')
