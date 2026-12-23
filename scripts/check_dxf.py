"""Sprawdza nasz eksport DXF niezależnym programem (ezdxf): struktura, liczba obiektów, obraz.

Uruchomienie:  python scripts/check_dxf.py plik.dxf [podglad.png] [nazwa arkusza]
"""
import sys
from collections import Counter

import ezdxf
from ezdxf import recover

doc, audit = recover.readfile(sys.argv[1])
strict = ezdxf.readfile(sys.argv[1]).audit()
print("wersja", doc.dxfversion, "| obiekty", dict(Counter(e.dxftype() for e in doc.modelspace())))
for name, a in (("odczyt", audit), ("audyt", strict)):
    print(name, "błędy:", len(a.errors), "poprawki:", len(a.fixes))
    for e in [*a.errors, *a.fixes][:10]:
        print("  ", e.code, e.message)
for lay in doc.layouts:
    if lay.is_modelspace:
        continue
    views = [v for v in lay.query("VIEWPORT") if v.dxf.id != 1]
    scales = [f"1:{v.dxf.view_height / v.dxf.height:g}" for v in views]
    print("arkusz", lay.name, f"{lay.dxf.paper_width:g}x{lay.dxf.paper_height:g}", "rzuty", scales, "ukryte", [v.frozen_layers for v in views])
if len(sys.argv) > 2:
    from ezdxf.addons.drawing import Frontend, RenderContext, layout, pymupdf

    out = pymupdf.PyMuPdfBackend()
    view = doc.layout(sys.argv[3]) if len(sys.argv) > 3 else doc.modelspace()
    Frontend(RenderContext(doc), out).draw_layout(view)
    page = layout.Page(420, 297, layout.Units.mm, margins=layout.Margins.all(5))
    open(sys.argv[2], "wb").write(out.get_pixmap_bytes(page, fmt="png", dpi=90))
sys.exit(1 if audit.errors or strict.errors else 0)
