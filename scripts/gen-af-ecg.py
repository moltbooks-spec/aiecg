"""Generate a synthetic 12-lead ECG image with ATRIAL FIBRILLATION:
irregularly irregular RR intervals, no P waves, fibrillatory baseline,
narrow QRS, ~110 bpm average ventricular rate. Ground truth for the
arrhythmia-detection benchmark."""
import numpy as np
import matplotlib
matplotlib.use('Agg')
import matplotlib.font_manager as fm
fm.fontManager.addfont('/usr/share/fonts/truetype/chinese/NotoSansSC-Regular.ttf')
fm.fontManager.addfont('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf')
import matplotlib.pyplot as plt
plt.rcParams['font.sans-serif'] = ['Noto Sans SC', 'DejaVu Sans']
plt.rcParams['axes.unicode_minus'] = False

rng = np.random.default_rng(42)
FS = 500  # Hz

LEADS = [
    ('I', 0), ('aVR', 1), ('V1', 2), ('V4', 3),
    ('II', 0), ('aVL', 1), ('V2', 2), ('V5', 3),
    ('III', 0), ('aVF', 1), ('V3', 2), ('V6', 3),
]

def beat(t, qrs_center, amp, qrs_w=0.08, tw=0.20):
    """Narrow QRS + T wave, NO P wave (AF)."""
    y = np.zeros_like(t)
    # QRS: sharp down-up-down (qR-s)
    q = -0.12 * amp * np.exp(-((t - (qrs_center - 0.025)) ** 2) / (2 * 0.008 ** 2))
    r = 1.00 * amp * np.exp(-((t - qrs_center) ** 2) / (2 * 0.010 ** 2))
    s = -0.20 * amp * np.exp(-((t - (qrs_center + 0.028)) ** 2) / (2 * 0.009 ** 2))
    # T wave
    tw = 0.22 * amp * np.exp(-((t - (qrs_center + 0.24)) ** 2) / (2 * 0.06 ** 2))
    return q + r + s + tw

def make_af_signal(row, dur_s=10.0):
    """AF: irregularly irregular RR, fibrillatory baseline, no P waves."""
    n = int(dur_s * FS)
    t = np.arange(n) / FS
    y = np.zeros(n)
    # fibrillatory baseline: fast small oscillations
    y += 0.045 * np.sin(2 * np.pi * 7.3 * t + rng.uniform(0, 6.28))
    y += 0.035 * np.sin(2 * np.pi * 9.1 * t + rng.uniform(0, 6.28))
    y += 0.025 * rng.normal(0, 1, n) * 0.4
    # RR intervals: irregularly irregular (AF signature) — mean ~0.55s (109 bpm)
    rrs = []
    total = 0.35
    while total < dur_s - 0.6:
        rr = rng.uniform(0.35, 0.85)  # wildly varying -> irregularly irregular
        rrs.append(rr)
        total += rr
    amp_by_row = {0: 1.0, 1: 0.75, 2: 0.9, 3: 1.0}
    amp = amp_by_row[row] * rng.uniform(0.9, 1.1)
    pos = 0.35
    for rr in rrs:
        y += beat(t, pos, amp)
        pos += rr
    return y, 60 / np.mean(rrs)

fig, axes = plt.subplots(3, 4, figsize=(16, 9), constrained_layout=True)
fig.suptitle('12-Lead ECG — 25 mm/s, 10 mm/mV — Atrial Fibrillation (synthetic test tracing)', fontsize=11)
rates = []
for idx, (name, row) in enumerate(LEADS):
    ax = axes[idx // 4][idx % 4]
    sig, rate = make_af_signal(row)
    rates.append(rate)
    tt = np.arange(len(sig)) / FS
    ax.plot(tt, sig, lw=0.9, color='black')
    ax.set_title(f'{name}', fontsize=10, loc='left', fontweight='bold')
    ax.set_ylim(-1.6, 1.9)
    ax.set_xlim(0, 10)
    # ECG-style grid: small 0.2s/0.5mm, big 0.2s
    for x in np.arange(0, 10, 0.2):
        ax.axvline(x, color='#f0a0a0', lw=0.3, alpha=0.5)
    for yv in np.arange(-1.5, 2.0, 0.5):
        ax.axhline(yv, color='#f0a0a0', lw=0.3, alpha=0.5)
    ax.set_xticks([])
    ax.set_yticks([])
    for s in ax.spines.values():
        s.set_visible(False)

print(f'average ventricular rate: {np.mean(rates):.0f} bpm (ground truth: AF, irregularly irregular, no P waves)')
plt.savefig('/tmp/synth-ecg-af.png', dpi=110)
print('saved /tmp/synth-ecg-af.png')
