"""Tworzy pliki DXF niezależnym programem (ezdxf), żeby sprawdzić nasz import.

Uruchomienie:  pip install ezdxf && python scripts/make_fixtures.py
"""
import json
import pathlib

import ezdxf
from ezdxf.enums import TextEntityAlignment

OUT = pathlib.Path(__file__).parent.parent / "tests" / "fixtures"
OUT.mkdir(exist_ok=True)

for version in ("R12", "R2000", "R2010", "R2018"):
    doc = ezdxf.new(version, setup=True)
    doc.units = ezdxf.units.MM
    msp = doc.modelspace()
    doc.layers.add("Ściany", color=1)
    msp.add_line((0, 0), (100, 0), dxfattribs={"layer": "Ściany"})
    msp.add_circle((50, 50), 20)
    msp.add_arc((50, 50), 30, 300, 60)
    # Okrąg z osią Z w dół: w układzie rysunku leży po drugiej stronie osi Y.
    msp.add_circle((-150, 20), 10, dxfattribs={"extrusion": (0, 0, -1)})
    msp.add_polyline2d([(0, 0, 0.5), (40, 0, 0), (40, 40, 0)], format="xyb", close=True)
    msp.add_text("Łazienka ż 5%%d", height=5).set_placement((0, 80), align=TextEntityAlignment.MIDDLE_CENTER)
    block = doc.blocks.new("DRZWI")
    block.add_line((0, 0), (10, 0))
    block.add_arc((0, 0), 10, 0, 90)
    msp.add_blockref("DRZWI", (100, 100), dxfattribs={"rotation": 90, "xscale": 2, "yscale": 2})
    msp.add_linear_dim(base=(0, -15), p1=(0, 0), p2=(100, 0)).render()
    types = {"line": 1, "circle": 2, "arc": 1, "polyline": 1, "text": 1, "insert": 1, "dim": 1}
    text = "Łazienka ż 5°"
    box = [0, -10, 160, 120]
    if version != "R12":
        msp.add_lwpolyline([(120, 0), (150, 0, 0, 0, 1), (150, 30)], format="xyseb")
        msp.add_ellipse((60, -40), (30, 0), 0.5)
        msp.add_spline([(0, -80), (20, -60), (40, -80), (60, -60)])
        msp.add_mtext("Pierwszy\\PDrugi {\\fArial;wiersz}", dxfattribs={"char_height": 4, "insert": (0, 120)})
        h = msp.add_hatch(color=3)
        h.set_pattern_fill("ANSI31", scale=0.5)
        h.paths.add_polyline_path([(0, -120), (50, -120), (50, -100), (0, -100)], is_closed=True)
        h2 = msp.add_hatch()
        edge = h2.paths.add_edge_path()
        edge.add_line((80, -120), (100, -120))
        edge.add_arc((100, -110), 10, -90, 90)
        edge.add_line((100, -100), (80, -100))
        edge.add_line((80, -100), (80, -120))
        types.update(polyline=3, ellipse=1, text=2, hatch=2)
        text += "|Pierwszy\nDrugi wiersz"
        box = [0, -120, 165, 120]
    name = f"ezdxf_{version}"
    doc.saveas(OUT / f"{name}.dxf")
    (OUT / f"{name}.json").write_text(json.dumps({"types": types, "text": text, "box": box}, ensure_ascii=False))
    print(name)

# Arkusze: marginesy wydruku, dwa rzuty w różnych skalach, warstwa zamrożona w rzucie i arkusz w calach.
doc = ezdxf.new("R2010", setup=True)
doc.units = ezdxf.units.MM
doc.layers.add("Meble", color=3)
doc.modelspace().add_line((0, 0), (10000, 5000))
plan = doc.layout("Layout1")
doc.layouts.rename("Layout1", "Plan")
plan.page_setup(size=(420, 297), margins=(7, 7, 7, 15), units="mm")
vp = plan.add_viewport(center=(150, 100), size=(200, 100), view_center_point=(5000, 2500), view_height=5000, status=2)
vp.frozen_layers = ["Meble"]
plan.add_viewport(center=(320, 200), size=(80, 60), view_center_point=(12, 34), view_height=30, status=3)
plan.add_text("Opis na papierze", height=5).set_placement((20, 10))
inch = doc.layouts.new("Cale")
inch.page_setup(size=(11, 8.5), margins=(0, 0, 0, 0), units="inch")
inch.add_viewport(center=(5, 4), size=(4, 2), view_center_point=(0, 0), view_height=2540, status=2)
doc.saveas(OUT / "ezdxf_layouts.dxf")
print("ezdxf_layouts")

# Odnośniki: LEADER z opisem MTEXT, ten sam opis z dwiema strzałkami, wersja krzywoliniowa i MULTILEADER.
doc = ezdxf.new("R2010", setup=True)
doc.units = ezdxf.units.MM
msp = doc.modelspace()
style = doc.dimstyles.duplicate_entry("Standard", "ODN")
style.dxf.dimtxt, style.dxf.dimasz, style.dxf.dimscale = 3.5, 3, 1
doc.header["$DIMTXT"], doc.header["$DIMASZ"], doc.header["$DIMSCALE"] = 3.5, 3, 1
doc.header["$DIMSTYLE"] = "ODN"


def note(text, x, y, point=4):
    return msp.add_mtext(text, dxfattribs={"insert": (x, y), "char_height": 3.5, "attachment_point": point, "layer": "Opis"})


note1 = note("Stal S355", 52, 30)
msp.add_leader([(10, 10), (40, 30), (50, 30)], "ODN", dxfattribs={"annotation_handle": note1.dxf.handle, "annotation_type": 0, "layer": "Opis"})
note2 = note("Otwory\\PM12", 152, 30)
for x in (110, 120):
    msp.add_leader([(x, 10), (140, 30), (150, 30)], "ODN", dxfattribs={"annotation_handle": note2.dxf.handle, "annotation_type": 0})
note3 = note("Krzywy", 252, 30)
msp.add_leader([(210, 10), (225, 25), (240, 30)], "ODN", dxfattribs={"annotation_handle": note3.dxf.handle, "annotation_type": 0, "path_type": 1})
from ezdxf.math import Vec2
from ezdxf.render import mleader

ml = msp.add_multileader_mtext("Standard")
ml.set_content("Beton C25/30", char_height=3.5)
ml.set_arrow_properties(size=3)
ml.add_leader_line(mleader.ConnectionSide.left, [Vec2(310, 10)])
ml.build(insert=Vec2(350, 30))
doc.saveas(OUT / "ezdxf_leaders.dxf")
print("ezdxf_leaders")
