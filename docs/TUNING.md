# What we learned while tuning (20–21 December 2026)

A short history of the decisions: why the thresholds are what they are, and what to check next.

## 1. First cat recording (`samples/cat_yowl.m4a`, ~3 min, daytime)

- 6 meows in 36 s, each 0.3–0.8 s, fundamental ~0.7–1.5 kHz, rising pitch, an even ladder of harmonics.
- The spectral rule (400–3000 Hz band > 0.7, flatness < 0.15) found 5 of 6, YAMNet (Python) 6 of 6 (`Cat` up to 0.99,
  background ≤ 0.07). See `reports/cat_yowl_spectrogram.png`, `reports/yamnet_cat_yowl.txt`.
- The browser YAMNet (TF.js, WebGL) gave the same scores, ~34 ms per window on a laptop.

## 2. The iPad hears much quieter

- First test on the iPad: an iPhone played the same recording, and YAMNet gave cat ≈ 0 and "Silence". The model itself
  was fine: the self-test on the reference meow scored 0.988.
- Cause: the iPad microphone (AGC, noise suppression and echo cancellation off) delivers −58…−75 dB, which YAMNet sees
  as silence.
- A Python check on iPad clips: +20 dB → 0.9–1.0 on meows, a human voice stays ≈ 0. Hence **the window copy is boosted
  to −30 dB, by at most +30 dB** (`maxGain`).
- Rechecked on the night of 21.12: a real yowl scores 0.00–0.07 without the gain, 0.94–0.99 with it. Do not turn it off.

## 3. The spectral rule is noisy

- 20 of the first 25 cat clips were recorded by the rule alone: voices, breathing, "Inside, small room". Hence
  `detector = yamnet`; the rule is only written to the JSON.
- "Candidates" (low score or just loud) were nearly all misses, hence `saveCands = no`.
- The cat threshold went up from 0.5 to 0.6.

## 4. Hiss at yowling, not at plaintive meowing

Raw level of windows with the cat (before the gain):

| What | dB |
|---|---|
| loudest yowl (02:40:59) | −46 |
| yowling 01:38–01:53, 07:45 | −52…−55 |
| the yowling that woke us at ~8:00 | −54…−57 |
| quiet plaintive meowing | −68…−80 |
| room background | −76…−84 |

Hence `soundMinDb = −62` and `needHits = 3` within `hitWin = 8` s. Checked on the night's clips: the yowls at 01:02,
01:38:15 and 01:38:28 trigger the sound, while 01:39:33, 01:40:44 and 01:41:08 (quiet) do not. 01:38:41 is borderline:
only one window louder than −62 dB.

## 5. The night of 21.12 (`reports/night_2026-12-21.png`)

- 70 clips from 02:03 to 10:17, 360 YAMNet hits (excluding windows with our own hiss), 54 of them louder than −62 dB.
- 25 episodes with a hiss: the cat "stopped" 14 times (no more hits in that episode) and "continued" 11 times.
  "Stopped" only counts to the end of the clip, so it means seconds, not the rest of the night.
- Waves of activity: 01:30–02:00, 02:30–02:50, ~05:00, ~07:00, 07:45–08:15, ~09:30. Quiet between 05:30 and 07:00.

## Next

- Label the clips in the journal (none labelled yet) and measure precision on Yowl / Meow / Not a cat.
- The level threshold depends on where the iPad lies: after moving it, watch "YOWL / meow −NN dB" on screen and adjust
  `soundMinDb`.
- Measure the level by the peak sub-window, not the mean over 0.975 s: a short loud meow is now averaged with the
  silence around it.
- Check whether the hiss really helps: compare episode length with and without it (`observe` mode for one night).
- A dedicated device instead of the iPad: Raspberry Pi + USB microphone + speaker, the same logic in Python
  (`tools/yamnet_check.py` already runs YAMNet).
- Maybe a small own "yowl / meow / not a cat" model on YAMNet embeddings, trained on the labelled clips.
