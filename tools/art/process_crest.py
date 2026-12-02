#!/usr/bin/env python3
"""raw/crest-<v>.png → docs/crest.png (transparent, trimmed, 512 px) and docs/crest-180.png (icon on ivory)."""
import sys, os
from PIL import Image, ImageFilter
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__)); DOCS = os.path.join(HERE, "..", "..", "docs")
v = sys.argv[1] if len(sys.argv) > 1 else "a"
im = Image.open(os.path.join(HERE, "raw", f"crest-{v}.png")).convert("RGB")
a = np.asarray(im).astype(float)
# background colour = median of the border pixels
border = np.concatenate([a[:8].reshape(-1, 3), a[-8:].reshape(-1, 3), a[:, :8].reshape(-1, 3), a[:, -8:].reshape(-1, 3)])
bg = np.median(border, axis=0)
dist = np.sqrt(((a - bg) ** 2).sum(axis=2))
alpha = np.clip((dist - 14) / 26, 0, 1)
mask = Image.fromarray((alpha * 255).astype("uint8")).filter(ImageFilter.GaussianBlur(.6))
rgba = im.copy(); rgba.putalpha(mask)
box = mask.point(lambda p: 255 if p > 40 else 0).getbbox()
rgba = rgba.crop(box)
w, h = rgba.size; s = 512 / max(w, h)
rgba = rgba.resize((round(w * s), round(h * s)), Image.LANCZOS)
rgba.save(os.path.join(DOCS, "crest.png"), optimize=True)
icon = Image.new("RGBA", (180, 180), (250, 247, 241, 255)); c = rgba.copy(); c.thumbnail((160, 160), Image.LANCZOS)
icon.alpha_composite(c, ((180 - c.width) // 2, (180 - c.height) // 2)); icon.convert("RGB").save(os.path.join(DOCS, "crest-180.png"))
print("crest.png", rgba.size, os.path.getsize(os.path.join(DOCS, "crest.png")) // 1024, "KB; bg", bg.round())
