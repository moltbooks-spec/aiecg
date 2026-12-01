#!/usr/bin/env python3
"""
Generate a synthetic 12-lead ECG image with ANTERIOR STEMI ground truth:
  - sinus rhythm HR 80, normal intervals
  - ST elevation ~3 mm in V1-V4 (septal+anterior), subtle reciprocal
    ST depression ~1 mm in II/III/aVF, hyperacute T in V2-V4
Used for the NVIDIA vs OpenRouter reading-quality benchmark.
"""
import numpy as np
from PIL import Image, ImageDraw, ImageFont

FS = 500
DURATION = 2.5
HR = 80
RR = 60.0 / HR
N = int(FS * DURATION)

t = np.arange(N) / FS
beat_t = (t + 0.2) % RR - 0.2

def gauss(x, mu, sigma): return np.exp(-0.5 * ((x - mu) / sigma) ** 2)

# per-lead amplitudes (mV): (P, Q, R, S, T, ST-segment offset mV)
# V1-V4: ST elevation 3mm=0.3mV (V1 0.25, V2 0.35, V3 0.35, V4 0.30)
# + hyperacute T (tall, wide). II/III/aVF: reciprocal STD -0.10mV.
LEADS = {
    'I':   (0.12, -0.05, 0.7, -0.10, 0.22, 0.00),
    'II':  (0.18, -0.08, 1.1, -0.15, 0.30, -0.10),
    'III': (0.10, -0.06, 0.5, -0.10, 0.18, -0.10),
    'aVR': (-0.14, 0.06, -0.6, 0.10, -0.20, 0.05),
    'aVL': (0.08, -0.03, 0.45, -0.08, 0.15, 0.05),
    'aVF': (0.15, -0.07, 0.85, -0.12, 0.25, -0.10),
    'V1':  (0.05, 0.0,  0.25, -0.40, 0.55, 0.25),
    'V2':  (0.07, 0.0,  0.50, -0.60, 0.90, 0.35),
    'V3':  (0.09, 0.0,  0.75, -0.50, 1.00, 0.35),
    'V4':  (0.11, -0.02, 1.1, -0.35, 0.85, 0.30),
    'V5':  (0.12, -0.04, 1.05, -0.25, 0.45, 0.12),
    'V6':  (0.12, -0.05, 0.85, -0.15, 0.30, 0.05),
}

def lead_signal(p, q, r, s, tw, st):
    base = (
        p * gauss(beat_t, 0.0, 0.045) +
        q * gauss(beat_t, 0.10, 0.008) +
        r * gauss(beat_t, 0.115, 0.010) +
        s * gauss(beat_t, 0.13, 0.009) +
        tw * gauss(beat_t, 0.42, 0.070)
    )
    # ST plateau: flat segment from J point (0.155s) to T onset (0.26s)
    st_shape = np.where((beat_t > 0.155) & (beat_t < 0.26), 1.0, 0.0)
    return base + st * st_shape

MM = 12
ROW_H_MM = 8
PAD_L, PAD_T = 60, 50
W = int(PAD_L + 62.5 * MM + 40)
H = int(PAD_T + 12 * ROW_H_MM * MM + 60)
SCALE_Y = 3.2 * MM

img = Image.new('RGB', (W, H), 'white')
d = ImageDraw.Draw(img)

for x in range(0, W, MM):
    major = (x // MM) % 5 == 0
    d.line([(x, 0), (x, H)], fill=(255, 160, 160) if not major else (255, 120, 120), width=1)
for y in range(0, H, MM):
    major = (y // MM) % 5 == 0
    d.line([(0, y), (W, y)], fill=(255, 160, 160) if not major else (255, 120, 120), width=1)

try:
    font = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', 22)
except Exception:
    font = ImageFont.load_default()

d.text((20, 10), 'Synthetic ECG — Anterior STEMI', fill='black', font=font)

for i, (name, amps) in enumerate(LEADS.items()):
    row_top = PAD_T + i * ROW_H_MM * MM
    base_y = row_top + ROW_H_MM * MM // 2
    d.text((12, base_y - 12), name, fill='black', font=font)
    sig = lead_signal(*amps)
    pts = []
    for k in range(0, N, 5):
        x = PAD_L + int(k / FS * 25 * MM)
        y = base_y - int(sig[k] * SCALE_Y)
        pts.append((x, y))
    d.line(pts, fill='black', width=2)

img.save('/tmp/synth-ecg-anterior-stemi.png')
print('saved /tmp/synth-ecg-anterior-stemi.png', img.size,
      '| ground truth: HR=80 sinus, STE 2.5-3.5mm V1-V4, hyperacute T, reciprocal STD II/III/aVF')

# verify ST offset in V2 between S-offset and T: sample at beat_t=0.19s
v2 = lead_signal(*LEADS['V2'])
idx = np.argmin(np.abs(beat_t - 0.19))
print(f'V2 sample at ST segment: {v2[idx]*10:.1f} mm above baseline (expect ~3)')
