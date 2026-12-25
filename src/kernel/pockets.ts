import type { TopoDS_Shape } from 'replicad-opencascadejs';
import { dot3 } from '../document/looks';
import { hubAt, hubDepth, hubReach, inSlot, outlineAt, shapeOf, spanOf, toOutline } from '../document/pocket';
import type { Feature } from '../document/types';
import { curvesToPath } from '../geometry/curves';
import type { Vec3 } from '../geometry/mat3d';
import type { Mesh } from './cover';
import { materialOf } from './cover';
import type { Holes, Side } from './holes';
import { KernelError } from './protocol';

const cross3 = (a: Vec3, b: Vec3): Vec3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const walk = (p: Vec3, d: Vec3, t: number): Vec3 => ({ x: p.x + d.x * t, y: p.y + d.y * t, z: p.z + d.z * t });

/** Frezowanie i zasypywanie kieszeni. Miejsce, kolejność i numery obsługuje ta sama droga co przy otworach. */
export class Pockets {
  constructor(private readonly h: Holes) {}

  static check(f: Feature): void {
    const { length, r, loops } = f.slot!;
    if (loops) { if (!loops[0] || !(length > 1e-9 && f.d > 1e-9)) throw new KernelError('Obrys kieszeni jest pusty'); return; }
    if (!(length > 1e-9 && f.d > 1e-9)) throw new KernelError('Wymiary muszą być większe od zera');
    if (r > f.d / 2 - 1e-9 && r < f.d / 2 + 1e-9 && length < f.d - 1e-9) throw new KernelError('Rowek musi być dłuższy niż szerszy');
    if (r < 0 || r > Math.min(length, f.d) / 2 + 1e-9) throw new KernelError('Promień naroża nie może być większy niż połowa krótszego boku');
  }

  /** Graniastosłup kieszeni od wysokości up nad wejściem do głębokości end. */
  tool(f: Feature, up: number, end: number): TopoDS_Shape {
    const { k } = this.h;
    const { oc, s } = k;
    const { u } = f.slot!;
    const w = cross3(f.dir, u);
    const [outer, ...holes] = f.slot!.loops ?? [curvesToPath(outlineAt(f, { x: 0, y: 0 }, { x: 1, y: 0 }), true)];
    const face = k.face({ outer: outer!, holes });
    const body = s.use(s.use(new oc.BRepPrimAPI_MakePrism(face, s.use(new oc.gp_Vec(0, 0, up + end)))).Shape());
    if (f.slot!.loops && !k.isValid(body)) throw new KernelError('Z tego obrysu nie da się zrobić kieszeni. Sprawdź, czy linie się nie przecinają');
    const o = walk(f.at, f.dir, -up);
    return k.moved(body, [u.x, u.y, u.z, w.x, w.y, w.z, f.dir.x, f.dir.y, f.dir.z, o.x, o.y, o.z]);
  }

  /** Ściany kieszeni: boki leżą na jej obrysie, a dno na jej głębokości. */
  faces(sides: readonly Side[], f: Feature, tol: number): Side[] {
    const loose = Math.max(tol, f.d * 1e-3);
    return sides.filter((x) => {
      if (!x.edges.length) return false;
      const at = x.edges.flatMap((e) => e.pts.map((p) => inSlot(f, p)));
      if (f.depth !== null && at.some((q) => q.t > f.depth! + loose)) return false;
      // Bok ma wysokość; płaska ściana z krawędziami na samym obrysie to dno albo zwykła ściana bryły.
      const tall = Math.max(...at.map((q) => q.t)) - Math.min(...at.map((q) => q.t)) > loose;
      if (tall && at.every((q) => Math.abs(toOutline(f, q.x, q.y)) < loose)) return true;
      return f.depth !== null && at.every((q) => Math.abs(q.t - f.depth!) < loose && toOutline(f, q.x, q.y) < loose);
    });
  }

  /** Bryła bez kieszeni, której brzegu nie da się po prostu zdjąć: korek ograniczony powierzchniami, przy których kieszeń się kończyła. */
  wedge(body: TopoDS_Shape, sides: readonly Side[], f: Feature, mine: readonly Side[], others: readonly Feature[], foreign: readonly Side[], size: number, tol: number): TopoDS_Shape | null {
    const { h } = this;
    const { k } = h;
    let cells: TopoDS_Shape[] = [this.tool(f, size, f.depth ?? size)];
    const seen = new Set<string>();
    for (const x of sides) {
      if (mine.includes(x) || foreign.includes(x) || !mine.some((y) => h.touching(x, y))) continue;
      const wall = h.beyond(x.face, f, size);
      if (!wall) return null;
      if (seen.has(wall.key)) continue;
      seen.add(wall.key);
      // Materiał jest po wewnętrznej stronie każdej z tych powierzchni.
      cells = cells.flatMap((c) => h.solids(h.cut(c, [wall.body], h.holds(x.face) ? 'BRepAlgoAPI_Common' : 'BRepAlgoAPI_Cut')));
    }
    if (!seen.size || !cells.length) return null;
    const tools = others.map((o) => h.cutter(o, size, o.depth ?? size));
    if (tools.length) cells = cells.flatMap((c) => h.solids(h.cut(c, tools)));
    const added = cells.reduce((sum, c) => sum + k.volume(c), 0);
    const fused = h.cut(body, cells, 'BRepAlgoAPI_Fuse');
    const merged = k.unified(fused);
    const out = k.isValid(merged) ? merged : fused;
    const [v0, v1] = [k.volume(body), k.volume(out)];
    // Ślad po boku kieszeni albo inna objętość znaczy, że korek jej nie wypełnił lub wszedł w bryłę.
    if (!k.isValid(out) || Math.abs(v1 - v0 - added) > Math.max(added * 1e-4, v0 * 1e-6) || h.solids(out).length > h.solids(body).length || this.faces(h.sides(out), f, tol).length) return null;
    return out;
  }

