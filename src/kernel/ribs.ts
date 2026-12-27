import type { TopoDS_Shape } from 'replicad-opencascadejs';
import { cross3, dot3 } from '../document/looks';
import { acrossOf, girth, inSlot, insetAt, ribHeight, ribLoop, toOutline } from '../document/pocket';
import type { Feature, Rib } from '../document/types';
import type { Vec3 } from '../geometry/mat3d';
import { type Vec, v } from '../geometry/vec';
import { type Mesh, materialOf } from './cover';
import type { Holes, Side } from './holes';
import { KernelError } from './protocol';

const walk = (p: Vec3, d: Vec3, t: number): Vec3 => ({ x: p.x + d.x * t, y: p.y + d.y * t, z: p.z + d.z * t });
type RibFeature = Feature & { slot: NonNullable<Feature['slot']> & { rib: Rib } };
export const isRib = (f: Feature): f is RibFeature => !!f.slot?.rib;

/**
 * Żebra: cienkie ściany o prostym albo ukośnym grzbiecie. To odmiana nadlewu: at leży w środku długości na podstawie, u biegnie wzdłuż
 * żebra, a dir w górę. Koniec, który dochodzi do ściany albo innego nadlewu, sięga w głąb o lap, żeby przylegał też do okrągłej powierzchni.
 */
export class Ribs {
  constructor(private readonly h: Holes) {}

  static check(f: Feature): void {
    const { rib, length } = f.slot!;
    if (!rib) return;
    if (!(f.d > 1e-9)) throw new KernelError('Grubość żebra musi być większa od zera');
    if (!(length > 1e-9)) throw new KernelError('Żebro musi mieć długość większą od zera');
    if (rib.h.some((x) => !(x >= 0)) || !(Math.max(...rib.h) > 1e-9)) throw new KernelError('Podaj wysokość żebra większą od zera chociaż na jednym końcu');
  }

  /** Bryła żebra od poziomu -deep pod podstawą aż po grzbiet. */
  tool(f: RibFeature, deep: number): TopoDS_Shape {
    const { k } = this.h;
    const { oc, s } = k;
    const { u, length: l, rib: { h, lap = [0, 0] }, draft } = f.slot;
    const [x0, x1] = [-l / 2 - lap[0], l / 2 + lap[1]];
    const top = (x: number) => ribHeight(f, x);
    // Grzbiet może zejść do podstawy przed końcem; dalej żebra już nie ma.
    const zero = h[0] === h[1] ? null : -l / 2 + (l * (h[0] + deep)) / (h[0] - h[1]);
    const [a, b] = [Math.max(x0, zero !== null && h[0] < h[1] ? zero : x0), Math.min(x1, zero !== null && h[0] > h[1] ? zero : x1)];
    const near = f.d * 1e-6;
    const outline: Vec[] = [v(a, -deep), v(b, -deep), ...(top(b) + deep > near ? [v(b, top(b))] : []), ...(top(a) + deep > near ? [v(a, top(a))] : [])];
    const face = k.face({ outer: { closed: true, pts: outline }, holes: [] });
    const body = s.use(s.use(new oc.BRepPrimAPI_MakePrism(face, s.use(new oc.gp_Vec(0, 0, f.d)))).Shape());
    const w = acrossOf(f);
    // Grubość rośnie w stronę u × dir, czyli przeciwnie do kierunku w poprzek.
    const o = walk(f.at, w, f.d / 2);
    const placed = k.moved(body, [u.x, u.y, u.z, f.dir.x, f.dir.y, f.dir.z, -w.x, -w.y, -w.z, o.x, o.y, o.z]);
    if (!draft) return placed;
    const steep = new KernelError('Pochylenie jest za duże na taką wysokość żebra, bo ściany się schodzą. Zmniejsz kąt albo wysokość');
    if (insetAt(f, f.depth!) >= f.d / 2 - f.d * 1e-3) throw steep;
    const dir = s.use(new oc.gp_Dir(f.dir.x, f.dir.y, f.dir.z));
    const base = s.use(new oc.gp_Pln(k.point(f.at.x, f.at.y, f.at.z), dir));
    try {
      const make = s.use(new oc.BRepOffsetAPI_DraftAngle(placed));
      for (const x of this.h.sides(placed)) {
        const at = x.edges.flatMap((e) => e.pts.map((p) => inSlot(f, p)));
        const flank = [1, -1].some((n) => at.every((q) => Math.abs(q.y * n - f.d / 2) < near));
        const free = ([[a, lap[0]], [b, lap[1]]] as const).some(([x2, deepIn]) => !deepIn && !f.slot.rib.joined?.[x2 === a ? 0 : 1] && at.every((q) => Math.abs(q.x - x2) < near));
        if (flank || free) make.Add(s.use(oc.TopoDS.Face(x.face)), dir, draft, base, true);
      }
      make.Build(k.progress());
      const out = make.IsDone() ? s.use(make.Shape()) : null;
      if (out && k.isValid(out)) return out;
    } catch { /* silnik zgłasza zbyt duży kąt wyjątkiem */ }
    throw steep;
  }

