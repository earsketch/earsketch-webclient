"""Generate the mandelbrot.png and rainbow.png datasets for importImage().

Uses only the Python standard library. Run from anywhere:

    python3 src/datasets/generate_images.py

The PNGs are written next to this script.
"""
import math
import os
import struct
import zlib


def hsv(h, s, v):
    """HSV (each 0-1) to an (r, g, b) tuple of 0-255 values."""
    def f(n):
        k = (n + h * 6) % 6
        return v - v * s * max(0, min(k, 4 - k, 1))
    return tuple(round(f(n) * 255) for n in (5, 3, 1))

def mandelbrot(w, h):
    """The region [-2.2, 0.8] x [-1.25, 1.25]. Points in the set are black; others are colored by escape time."""
    rows = []
    for y in range(h):
        row = []
        for x in range(w):
            cr = -2.2 + 3 * (x + 0.5) / w
            ci = -1.25 + 2.5 * (y + 0.5) / h
            zr = zi = 0.0
            n = 0
            while n < 100 and zr * zr + zi * zi <= 4:
                zr, zi = zr * zr - zi * zi + cr, 2 * zr * zi + ci
                n += 1
            row.append((0, 0, 0) if n == 100 else hsv((0.6 + n / 32) % 1, 0.8, min(1, math.sqrt(n / 24))))
        rows.append(row)
    return rows

def rainbow(w, h):
    """Hue goes around the color wheel from left to right; brightness fades from top to bottom."""
    return [[hsv(x / w, 1, 1 - y / (h - 1)) for x in range(w)] for y in range(h)]

def write_png(path, rows):
    """Write rows of (r, g, b) tuples as an 8-bit RGB PNG."""
    h, w = len(rows), len(rows[0])
    raw = b"".join(b"\x00" + bytes(c for px in row for c in px) for row in rows)
    def chunk(t, d): return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xffffffff)
    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
                + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))

if __name__ == "__main__":
    out = os.path.dirname(os.path.abspath(__file__))
    write_png(os.path.join(out, "mandelbrot.png"), mandelbrot(330, 275))
    write_png(os.path.join(out, "rainbow.png"), rainbow(330, 220))
