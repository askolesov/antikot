# /// script
# requires-python = ">=3.11"
# dependencies = ["matplotlib"]
# ///
"""Night chart: loudness of every YAMNet cat hit over time, hisses, and activity per 10 minutes.

Usage: uv run tools/night_report.py [from ISO] [to ISO] [out.png]
       uv run tools/night_report.py 2026-12-21T00:30 2026-12-21T11:00 reports/night_2026-12-21.png
"""
import datetime as dt
import glob
import json
import sys
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.dates as mdates
import matplotlib.pyplot as plt

ROOT = Path(__file__).resolve().parent.parent
t_from = dt.datetime.fromisoformat(sys.argv[1]) if len(sys.argv) > 1 else dt.datetime.min
t_to = dt.datetime.fromisoformat(sys.argv[2]) if len(sys.argv) > 2 else dt.datetime.max
out = sys.argv[3] if len(sys.argv) > 3 else str(ROOT / "reports" / "night.png")

hits, sounds, gate = [], [], -62
for f in glob.glob(str(ROOT / "data" / "clips" / "*.json")):
    m = json.load(open(f))
    if m.get("test") or m["kind"] != "cat":
        continue
    t0 = dt.datetime.fromisoformat(m["startedAt"]) - dt.timedelta(seconds=m["triggerAtSec"])
    gate = m["settings"].get("soundMinDb", gate)
    snd = [s["atSec"] for s in m["sounds"] if s.get("played")]
    for s in snd:
        sounds.append(t0 + dt.timedelta(seconds=s))
    for x in m["frames"]:
        if not x.get("yam"):
            continue
        # skip windows that overlap our own hiss: its loudness is not the cat's
        if any(x["t"] + 0.49 > s and x["t"] - 0.49 < s + 1.5 for s in snd):
            continue
        hits.append((t0 + dt.timedelta(seconds=x["t"]), x["db"], x["cat"]))

hits = [h for h in hits if t_from <= h[0] <= t_to]
sounds = [s for s in sounds if t_from <= s <= t_to]
hits.sort()
loud = [h for h in hits if h[1] >= gate]
quiet = [h for h in hits if h[1] < gate]

RED, GREY, INK = "#e8251a", "#8a939b", "#16191c"
fig, (a1, a2) = plt.subplots(2, 1, figsize=(15, 8.5), sharex=True, gridspec_kw={"height_ratios": [3, 1.2]})
fig.patch.set_facecolor("white")
for t in sounds:
    a1.axvline(t, color=RED, alpha=0.18, lw=1.2)
a1.scatter([h[0] for h in quiet], [h[1] for h in quiet], s=14, color=GREY, alpha=0.7, label=f"meowing below {gate} dB ({len(quiet)})")
a1.scatter([h[0] for h in loud], [h[1] for h in loud], s=26, color=RED, label=f"yowling from {gate} dB ({len(loud)})")
a1.axhline(gate, color=RED, ls="--", lw=1)
a1.text(hits[0][0] if hits else t_from, gate + 0.6, f"hiss threshold {gate} dB", color=RED, fontsize=10)
peaks = []
for h in sorted(hits, key=lambda h: -h[1]):
    if len(peaks) == 4:
        break
    if all(abs((h[0] - p[0]).total_seconds()) > 1800 for p in peaks):
        peaks.append(h)
for h in peaks:
    a1.annotate(f"{h[0]:%H:%M}  {h[1]:.0f} dB", (h[0], h[1]), xytext=(8, 6), textcoords="offset points", fontsize=10, color=INK)
a1.plot([], [], color=RED, alpha=0.4, lw=6, label=f"hiss ({len(sounds)})")
a1.set_ylabel("raw window level, dB")
a1.set_title("The cat overnight: every YAMNet hit (score ≥ 0.6) by level at the iPad microphone", loc="left", fontsize=13)
a1.legend(loc="lower right", frameon=False)
a1.grid(axis="y", alpha=0.25)

# activity per 10 minutes
if hits:
    start = hits[0][0].replace(minute=hits[0][0].minute // 10 * 10, second=0, microsecond=0)
    bins = {}
    for h in hits:
        k = start + dt.timedelta(minutes=((h[0] - start).total_seconds() // 600) * 10)
        q, l = bins.get(k, (0, 0))
        bins[k] = (q + (h[1] < gate), l + (h[1] >= gate))
    ks = sorted(bins)
    w = dt.timedelta(minutes=9)
    a2.bar(ks, [bins[k][0] for k in ks], width=w, align="edge", color=GREY, label="meowing")
    a2.bar(ks, [bins[k][1] for k in ks], width=w, align="edge", bottom=[bins[k][0] for k in ks], color=RED, label="yowling")
a2.set_ylabel("hits\nper 10 min")
a2.legend(loc="upper right", frameon=False)
a2.xaxis.set_major_formatter(mdates.DateFormatter("%H:%M"))
a2.xaxis.set_major_locator(mdates.HourLocator())
for a in (a1, a2):
    for side in ("top", "right"):
        a.spines[side].set_visible(False)
plt.tight_layout()
Path(out).parent.mkdir(exist_ok=True)
plt.savefig(out, dpi=110)
print("saved", out, "hits", len(hits), "loud", len(loud), "sounds", len(sounds))