  /** Bryła żebra bez otworów, które przez nią przechodzą: otwór w nadlewie, do którego dochodzi żebro, zostaje pusty. */
  carved(f: RibFeature, deep: number, known: readonly Feature[]): TopoDS_Shape[] {
    const { h } = this;
    const solid = this.tool(f, deep);
    const voids = known.filter((g) => (g.kind === 'hole' || g.kind === 'pocket') && this.crosses(f, g));
    if (!voids.length) return [solid];
    const [, far] = h.middle(solid);
    return h.solids(h.cut(solid, voids.map((g) => h.cutter(g, 0, g.depth ?? (g.reach ?? 0) + far * 4))));
  }
  /** Czy oś otworu przechodzi w pobliżu żebra? */
  private crosses(f: RibFeature, g: Feature): boolean {
    const long = g.depth ?? g.reach ?? 0;
    const r = girth(g) / 2;
    return Array.from({ length: 25 }, (_, i) => inSlot(f, walk(g.at, g.dir, (long * i) / 24))).some((q) => q.t > -r - long / 24 && q.t < f.depth! + r + long / 24 && toOutline(f, q.x, q.y) < r + f.d);
  }

  /** Ściany żebra: dwa boki, grzbiet i wolne końce. */
  faces(sides: readonly Side[], f: RibFeature, tol: number): Side[] {
    const loose = Math.max(tol, f.d * 1e-3);
    const { length: l, rib: { lap = [0, 0] } } = f.slot;
    return sides.filter((x) => {
      const at = x.edges.flatMap((e) => e.pts.map((p) => inSlot(f, p)));
      // Poniżej podstawy pochylone żebro jest trochę szersze i dłuższe.
      const out = (q: { x: number; y: number; t: number }) => { const by = loose - Math.min(0, insetAt(f, q.t)); return q.x < -l / 2 - lap[0] - by || q.x > l / 2 + lap[1] + by || Math.abs(q.y) > f.d / 2 + by || q.t > ribHeight(f, q.x) + loose; };
      if (!at.length || at.some(out)) return false;
      const flank = [1, -1].some((n) => at.every((q) => Math.abs(q.y * n - f.d / 2 + insetAt(f, q.t)) < loose));
      const ridge = at.every((q) => Math.abs(q.t - ribHeight(f, q.x)) < loose);
      const end = [1, -1].some((n) => at.every((q) => Math.abs(q.x * n - l / 2 + insetAt(f, q.t)) < loose));
      return flank || ridge || end;
    });
  }