  /** Kieszeń po innej operacji: null, gdy jej już nie ma. Ścięta z góry na płasko jest płytsza. */
  kept(sides: readonly Side[], f: Feature, mesh: Mesh, tol: number): Feature | null {
    const mine = this.faces(sides, f, tol);
    if (!mine.length) return null;
    const { u } = f.slot!;
    const w = cross3(f.dir, u);
    const lines = mine.flatMap((x) => x.edges.map((e) => e.pts.map((p) => inSlot(f, p))));
    const t = lines.flat().map((q) => q.t);
    const [top, low] = [Math.min(...t), Math.max(...t)];
    // Brzeg wejścia: krawędzie w poprzek, poza dnem. Na uskoku leżą na różnych wysokościach i wtedy wejście zostaje tam, gdzie było.
    const under = (l: readonly { t: number }[]) => (f.depth === null ? l.reduce((sum, q) => sum + q.t, 0) / l.length > (top + low) / 2 : l.every((q) => Math.abs(q.t - f.depth!) < Math.max(tol, f.d * 1e-3)));
    const rim = lines.filter((l) => l.some((q) => Math.hypot(q.x - l[0]!.x, q.y - l[0]!.y) > tol * 3) && !under(l)).flat();
    const flat = rim.length > 0 && rim.every((q) => Math.abs(q.t - top) < tol * 3);
    const next: Feature = flat && Math.abs(top) > tol * 3 ? { ...f, at: walk(f.at, f.dir, top), depth: f.depth === null ? null : f.depth - top } : f;
    const deep = next.depth ?? low - (next === f ? 0 : top);
    const slot = this.hub(sides, mine, f, tol);
    if (!(deep > tol)) return null;
    // W środku musi być pusto; kieszeń wypełniona wpustem albo zalana inną bryłą przestaje nią być.
    const full = materialOf(mesh);
    const [x0, x1] = spanOf(f, 1, 0);
    const [y0, y1] = spanOf(f, 0, 1);
    for (const i of [0.2, 0.5, 0.8]) for (const j of [0.2, 0.5, 0.8]) {
      const [x, y] = [x0 + (x1 - x0) * i, y0 + (y1 - y0) * j];
      if (toOutline(f, x, y) < -f.d * 1e-3 && full(walk(walk(walk(next.at, u, x), w, y), f.dir, deep * 0.55))) return null;
    }
    // Kieszeń na wylot pamięta, dokąd sięga, żeby było ją widać z boku.
    const { reach: _, ...rest } = { ...next, ...slot };
    return next.depth === null ? { ...rest, reach: deep } : rest;
  }

  /** Rowek w piaście mierzy się od ściany otworu, więc przy nowej średnicy ma inną głębokość. Bez otworu staje się zwykłym wycięciem. */
  private hub(sides: readonly Side[], mine: readonly Side[], f: Feature, tol: number): Pick<Feature, 'at' | 'slot'> | null {
    const { use, bore, ...plain } = f.slot!;
    if (use !== 'hub' || !bore) return null;
    const axis = walk(f.at, plain.u, -hubReach(f));
    for (const x of sides) {
      if (mine.includes(x) || !mine.some((y) => this.h.touching(x, y))) continue;
      const c = this.h.roundOf(x.face, tol);
      if (!c?.inner || Math.abs(dot3(c.d, f.dir)) < 1 - 1e-9) continue;
      const w = { x: c.o.x - axis.x, y: c.o.y - axis.y, z: c.o.z - axis.z };
      const t = dot3(w, c.d);
      if (Math.hypot(w.x - c.d.x * t, w.y - c.d.y * t, w.z - c.d.z * t) > tol * 3) continue;
      return Math.abs(c.r - bore) <= tol ? { at: f.at, slot: f.slot! } : hubAt(axis, plain.u, c.r, f.d, bore + hubDepth(f) - c.r);
    }
    return { at: f.at, slot: plain };
  }

  /** Czy kieszeń a obejmuje w tym samym miejscu kieszeń b? */
  static covers(a: Feature, b: Feature, tol: number): boolean {
    if (dot3(a.dir, b.dir) < 1 - 1e-9 || Math.abs(inSlot(a, b.at).t) > tol || (a.depth !== null && (b.depth === null || a.depth < b.depth - tol))) return false;
    const { u, loops } = b.slot!;
    const w = cross3(b.dir, u);
    const [x0, x1] = spanOf(b, 1, 0);
    const [y0, y1] = spanOf(b, 0, 1);
    const steps = [0, 0.25, 0.5, 0.75, 1];
    const pts = [...steps.flatMap((i) => steps.map((j) => ({ x: x0 + (x1 - x0) * i, y: y0 + (y1 - y0) * j }))).filter((p) => toOutline(b, p.x, p.y) <= 0), ...(loops ? shapeOf(loops).polys.flat() : [])];
    if (a.slot!.loops && loops && a.slot!.loops.length > loops.length) return false;
    return pts.every((p) => { const q = inSlot(a, walk(walk(b.at, u, p.x), w, p.y)); return toOutline(a, q.x, q.y) < tol; });
  }
}
