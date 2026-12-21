# /// script
# requires-python = ">=3.11,<3.13"
# dependencies = ["tensorflow>=2.16", "tensorflow-hub", "numpy", "soundfile", "setuptools<81"]
# ///
"""Run YAMNet over a 16 kHz mono WAV and print cat-related scores per frame."""
import csv
import io
import sys

import numpy as np
import soundfile as sf
import tensorflow as tf
import tensorflow_hub as hub

wav_path = sys.argv[1]
audio, sr = sf.read(wav_path, dtype="float32")
assert sr == 16000, sr
if audio.ndim > 1:
    audio = audio.mean(axis=1)

model = hub.load("https://tfhub.dev/google/yamnet/1")
class_map = model.class_map_path().numpy().decode()
names = [row["display_name"] for row in csv.DictReader(tf.io.gfile.GFile(class_map))]

scores, _, _ = model(audio)
scores = scores.numpy()  # frames x 521, hop 0.48 s, window 0.96 s

cat_classes = ["Cat", "Meow", "Caterwaul", "Purr", "Hiss", "Domestic animals, pets", "Animal"]
idx = [names.index(c) for c in cat_classes]

print(f"duration {len(audio)/sr:.1f}s, frames {len(scores)}")
print("time  | " + " | ".join(f"{c[:9]:>9}" for c in cat_classes) + " | top-3")
for i, row in enumerate(scores):
    top = np.argsort(row)[::-1][:3]
    tops = ", ".join(f"{names[t]} {row[t]:.2f}" for t in top)
    print(f"{i*0.48:5.2f} | " + " | ".join(f"{row[j]:9.2f}" for j in idx) + f" | {tops}")

mean = scores.mean(axis=0)
print("\nclip-level top-10:")
for t in np.argsort(mean)[::-1][:10]:
    print(f"  {names[t]:30s} {mean[t]:.3f}")
print("\nclip-level max for cat classes:")
for c, j in zip(cat_classes, idx):
    print(f"  {c:25s} max {scores[:, j].max():.3f}  mean {scores[:, j].mean():.3f}")