  /** Miejsce żebra: poziom podstawy, końce doprowadzone do sąsiednich ścian i zejście do krzywej powierzchni. */
  seat(body: TopoDS_Shape, f: RibFeature, was: Feature | null, tol: number, known: readonly Feature[]): { f: Feature; deep: number } {
    const { h } = this;
    const [mid, far] = h.middle(body);
    const { u, length: l } = f.slot;
    const w = acrossOf(f);
    const up = dot3({ x: mid.x - f.at.x, y: mid.y - f.at.y, z: mid.z - f.at.z }, f.dir) + far + f.depth!;
    const spot = (x: number, y: number, t: number) => walk(walk(walk(f.at, u, x), w, y), f.dir, t);
    const down = (x: number, y: number) => ({ p: spot(x, y, up), q: spot(x, y, up - far * 3 - f.depth!) });
    // Podstawa to poziom, który powtarza się wzdłuż żebra najczęściej: po drodze może stać nadlew albo być dziura.
    const N = 15;
    const hits = h.inside(body, Array.from({ length: N }, (_, i) => down(-l / 2 + (l * (i + 0.5)) / N, 0))).map((list) => list.map((m) => up - m[0]));
    const tops = hits.flatMap((list) => (!list.length ? [] : was ? [list.reduce((best, t) => (Math.abs(t) < Math.abs(best) - tol ? t : best))] : [list[0]!]));
    if (!tops.length) throw new KernelError('W tym miejscu nie ma ściany, na której żebro mogłoby stanąć');
    const close = tol * 10 + f.d * 1e-3;
    const count = (t: number) => tops.filter((o) => Math.abs(o - t) < close).length;
    const level = tops.reduce((best, t) => (count(t) > count(best) || (count(t) === count(best) && t < best) ? t : best));

    // Końce tuż nad podstawą: wychodzą z materiału, w którym zaczęła się linia, i dochodzą do ściany odległej najwyżej o grubość.
    const low = level + Math.max(f.depth! * 0.02, close * 2);
    const reach = l / 2 + Math.max(f.d * 2, l);
    // Inne żebro na drodze to nie ściana: każde dochodzi do ściany samo, więc można je potem zdejmować w dowolnej kolejności.
    const across = known.filter(isRib).reduce((list, g) => {
      const [a, b] = this.through(g, spot(0, 0, low), u, tol);
      return a < b ? list.flatMap(([p, q]) => [[p, Math.min(q, a)], [Math.max(p, b), q]] as [number, number][]).filter(([p, q]) => q - p > close) : list;
    }, h.inside(body, [{ p: spot(-reach, 0, low), q: spot(reach, 0, low) }])[0]!.map(([a, b]): [number, number] => [a - reach, b - reach]));
    // Linię wygodnie prowadzi się od środka nadlewu, a tam bywa otwór: wtedy koniec liczy się od jego brzegu.
    const edge = (x: number, way: 1 | -1) => known.filter((g) => g.kind !== 'boss').reduce((best, g) => {
      const q = inSlot(f, g.at);
      if (Math.abs(dot3(g.dir, f.dir)) < 1 - 1e-6 || Math.hypot(q.x - x, q.y) > girth(g) / 2) return best;
      const exit = q.x + way * Math.sqrt(Math.max(0, (girth(g) / 2) ** 2 - q.y ** 2));
      return way > 0 ? Math.max(best, exit) : Math.min(best, exit);
    }, x);
    const [xa, xb] = [edge(-l / 2, 1), edge(l / 2, -1)];
    const from = across.filter(([a, b]) => a < xa + close && b > xa - f.d).at(-1);
    const to = across.find(([a, b]) => a < xb + f.d && b > xb - close);
    // Pochylona ściana jest tuż nad podstawą trochę dalej niż na niej, więc z dwóch wysokości wylicza się miejsce na samej podstawie.
    const above = h.inside(body, [{ p: spot(-reach, 0, low * 2 - level), q: spot(reach, 0, low * 2 - level) }])[0]!.map(([a, b]): [number, number] => [a - reach, b - reach]);
    const slip = (x: number, i: 0 | 1) => { const next = above.map((m) => m[i]).reduce((best, y) => (Math.abs(y - x) < Math.abs(best - x) ? y : best), Infinity); return Math.abs(next - x) < (low - level) * 2 ? 2 * x - next : x; };
    const [x0, x1] = [from ? slip(from[1], 1) : -l / 2, to ? slip(to[0], 0) : l / 2];
    if (!(x1 - x0 > close)) throw new KernelError('Na całej długości żebra jest już materiał. Przesuń linię albo ją wydłuż');
    const long = x1 - x0;
    const next = { ...f, at: spot((x0 + x1) / 2, 0, level), slot: { ...f.slot, length: long, loops: ribLoop(long, f.d), rib: { h: f.slot.rib.h, ...((from || to) && { joined: [!!from, !!to] as const }) } } } satisfies Feature;

    // Do okrągłej ściany boki żebra mają dalej niż jego środek, a do pochylonej grzbiet dalej niż dół.
    const place = (x: number, y: number, t: number) => walk(walk(walk(next.at, u, x), w, y), f.dir, t);
    const lap = ([from, to] as const).map((joined, i) => {
      if (!joined) return 0;
      const s = i ? 1 : -1;
      const tall = next.slot.rib.h[i]!;
      const rows = [0.03, 0.3, 0.6, 0.95].map((k) => k * tall).filter((t) => t > close).concat(close * 2);
      const lines = rows.flatMap((t) => [-0.499, -0.25, 0, 0.25, 0.499].map((k) => ({ p: place((s * long) / 2 - s * Math.min(long * 0.25, f.d), k * f.d, t), q: place((s * long) / 2 + s * f.d * 3, k * f.d, t) })));
      const start = Math.min(long * 0.25, f.d);
      const gaps = h.inside(body, lines).flatMap((list) => { const m = list.find((o) => o[1] > start + close); return m ? [{ gap: Math.max(0, m[0] - start), thick: m[1] - Math.max(m[0], start) }] : []; });
      const most = Math.max(0, ...gaps.map((g) => g.gap));
      if (most <= close) return 0;
      return most + Math.min(f.d * 0.05, Math.min(...gaps.map((g) => g.thick)) / 2);
    });
    const [e0, e1] = [lap[0]!, lap[1]!];
    const f1: RibFeature = { ...next, slot: { ...next.slot, rib: { ...next.slot.rib, ...((e0 || e1) && { lap: [e0, e1] as const }) } } };

    // Na krzywej podstawie boki schodzą niżej niż środek.
    const rim = Array.from({ length: 9 }, (_, i) => i / 8).flatMap((k) => [-0.499, 0.499].map((y) => ({ p: place(-long / 2 + long * (0.02 + 0.96 * k), y * f.d, f.depth! * 0.01 + close), q: place(-long / 2 + long * (0.02 + 0.96 * k), y * f.d, -far * 2) })));
    const drops = h.inside(body, rim).map((list) => (list[0] ? list[0][0] - f.depth! * 0.01 - close : Infinity));
    const near = drops.filter((x) => x < f.d);
    const deepest = Math.max(0, ...near);
    return { f: f1, deep: deepest <= close ? 0 : deepest + f.d * 0.05 };
  }

