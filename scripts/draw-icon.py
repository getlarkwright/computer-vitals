#!/usr/bin/env python3
"""Draws assets/icon.png: a laptop showing a pulse line, with the green plus badge shared with
Home Net Doctor. Needs Pillow. Run from the repository root: python3 scripts/draw-icon.py"""
from PIL import Image, ImageDraw

S = 4  # draw four times too big, then shrink, for smooth edges
N = 512 * S
TEAL = (16, 94, 110, 255)
WHITE = (255, 255, 255, 255)
GREEN = (46, 160, 67, 255)


def box(x0, y0, x1, y1):
    return [x0 * S, y0 * S, x1 * S, y1 * S]


im = Image.new("RGBA", (N, N), (0, 0, 0, 0))
d = ImageDraw.Draw(im)
d.rounded_rectangle(box(0, 0, 512, 512), radius=96 * S, fill=TEAL)

# The laptop: a screen with a pulse line across it, and the base underneath.
d.rounded_rectangle(box(100, 112, 380, 300), radius=20 * S, fill=WHITE)
d.rounded_rectangle(box(122, 134, 358, 278), radius=8 * S, fill=TEAL)
pulse = [(134, 214), (192, 214), (212, 170), (238, 252), (262, 190), (278, 214), (346, 214)]
d.line([(x * S, y * S) for x, y in pulse], fill=WHITE, width=13 * S, joint="curve")
for x, y in (pulse[0], pulse[-1]):
    d.ellipse(box(x - 6.5, y - 6.5, x + 6.5, y + 6.5), fill=WHITE)
d.rounded_rectangle(box(64, 316, 416, 350), radius=15 * S, fill=WHITE)

# The badge: a white ring, a green disc, a white plus.
cx, cy = 386, 386
d.ellipse(box(cx - 78, cy - 78, cx + 78, cy + 78), fill=WHITE)
d.ellipse(box(cx - 64, cy - 64, cx + 64, cy + 64), fill=GREEN)
d.rectangle(box(cx - 15, cy - 42, cx + 15, cy + 42), fill=WHITE)
d.rectangle(box(cx - 42, cy - 15, cx + 42, cy + 15), fill=WHITE)

im.resize((512, 512), Image.LANCZOS).save("assets/icon.png", optimize=True)
