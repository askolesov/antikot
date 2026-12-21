# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy", "soundfile", "matplotlib"]
# ///
"""Loudness + spectrum analysis and a simple rule-based yowl detector.

Usage: uv run tools/analyze.py samples/cat_yowl_16k.wav [out.png]
"""
import sys

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import soundfile as sf

path = sys.argv[1]
out_png = sys.argv[2] if len(sys.argv) > 2 else None
x, sr = sf.read(path, dtype="float32")
if x.ndim > 1:
    x = x.mean(axis=1)

N, HOP = 2048, 512  # same as a browser AnalyserNode with fftSize 2048
win = np.hanning(N)
frames = []
for s in range(0, len(x) - N, HOP):
    frames.append(np.abs(np.fft.rfft(x[s:s + N] * win)))
S = np.array(frames)  # T x F
freqs = np.fft.rfftfreq(N, 1 / sr)
t = np.arange(len(S)) * HOP / sr

rms_db = 20 * np.log10(np.array([np.sqrt(np.mean(x[s:s + N] ** 2)) + 1e-9 for s in range(0, len(x) - N, HOP)]))
band = (freqs >= 400) & (freqs <= 3000)
P = S ** 2 + 1e-12
band_ratio = P[:, band].sum(1) / P.sum(1)
flat = np.exp(np.mean(np.log(P[:, band]), 1)) / np.mean(P[:, band], 1)  # spectral flatness, 0=tonal 1=noise
peak_f = freqs[band][np.argmax(P[:, band], 1)]

noise_floor = np.percentile(rms_db, 10)
print(f"duration {len(x)/sr:.1f}s  sr {sr}  peak {20*np.log10(np.abs(x).max()+1e-9):.1f} dBFS")
print(f"RMS dBFS: p10 {noise_floor:.1f}  p50 {np.percentile(rms_db,50):.1f}  p90 {np.percentile(rms_db,90):.1f}  max {rms_db.max():.1f}")

# rule: loud relative to floor, energy in band, tonal, sustained
LOUD_DB, BAND, FLAT, MIN_S = 8, 0.7, 0.15, 0.25
loud = rms_db > noise_floor + LOUD_DB
hit = loud & (band_ratio > BAND) & (flat < FLAT)
min_frames = int(MIN_S * sr / HOP)
events, start = [], None
for i, h in enumerate(np.append(hit, False)):
    if h and start is None:
        start = i
    elif not h and start is not None:
        if i - start >= min_frames:
            events.append((start, i))
        start = None
print(f"\nrule events (loud>{noise_floor+LOUD_DB:.0f} dBFS, band>{BAND}, flatness<{FLAT}, >={MIN_S}s):")
for a, b in events:
    sl = slice(a, b)
    print(f"  {t[a]:6.2f}-{t[b-1]:6.2f}s  rms max {rms_db[sl].max():5.1f}  band {band_ratio[sl].mean():.2f}"
          f"  flat {flat[sl].mean():.2f}  peak f median {np.median(peak_f[sl]):.0f} Hz")

if out_png:
    fig, ax = plt.subplots(3, 1, figsize=(14, 9), sharex=True)
    ax[0].pcolormesh(t, freqs[freqs < 6000], 10 * np.log10(P[:, freqs < 6000].T), shading="auto", cmap="magma")
    ax[0].set_ylabel("Hz")
    ax[0].set_title("spectrogram")
    ax[1].plot(t, rms_db)
    ax[1].axhline(noise_floor + LOUD_DB, color="r", ls="--")
    ax[1].set_ylabel("RMS dBFS")
    ax[2].plot(t, band_ratio, label="band 400-3000 ratio")
    ax[2].plot(t, flat, label="flatness")
    ax[2].fill_between(t, 0, hit.astype(float), color="g", alpha=0.2, label="rule hit")
    ax[2].legend()
    ax[2].set_xlabel("s")
    plt.tight_layout()
    plt.savefig(out_png, dpi=90)
    print("saved", out_png)