  /** Odcinek prostej przez p w kierunku u, który leży w żebrze; pusty, gdy prosta je omija. */
  private through(f: RibFeature, p: Vec3, u: Vec3, tol: number): [number, number] {
    const o = inSlot(f, p);
    const [x, y, t] = [dot3(u, f.slot.u), dot3(u, acrossOf(f)), dot3(u, f.dir)];
    if (Math.abs(t) > 1e-6 || o.t < -tol) return [0, 0];
    let [a, b] = [-Infinity, Infinity];
    const slab = (at: number, way: number, lo: number, hi: number) => {
      if (Math.abs(way) < 1e-9) { if (at < lo || at > hi) b = -Infinity; return; }
      const [m, n] = [(lo - at) / way, (hi - at) / way];
      [a, b] = [Math.max(a, Math.min(m, n)), Math.min(b, Math.max(m, n))];
    };
    const [half, long] = [f.d / 2 - insetAt(f, o.t), f.slot.length / 2];
    slab(o.y, y, -half, half);
    slab(o.x, x, -long, long);
    // Pod ukośnym grzbietem liczy się tylko część, która sięga tej wysokości.
    const { h } = f.slot.rib;
    if (h[0] === h[1]) return o.t < h[0] ? [a, b] : [0, 0];
    const end = -long + (2 * long * (o.t - h[0])) / (h[1] - h[0]);
    slab(o.x, x, h[1] > h[0] ? end : -long, h[1] > h[0] ? long : end);
    return [a, b];
  }

  /** Otwór, którego wejście żebro by zasłoniło. */
  blocks(f: Feature, g: Feature, tol: number): boolean {
    const q = inSlot(f, g.at);
    const end = g.depth === null ? walk(g.at, g.dir, g.reach ?? 0) : null;
    const at = [q, ...(end ? [inSlot(f, end)] : [])];
    return Math.abs(dot3(g.dir, f.dir)) > 0.1 && at.some((p) => p.t > -tol * 10 && p.t < ribHeight(f, p.x) - tol && toOutline(f, p.x, p.y) < girth(g) / 2 - tol);
  }

