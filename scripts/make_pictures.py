"""Małe obrazy do testów razem z pikselami odczytanymi przez Pillow, czyli niezależnie od programu.

Uruchomienie:  pip install pillow && python scripts/make_pictures.py
"""
import base64
import io
import json
import pathlib
import random
import struct
import zlib

from PIL import Image

OUT = pathlib.Path(__file__).parent.parent / "tests" / "fixtures" / "pictures.json"
random.seed(4)


def chunk(name, data):
    return struct.pack(">I", len(data)) + name + data + struct.pack(">I", zlib.crc32(name + data))


def png(w, h, depth, color, extra=b"", interlace=0):
    """PNG, w którym kolejne wiersze używają kolejnych filtrów, więc test przechodzi przez wszystkie pięć."""
    channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[color]
    row = (w * channels * depth + 7) // 8
    step = max(1, channels * depth // 8)
    raw, prev = b"", bytes(row)
    for y in range(h):
        # Małe różnice w dalszych wierszach dają remisy w filtrze Paetha.
        line = bytes(random.randrange(9 if y > 4 else 256) for _ in range(row))
        out = bytearray()
        for x in range(row):
            a = line[x - step] if x >= step else 0
            b = prev[x]
            c = prev[x - step] if x >= step else 0
            p = a + b - c
            near = min((abs(p - a), 0, a), (abs(p - b), 1, b), (abs(p - c), 2, c))[2]
            out.append((line[x] - [0, a, b, (a + b) // 2, near][y % 5]) & 255)
        raw += bytes([y % 5]) + bytes(out)
        prev = line
    head = struct.pack(">IIBBBBB", w, h, depth, color, 0, 0, interlace)
    note = chunk(b"tEXt", b"Comment\0prywatna notatka")
    body = zlib.compress(raw)
    # Dane podzielone na dwa kawałki, jak w dużych plikach.
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", head) + note + extra + chunk(b"IDAT", body[:20]) + chunk(b"IDAT", body[20:]) + chunk(b"IEND", b"")


def jpeg(im, **more):
    b = io.BytesIO()
    im.save(b, "JPEG", quality=60, **more)
    return b.getvalue()


palette = chunk(b"PLTE", bytes(random.randrange(256) for _ in range(48)))
seen = chunk(b"tRNS", bytes([0, 128, 255, 40]))
pngs = {
    "kolor": png(7, 11, 8, 2),
    "kolor z przezroczystością": png(7, 11, 8, 6),
    "szary": png(7, 11, 8, 0),
    "szary z przezroczystością": png(7, 11, 8, 4),
    "szary 1 bit": png(13, 6, 1, 0),
    "szary 4 bity": png(5, 6, 4, 0),
    "paleta 4 bity": png(7, 6, 4, 3, palette + seen),
}
cases = []
for name, data in pngs.items():
    im = Image.open(io.BytesIO(data)).convert("RGBA")
    px = im.tobytes()
    cases.append({
        "name": name, "file": base64.b64encode(data).decode(), "w": im.width, "h": im.height,
        "rgb": bytes(v for i, v in enumerate(px) if i % 4 != 3).hex(), "alpha": px[3::4].hex(),
    })

exif = Image.Exif()
exif[0x0112] = 6
exif[0x010F] = "TajnyAparat"
gps = exif.get_ifd(0x8825)
gps[1], gps[2], gps[3], gps[4] = "N", (52.0, 13.0, 47.0), "E", (21.0, 0.0, 42.0)
red = Image.new("RGB", (16, 8), (200, 30, 30))
photos = {
    "zwykły": jpeg(red),
    "szary": jpeg(Image.new("L", (8, 8), 120)),
    "cmyk": jpeg(Image.new("CMYK", (8, 8), (0, 200, 200, 0))),
    "z telefonu": jpeg(red, exif=exif.tobytes(), comment=b"prywatna notatka"),
}
OUT.write_text(json.dumps({
    "png": cases,
    "przeplot": base64.b64encode(png(8, 8, 8, 2, interlace=1)).decode(),
    "png16": base64.b64encode(png(4, 4, 16, 2)).decode(),
    "jpeg": {k: base64.b64encode(v).decode() for k, v in photos.items()},
}, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
print(OUT.stat().st_size, "bajtów")