  /** Bryła bez żebra. Wycina się tylko to, co należy do niego: kawałki, których boki widać z zewnątrz. */
  strip(body: TopoDS_Shape, f: RibFeature, others: readonly Feature[], voids: readonly Feature[]): TopoDS_Shape | null {
    const { h } = this;
    const { k } = h;
    const tol = Math.max(k.detail(body).size * 1e-6, 1e-7) * 10;
    const sides = h.sides(body);
    const mine = this.faces(sides, f, tol);
    if (!mine.length) return null;
    const [, far] = h.middle(body);
    /** Jak nisko pod podstawę schodzą ściany na krzywej powierzchni. */
    const under = (g: Feature, faces: readonly Side[]) => { const low = Math.min(0, ...faces.flatMap((x) => x.edges.flatMap((e) => e.pts.map((p) => inSlot(g, p).t)))); return low < -tol * 10 ? -low + tol * 10 : 0; };
    // Pozostałe żebra i nadlewy są znane co do kształtu, więc zostają w całości, także tam, gdzie ich ścian nie widać.
    const near = others.filter((g) => Math.hypot(g.at.x - f.at.x, g.at.y - f.at.y, g.at.z - f.at.z) < girth(f) + girth(g) + f.depth! + g.depth!);
    const kept = near.map((g) => ({ g, faces: isRib(g) ? this.faces(sides, g, tol) : h.pocketFaces(sides, g, tol) }));
    const solid = this.carved(f, under(f, mine), voids);
    let cells = solid.flatMap((x) => (kept.length ? h.solids(h.cut(x, kept.map(({ g, faces }) => (isRib(g) ? this.tool(g, under(g, faces)) : h.pocketTool(g, under(g, faces), g.depth!))))) : [x]));
    const known = kept.flatMap((x) => x.faces);
    const seen = new Set<string>();
    for (const x of sides) {
      if (mine.includes(x) || known.includes(x) || !mine.some((y) => h.touching(x, y))) continue;
      const wall = h.beyond(x.face, f, far, true);
      if (!wall) return null;
      if (seen.has(wall.key)) continue;
      seen.add(wall.key);
      cells = cells.flatMap((c) => [...h.solids(h.cut(c, [wall.body])), ...h.solids(h.cut(c, [wall.body], 'BRepAlgoAPI_Common'))]);
    }
    const own = cells.filter((c) => this.bare(body, c, f, tol));
    if (!own.length) return null;
    const size = own.reduce((sum, c) => sum + k.volume(c), 0);
    const loose = Math.max(size * 1e-4, k.volume(body) * 1e-7);
    // Ubyć ma dokładnie tyle, ile było żebra. Gdy silnik pomyli się przy samym żebrze, wycina się wszystko i oddaje cudze kawałki.
    const joined = () => { const one = own.length > 1 ? k.unified(h.cut(own[0]!, own.slice(1), 'BRepAlgoAPI_Fuse')) : null; return one && k.isValid(one) ? h.solids(one) : own; };
    const ways = [() => h.cut(body, joined()), () => h.cut(body, own), () => { const rest = solid.flatMap((x) => h.solids(h.cut(x, own))); const bare = h.cut(body, solid); return rest.length ? h.cut(bare, rest, 'BRepAlgoAPI_Fuse') : bare; }];
    let best: { shape: TopoDS_Shape; edges: number } | null = null;
    for (const way of ways) {
      const raw = this.whole(way(), h.solids(body).length);
      if (!raw || !k.isValid(raw)) continue;
      const tidy = k.unified(raw);
      const clean = k.isValid(tidy);
      const shape = k.roundedUp(clean ? tidy : raw);
      if (!k.isValid(shape) || Math.abs(k.volume(body) - k.volume(shape) - size) > loose) continue;
      const edges = h.sides(shape).reduce((sum, x) => sum + x.edges.length, 0);
      if (!best || edges < best.edges) best = { shape, edges };
      if (clean) break;
    }
    return best?.shape ?? null;
  }
  /** Bryła bez okruchów, które zostają czasem na styku ścian; null, gdy naprawdę rozpadła się na części. */
  private whole(shape: TopoDS_Shape, count: number): TopoDS_Shape | null {
    const { k } = this.h;
    const list = this.h.solids(shape).map((x) => ({ x, v: k.volume(x) })).sort((a, b) => b.v - a.v);
    if (list.length <= count) return shape;
    if (list.slice(count).reduce((sum, p) => sum + p.v, 0) > list[0]!.v * 1e-8) return null;
    return count === 1 ? list[0]!.x : k.compound(list.slice(0, count).map((p) => p.x));
  }

  /**
   * Czy kawałek należy do żebra? Wtedy któryś z jego boków jest w większej części odsłonięty. Koniec wpuszczony w okrągły nadlew
   * i miejsce, w którym krzyżuje się drugie żebro, mają materiał po obu stronach.
   */
  private bare(body: TopoDS_Shape, cell: TopoDS_Shape, f: RibFeature, tol: number): boolean {
    const { h } = this;
    const loose = Math.max(tol, f.d * 1e-3);
    const flanks = this.faces(h.sides(cell), f, tol).filter((x) => x.edges.every((e) => e.pts.every((p) => { const q = inSlot(f, p); return Math.abs(Math.abs(q.y) - f.d / 2 + insetAt(f, q.t)) < loose; })));
    const probes = flanks.flatMap((x) => {
      const { pos, idx } = h.k.triangles(x.face);
      const at = (i: number): Vec3 => ({ x: pos[i * 3]!, y: pos[i * 3 + 1]!, z: pos[i * 3 + 2]! });
      return Array.from({ length: idx.length / 3 }, (_, i) => {
        const [a, b, c] = [at(idx[i * 3]!), at(idx[i * 3 + 1]!), at(idx[i * 3 + 2]!)];
        const n = cross3({ x: b.x - a.x, y: b.y - a.y, z: b.z - a.z }, { x: c.x - a.x, y: c.y - a.y, z: c.z - a.z });
        const size = Math.hypot(n.x, n.y, n.z);
        const mid = { x: (a.x + b.x + c.x) / 3, y: (a.y + b.y + c.y) / 3, z: (a.z + b.z + c.z) / 3 };
        return { size, side: Math.sign(inSlot(f, mid).y), mid, n: { x: n.x / size, y: n.y / size, z: n.z / size } };
      }).filter((t) => t.size > 0).sort((a, b) => b.size - a.size).slice(0, 8);
    });
    const hits = h.inside(body, probes.map(({ mid, n }) => ({ p: walk(mid, n, f.d * 0.002), q: walk(mid, n, f.d * 0.008) })));
    const area = (test: (t: (typeof probes)[number], i: number) => boolean) => probes.reduce((sum, t, i) => sum + (test(t, i) ? t.size : 0), 0);
    // Skrawek boku, który wystaje ponad sąsiednią ścianę, niczego jeszcze nie znaczy.
    return area((_, i) => !hits[i]!.length) > Math.max(area((t) => t.side > 0), area((t) => t.side < 0)) * 0.4;
  }

  /** Żebro po innej operacji zostaje, dopóki widać oba jego boki i grzbiet. */
  kept(sides: readonly Side[], f: RibFeature, mesh: Mesh, tol: number): Feature | null {
    const loose = Math.max(tol, f.d * 1e-3);
    const mine = this.faces(sides, f, tol).map((x) => x.edges.flatMap((e) => e.pts.map((p) => inSlot(f, p))));
    const flank = (n: 1 | -1) => mine.some((at) => at.every((q) => Math.abs(q.y * n - f.d / 2 + insetAt(f, q.t)) < loose));
    if (!flank(1) || !flank(-1)) return null;
    // Grzbiet bywa wspólny z drugim żebrem, więc sprawdza się go w środku: pod nim materiał, a nad nim nic.
    const full = materialOf(mesh);
    const up = f.depth! * 0.01;
    return [-0.4, -0.2, 0.05, 0.2, 0.4].some((k) => { const x = k * f.slot.length; const t = ribHeight(f, x); const at = (z: number) => walk(walk(f.at, f.slot.u, x), f.dir, z); return t > up * 2 && full(at(t - up)) && !full(at(t + up)); }) ? f : null;
  }
}
