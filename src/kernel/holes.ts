import type { TopoDS_Edge, TopoDS_Shape } from 'replicad-opencascadejs';
import { localFeature, withIds } from '../document/features';
import { dot3 } from '../document/looks';
import type { Feature, Shape } from '../document/types';
import { type Vec3, isSimilarity3 } from '../geometry/mat3d';
import { type Vec, TAU } from '../geometry/vec';
import { type Mesh, materialOf } from './cover';
import type { Runner } from './ops';
import { type Cylinder, type HoleSpec, type HoleSpot, KernelError, type Placed } from './protocol';

const walk = (p: Vec3, d: Vec3, t: number): Vec3 => ({ x: p.x + d.x * t, y: p.y + d.y * t, z: p.z + d.z * t });
const minus = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const cross3 = (a: Vec3, b: Vec3): Vec3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
/** Dowolny kierunek prostopadły do d. */
const across = (d: Vec3): Vec3 => { const c = cross3(d, Math.abs(d.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 }); const l = Math.hypot(c.x, c.y, c.z); return { x: c.x / l, y: c.y / l, z: c.z / l }; };
const offAxis = (o: Vec3, d: Vec3, p: Vec3): number => { const c = cross3(minus(p, o), d); return Math.hypot(c.x, c.y, c.z); };
/** Gdzie na krawędzi czytamy punkty; pierwszy i ostatni to jej końce. */
const SAMPLES = [0, 0.13, 0.26, 0.38, 0.5, 0.63, 0.74, 0.87, 1];
const positive = (...sizes: number[]): void => { if (!sizes.every((x) => x > 1e-9)) throw new KernelError('Wymiary muszą być większe od zera'); };

/** Kawałek walca otworu wzdłuż osi, licząc od punktu at; i to numer walca w kształcie. */
interface Span { a: number; b: number; i: number }
/** Miejsce w kształcie, które zajmuje otwór: na odcinku a–b sięga promienia r. */
interface Zone { a: number; b: number; r: number }
interface Side { face: TopoDS_Shape; edges: { edge: TopoDS_Edge; pts: Vec3[] }[] }

/** Walce, fazy i krawędzie jednego kształtu, po których rozpoznaje się otwory. */
class Measured {
  readonly tol: number;
  private readonly all: (Cylinder & { rims: Vec3[][] })[];
  private readonly bevels: { round: boolean; edges: Vec3[][] }[];
  constructor(work: Holes, shape: TopoDS_Shape) {
    this.tol = Math.max(work.k.detail(shape).size * 1e-6, 1e-7) * 10;
    this.all = work.cylinders(shape, true);
    this.bevels = work.bevels(shape);
  }

  /** Walce o promieniu r na osi otworu, od wejścia w głąb. */
  spans(f: Feature, r: number): Span[] {
    const { tol } = this;
    return this.all.flatMap((c, i) => {
      if (c.inner !== (f.kind === 'hole') || Math.abs(c.r - r) > tol || offAxis(f.at, f.dir, c.a) > tol || offAxis(f.at, f.dir, c.b) > tol) return [];
      const [a, b] = [c.a, c.b].map((p) => dot3(minus(p, f.at), f.dir)).sort((x, y) => x - y) as [number, number];
      return [{ a, b, i }];
    }).sort((x, y) => x.a - y.a);
  }
  /** Czy zapamiętane wejście (t = 0) nadal leży na brzegu walca? Na krzywej powierzchni albo obok nadlewu brzeg sięga też wyżej. */
  kept(f: Feature, c: Span): boolean {
    return this.all[c.i]!.rims.some((l) => {
      const t = l.map((p) => dot3(minus(p, f.at), f.dir));
      const [lo, hi] = [Math.min(...t), Math.max(...t)];
      // Punkty na krawędzi są próbkami, więc nie trafiają dokładnie w jej najdalsze miejsce.
      const spare = this.tol + (hi - lo) * 0.1;
      return lo < spare && hi > -spare;
    });
  }
  /** Czy za walcem jest jeszcze stożek po czubku wiertła? Wtedy otwór jest nieprzelotowy, nawet gdy sam czubek wyszedł na drugą stronę. */
  tip(f: Feature, t: number): boolean {
    return this.bevels.some((x) => {
      const at = x.edges.flat().map((p) => ({ t: dot3(minus(p, f.at), f.dir), r: offAxis(f.at, f.dir, p) }));
      return !x.round && at.length > 0 && at.every((p) => p.t > t - this.tol && p.r < f.d / 2 + this.tol) && at.some((p) => Math.abs(p.t - t) < this.tol);
    });
  }
  find(f: Feature, r: number, lo: number, hi: number): Span | undefined { return this.spans(f, r).find((c) => c.b > lo + this.tol && c.a < hi - this.tol); }

  /** Faza albo zaokrąglenie, które zaczyna się na walcu o promieniu r w miejscu t i idzie w stronę way: gdzie się kończy, jaki ma tam promień i gdzie ma promień R. */
  rim(f: Feature, r: number, t: number, way: 1 | -1, R = r): { end: number; r: number; at: number } {
    const { tol } = this;
    for (const face of this.bevels) {
      const rings = face.edges.flatMap((l) => {
        const at = l.map((p) => dot3(minus(p, f.at), f.dir));
        const far = l.map((p) => offAxis(f.at, f.dir, p));
        return at.every((x) => Math.abs(x - at[0]!) < tol) && far.every((x) => Math.abs(x - far[0]!) < tol) ? [{ t: at[0]!, r: far[0]! }] : [];
      });
      const end = rings.find((c) => (c.t - t) * way > tol);
      if (!end || !rings.some((c) => Math.abs(c.t - t) < tol && Math.abs(c.r - r) < tol)) continue;
      const [deep, k] = [Math.abs(end.t - t), Math.min(1, Math.max(0, (R - r) / (end.r - r) || 0))];
      return { end: end.t, r: end.r, at: t + way * deep * (face.round ? Math.sqrt(1 - (1 - k) ** 2) : k) };
    }
    return { end: t, r, at: t };
  }

  /** Dokąd sięga otwór: null oznacza, że właśnie go wywiercono i bierze wszystko, co jest na osi. */
  static limit(f: Feature): number { return f.depth ?? (f.reach === undefined ? Infinity : Math.max(f.reach, ...(f.walls ?? []).map((w) => w[1]))); }
}

/** Wiercenie, zasypywanie i rozpoznawanie otworów. */
export class Holes {
  constructor(readonly k: Runner) {}

  /** Walce kształtu. Połówki tego samego walca liczą się razem. */
  cylinders(shape: TopoDS_Shape, rims = false): (Cylinder & { rims: Vec3[][] })[] {
    const { oc, s } = this.k;
    const out: { o: Vec3; d: Vec3; r: number; inner: boolean; v0: number; v1: number; rims: Vec3[][] }[] = [];
    const tol = Math.max(this.k.detail(shape).size * 1e-6, 1e-7);
    for (const x of this.k.each(shape, 'FACE')) {
      const face = s.use(oc.TopoDS.Face(x));
      const f = s.use(new oc.BRepAdaptor_Surface(face, true));
      if (f.GetType() !== oc.GeomAbs_SurfaceType.GeomAbs_Cylinder) continue;
      const cyl = s.use(f.Cylinder());
      const axis = s.use(cyl.Axis());
      const [p, q] = [s.use(axis.Location()), s.use(axis.Direction())];
      const [o, d] = [{ x: p.X(), y: p.Y(), z: p.Z() }, { x: q.X(), y: q.Y(), z: q.Z() }];
      const inner = (face.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED) === cyl.Direct();
      const [r, v0, v1] = [cyl.Radius(), f.FirstVParameter(), f.LastVParameter()];
      // Krawędzie wzdłuż osi to szwy i boki, a nie brzeg.
      const lines = !rims ? [] : [...this.k.each(x, 'EDGE')].map((e) => s.use(oc.TopoDS.Edge(e))).filter((e) => !oc.BRep_Tool.Degenerated(e)).map((e) => this.sample(e)).filter((l) => { const e = minus(l.at(-1)!, l[0]!); return Math.hypot(...Object.values(cross3(e, d))) > tol || Math.hypot(e.x, e.y, e.z) < tol; });
      const same = out.find((c) => {
        if (c.inner !== inner || Math.abs(c.r - r) > tol || Math.abs(dot3(c.d, d)) < 1 - 1e-9 || offAxis(c.o, c.d, o) > tol) return false;
        const [t0, t1] = [v0, v1].map((v) => dot3(minus(walk(o, d, v), c.o), c.d)).sort((a, b) => a - b) as [number, number];
        return t0 <= c.v1 + tol && t1 >= c.v0 - tol;
      });
      if (!same) { out.push({ o, d, r, inner, v0: Math.min(v0, v1), v1: Math.max(v0, v1), rims: lines }); continue; }
      const t = [v0, v1].map((v) => dot3(minus(walk(o, d, v), same.o), same.d));
      same.v0 = Math.min(same.v0, ...t); same.v1 = Math.max(same.v1, ...t);
      // Krawędź między dwiema częściami tego samego walca nie jest jego brzegiem.
      for (const l of lines) { const i = same.rims.findIndex((m) => alike(m, l, tol * 10)); if (i < 0) same.rims.push(l); else same.rims.splice(i, 1); }
    }
    return out.map((c) => ({ a: walk(c.o, c.d, c.v0), b: walk(c.o, c.d, c.v1), r: c.r, inner: c.inner, rims: c.rims }));
  }

  /** Kawałki każdego z odcinków leżące w materiale, jako odległości od jego początku. Jedna operacja na wszystkie. */
  private inside(shape: TopoDS_Shape, lines: readonly { p: Vec3; q: Vec3 }[]): [number, number][][] {
    const { k } = this;
    const { oc, s } = k;
    const out = lines.map((): [number, number][] => []);
    const op = s.use(new oc.BRepAlgoAPI_Common());
    op.SetArguments(k.list(lines.map(({ p, q }) => s.use(s.use(new oc.BRepBuilderAPI_MakeEdge(k.point(p.x, p.y, p.z), k.point(q.x, q.y, q.z))).Edge()))));
    op.SetTools(k.list([shape]));
    op.Build(k.progress());
    if (!op.IsDone()) return out;
    const dirs = lines.map(({ p, q }) => { const d = minus(q, p); const l = Math.hypot(d.x, d.y, d.z); return { x: d.x / l, y: d.y / l, z: d.z / l }; });
    for (const x of k.each(s.use(op.Shape()), 'EDGE')) {
      const c = s.use(new oc.BRepAdaptor_Curve(s.use(oc.TopoDS.Edge(x))));
      const [a, b] = [c.FirstParameter(), c.LastParameter()].map((t) => { const q = s.use(c.Value(t)); return { x: q.X(), y: q.Y(), z: q.Z() }; }) as [Vec3, Vec3];
      let [best, gap] = [0, Infinity];
      lines.forEach(({ p }, i) => { const g = offAxis(p, dirs[i]!, a) + offAxis(p, dirs[i]!, b); if (g < gap) [best, gap] = [i, g]; });
      out[best]!.push([a, b].map((q) => dot3(minus(q, lines[best]!.p), dirs[best]!)).sort((m, n) => m - n) as [number, number]);
    }
    return out.map((l) => l.sort((a, b) => a[0] - b[0]));
  }

  // ── Wiercenie ─────────────────────────────────────────────────────────────

  /**
   * Wierci, zmienia i zasypuje. Miejsce z numerem (id) zastępuje otwór, który już jest: stary znika, a nowy zaczyna się
   * na powierzchni najbliższej podanemu punktowi. drop to numery otworów do usunięcia.
   */
  drill(a: Placed, spec: HoleSpec | undefined, spots: readonly HoleSpot[], drop: readonly number[] = []): Shape {
    const { k } = this;
    if (!isSimilarity3(a.m)) throw new KernelError('Ta bryła jest rozciągnięta nierówno i nie nadaje się do tej operacji');
    const shape = k.load(a.brep);
    const known = withIds(a.features ?? []);
    const old = (id: number): Feature => { const f = known.find((x) => x.id === id && x.kind === 'hole'); if (!f) throw new KernelError('Tego otworu nie ma już w bryle. Wskaż go jeszcze raz'); return f; };
    // Kształt zostaje w swoim układzie, więc przeliczamy do niego i miejsca, i wielkości.
    const next = spots.map(({ p, dir, id }) => ({ f: localFeature({ kind: 'hole', at: p, dir, ...spec! }, a.m), was: id === undefined ? null : old(id) }));
    if (spec) {
      positive(spec.d, ...(spec.depth === null ? [] : [spec.depth]), ...(spec.head ? [spec.head.d, spec.head.depth] : []));
      if (spec.head && spec.head.d <= spec.d) throw new KernelError('Pogłębienie musi być szersze od otworu');
      if (spec.head && spec.depth !== null && spec.head.depth >= spec.depth) throw new KernelError('Otwór musi być głębszy od pogłębienia');
    }

    const tol = Math.max(k.detail(shape).size * 1e-6, 1e-7) * 10;
    const gone = [...drop.map((id) => ({ f: old(id), by: null as Feature | null })), ...next.flatMap(({ f, was }) => (was ? [{ f: was, by: f }] : []))];
    const others = known.filter((f) => !gone.some((g) => g.f === f));
    // Większy otwór w tym samym miejscu obejmuje stary, więc gdy starego nie da się zasypać, wystarczy go powiększyć.
    const grown = new Set<Feature>();
    const { body, again } = !gone.length ? { body: shape, again: [] } : this.fill(shape, gone.map((g) => g.f), others, (f) => { const by = gone.find((g) => g.f === f)!.by; if (!by || !covers(by, f, tol)) return false; grown.add(f); return true; });
    const rest = others.filter((f) => !again.includes(f));
    next.push(...again.map((f) => ({ f, was: f })));

    const [mid, far] = this.middle(body);
    const lines = next.map(({ f }) => { const p = walk(f.at, f.dir, dot3(minus(mid, f.at), f.dir) - far); return { p, q: walk(p, f.dir, far * 2) }; });
    const walls = lines.length ? this.inside(body, lines) : [];
    const made = next.map(({ f, was }, i): { f: Feature; up: number; end: number } => {
      const id = was ? { id: was.id! } : {};
      if (was && grown.has(was)) return { f: { ...f, ...id, at: was.at }, up: f.d, end: f.depth ?? far * 2 };
      const wall = walls[i]!;
      if (!wall.length) throw new KernelError('W tym miejscu nie ma materiału. Wskaż środek otworu na bryle');
      // Nowy otwór zaczyna się od zewnątrz, a zmieniany na powierzchni najbliższej tej, na której był.
      const here = dot3(minus(f.at, lines[i]!.p), f.dir);
      const n = was ? wall.reduce((best, w, j) => (Math.abs(w[0] - here) < Math.abs(wall[best]![0] - here) - tol ? j : best), 0) : 0;
      const start = wall[n]![0];
      // Otwór, który przechodził tylko przez pierwszą ścianę, po zmianie w tym samym miejscu nie rusza następnych.
      const still = was && was.depth === null && offAxis(was.at, was.dir, f.at) < tol;
      const last = still ? wall.reduce((best, w, j) => (j > n && w[0] - start < Measured.limit(was) - tol ? j : best), n) : wall.length - 1;
      const after = wall[last + 1];
      const end = wall[last]![1] - start;
      const gap = n ? (start - wall[n - 1]![1]) / 2 : far;
      // Otwór wiercony od nowa tylko dlatego, że krzyżował się z usuwanym, zostaje dokładnie tam, gdzie był.
      if (was === f) return { f: { ...f, at: was.at }, up: Math.max(0, here - start) + gap, end: f.depth ?? end - (here - start) + (after ? (after[0] - wall[last]![1]) / 2 : far * 0.1 + f.d) };
      return { f: { ...f, ...id, at: walk(lines[i]!.p, f.dir, start) }, up: gap, end: f.depth ?? end + (after ? (after[0] - wall[last]![1]) / 2 : far * 0.1 + f.d) };
    });
    let out = body;
    if (made.length) {
      out = this.cut(body, made.map(({ f, up, end }) => this.cutter(f, up, end)));
      if (!k.each(out, 'SOLID').next().value) throw new KernelError('Nie udało się wywiercić otworu. Zmień jego miejsce albo wymiary');
    }
    const order = new Map(known.map((f, i) => [f.id, i]));
    const place = (f: Feature) => order.get(f.id) ?? Infinity;
    // Pogłębienie stożkowe ma 90°, więc jego głębokość wynika ze średnic.
    const added = made.map(({ f }): Feature => (f.head?.kind === 'sink' ? { ...f, head: { ...f.head, depth: (f.head.d - f.d) / 2 } } : f));
    return this.finish(out, [...rest, ...added].sort((x, y) => (place(x) === place(y) ? 0 : place(x) - place(y))));
  }

  private middle(shape: TopoDS_Shape): [Vec3, number] {
    const { oc, s } = this.k;
    const box = s.use(new oc.Bnd_Box());
    oc.BRepBndLib.Add(shape, box, false);
    const [lo, hi] = [s.use(box.CornerMin()), s.use(box.CornerMax())];
    return [{ x: (lo.X() + hi.X()) / 2, y: (lo.Y() + hi.Y()) / 2, z: (lo.Z() + hi.Z()) / 2 }, Math.hypot(hi.X() - lo.X(), hi.Y() - lo.Y(), hi.Z() - lo.Z())];
  }

  private cut(shape: TopoDS_Shape, tools: readonly TopoDS_Shape[], op: 'BRepAlgoAPI_Cut' | 'BRepAlgoAPI_Common' | 'BRepAlgoAPI_Fuse' = 'BRepAlgoAPI_Cut'): TopoDS_Shape {
    if (!tools.length) return shape;
    const { k } = this;
    const x = k.s.use(new k.oc[op]());
    x.SetArguments(k.list([shape]));
    x.SetTools(k.list(tools));
    x.Build(k.progress());
    if (!x.IsDone()) throw new KernelError('Nie udało się wywiercić otworu. Zmień jego miejsce albo wymiary');
    return k.s.use(x.Shape());
  }

  /** Bryła obrotowa wokół osi otworu. pts to połowa przekroju: x to promień, y odległość od wejścia w głąb. */
  private turned(f: Feature, pts: readonly Vec[]): TopoDS_Shape {
    const { k } = this;
    const { oc, s } = k;
    const axis = s.use(new oc.gp_Ax1(k.point(0, 0, 0), s.use(new oc.gp_Dir(0, 1, 0))));
    const tool = s.use(s.use(new oc.BRepPrimAPI_MakeRevol(k.face({ outer: { closed: true, pts }, holes: [] }), axis, TAU, false)).Shape());
    const u = across(f.dir);
    const w = cross3(u, f.dir);
    return k.moved(tool, [u.x, u.y, u.z, f.dir.x, f.dir.y, f.dir.z, w.x, w.y, w.z, f.at.x, f.at.y, f.at.z]);
  }

  /** Wiertło otworu, wystające o up nad wejście. Czubek ma 120°, tak jak rysuje się go według normy. */
  private cutter(f: Feature, up: number, end: number): TopoDS_Shape {
    const r = f.d / 2;
    const { head } = f;
    const top = head ? head.d / 2 : r;
    const pts: Vec[] = [{ x: 0, y: -up }, { x: top, y: -up }];
    if (head?.kind === 'bore') pts.push({ x: top, y: head.depth }, { x: r, y: head.depth });
    if (head?.kind === 'sink') pts.push({ x: top, y: 0 }, { x: r, y: top - r });
    pts.push({ x: r, y: end }, ...(f.depth === null ? [{ x: 0, y: end }] : [{ x: 0, y: end + r / Math.sqrt(3) }]));
    return this.turned(f, pts);
  }

  /** Gotowy kształt z listą otworów i gwintów. */
  finish(shape: TopoDS_Shape, list: readonly Feature[]): Shape {
    const out = this.k.solid(shape);
    const features = this.survey(shape, list, out);
    return { ...out, ...(features.length && { features }) };
  }

  // ── Zasypywanie ───────────────────────────────────────────────────────────

  /**
   * Kształt bez podanych otworów. again to otwory, które się z nimi krzyżowały: zniknęły razem z nimi i trzeba je wywiercić od nowa.
   * spare mówi, że otwór, którego nie da się zasypać, może zostać.
   */
  private fill(shape: TopoDS_Shape, holes: readonly Feature[], rest: readonly Feature[], spare: (f: Feature) => boolean): { body: TopoDS_Shape; again: Feature[] } {
    const sides = this.sides(shape);
    const m = new Measured(this, shape);
    const own = holes.map((f) => this.voidOf(sides, m, f).faces);
    // Najpierw dokładnie i naraz: zdjęte ściany otworów i ich ślady na sąsiednich ścianach.
    if (own.every((l) => l.length)) {
      const clean = this.unwrap(shape, own.flat());
      if (clean) return { body: clean, again: [] };
      // Krzyżujące się otwory nie mają osobnych brzegów, za to razem już tak.
      const group = own.flat();
      const again: Feature[] = [];
      const free = rest.filter((f) => f.kind === 'hole').map((f) => ({ f, ...this.voidOf(sides, m, f) }));
      for (let found = true; found;) {
        found = false;
        for (const x of free) if (!again.includes(x.f) && x.faces.some((a) => group.some((b) => touching(a, b)))) { again.push(x.f); group.push(...x.faces.filter((a) => !group.includes(a))); found = true; }
      }
      // Fazy nie są zapisane w otworze, więc takiego otworu nie wolno wiercić od nowa.
      if (again.length && free.every((x) => !again.includes(x.f) || !x.beveled)) {
        const both = this.unwrap(shape, group);
        if (both) return { body: both, again };
      }
    }
    let body = shape;
    holes.forEach((f, i) => {
      const [now, on] = i ? [this.sides(body), new Measured(this, body)] : [sides, m];
      const hole = this.voidOf(now, on, f);
      const next = !hole.faces.length ? null : this.unwrap(body, hole.faces) ?? this.plug(body, now, on, f, hole, [...holes.slice(i + 1), ...rest].filter((x) => x.kind === 'hole'));
      if (next) body = next;
      else if (!spare(f)) throw new KernelError('Tego otworu nie da się zasypać, bo jego ściana przechodzi w inny kształt bryły. Zakryj go bryłą i połącz je komendą SUMA');
    });
    return { body, again: [] };
  }

  /** Ściany kształtu z punktami na krawędziach. */
  private sides(shape: TopoDS_Shape): Side[] {
    const { oc, s } = this.k;
    return [...this.k.each(shape, 'FACE')].map((face) => ({
      face,
      edges: [...this.k.each(face, 'EDGE')].flatMap((x) => {
        const edge = s.use(oc.TopoDS.Edge(x));
        return oc.BRep_Tool.Degenerated(edge) ? [] : [{ edge, pts: this.sample(edge) }];
      }),
    }));
  }
  sample(edge: TopoDS_Edge): Vec3[] {
    const { oc, s } = this.k;
    const c = s.use(new oc.BRepAdaptor_Curve(edge));
    const [a, b] = [c.FirstParameter(), c.LastParameter()];
    return SAMPLES.map((k) => { const q = s.use(c.Value(a + (b - a) * k)); return { x: q.X(), y: q.Y(), z: q.Z() }; });
  }

  /** Ściany, z których zbudowany jest otwór: walec, pogłębienie, dno, fazy. */
  private voidOf(sides: readonly Side[], m: Measured, f: Feature): { faces: Side[]; zones: Zone[]; beveled: boolean } {
    const { tol } = m;
    const r = f.d / 2;
    const { head } = f;
    const limit = Measured.limit(f);
    const spans = m.spans(f, r).filter((c) => c.b > tol && c.a < limit - tol);
    if (!spans.length) return { faces: [], zones: [], beveled: false };
    const zones: Zone[] = [];
    let beveled = false;
    const [first, last] = [spans[0]!, spans.at(-1)!];
    const bore = head?.kind === 'bore' ? m.find(f, head.d / 2, -tol, head.depth) : undefined;
    const mouth = bore ? m.rim(f, head!.d / 2, bore.a, -1) : m.rim(f, r, first.a, -1);
    if (bore || mouth.end < first.a - tol) zones.push({ a: mouth.end, b: first.a, r: Math.max(r, mouth.r, bore ? head!.d / 2 : 0) });
    if (mouth.end < (bore ?? first).a - tol && head?.kind !== 'sink') beveled = true;
    // Szerokie wiertło ścina też to, co stoi obok nad wejściem, na przykład bok nadlewu.
    for (const c of m.spans(f, head ? head.d / 2 : r)) if (c.a < -tol && c.b < first.a + tol) zones.push({ a: c.a, b: Math.max(c.b, 0), r: head ? head.d / 2 : r });
    for (const c of spans) {
      const [up, down] = [c === first ? null : m.rim(f, r, c.a, -1), m.rim(f, r, c.b, 1)];
      if (up && up.end < c.a - tol) { zones.push({ a: up.end, b: c.a, r: Math.max(r, up.r) }); beveled = true; }
      zones.push({ a: c.a, b: c.b, r });
      if (down.end > c.b + tol && (c !== last || f.depth === null)) { zones.push({ a: c.b, b: down.end, r: Math.max(r, down.r) }); beveled = true; }
    }
    // Dno po wiertle bywa też tam, gdzie otwór przebił się czubkiem na drugą stronę.
    zones.push({ a: last.b, b: last.b + r * 0.65, r });
    zones.sort((x, y) => x.a - y.a);
    const fits = (p: Vec3) => { const [t, x] = [dot3(minus(p, f.at), f.dir), offAxis(f.at, f.dir, p)]; return zones.some((z) => t > z.a - tol && t < z.b + tol && x < z.r + tol); };
    return { faces: sides.filter((x) => x.edges.length && x.edges.every((e) => e.pts.every(fits))), zones, beveled };
  }

  /** Zdejmuje ściany razem z całymi pętlami, które zostawiły na sąsiadach; null, gdy ich brzeg nie jest osobną pętlą. patch: ściany to łatki, więc materiału nie przybywa. */
  private unwrap(shape: TopoDS_Shape, faces: readonly Side[], patch = false): TopoDS_Shape | null {
    const { k } = this;
    const { oc, s } = k;
    const rims = faces.flatMap((f) => f.edges.map((e) => e.edge));
    const build = s.use(new oc.TopoDS_Builder());
    const solids: TopoDS_Shape[] = [];
    for (const x of k.each(shape, 'SOLID')) {
      const solid = s.use(new oc.TopoDS_Solid());
      build.MakeSolid(solid);
      for (const y of k.each(x, 'SHELL')) {
        const shell = s.use(new oc.TopoDS_Shell());
        build.MakeShell(shell);
        let count = 0;
        for (const face of k.each(y, 'FACE')) {
          if (faces.some((h) => h.face.IsSame(face))) continue;
          count++;
          const flat = s.use(face.Oriented(oc.TopAbs_Orientation.TopAbs_FORWARD));
          const loops = [...k.each(flat, 'WIRE')].map((w) => { const edges = [...k.each(w, 'EDGE')]; return { w, n: edges.filter((e) => rims.some((q) => q.IsSame(e))).length, of: edges.length }; });
          if (loops.every((l) => !l.n)) { build.Add(shell, face); continue; }
          if (loops.some((l) => l.n && l.n < l.of)) return null;
          const outer = s.use(oc.BRepTools.OuterWire(s.use(oc.TopoDS.Face(flat))));
          if (loops.some((l) => l.n && l.w.IsSame(outer))) return null;
          const copy = s.use(flat.EmptyCopied());
          for (const l of loops) if (!l.n) build.Add(copy, l.w);
          build.Add(shell, s.use(copy.Oriented(face.Orientation())));
        }
        // Pusta powłoka to pęcherz wewnątrz bryły, który zniknął w całości.
        if (count) { shell.Closed(true); build.Add(solid, shell); }
      }
      solids.push(solid);
    }
    const out = solids.length === 1 ? solids[0]! : this.k.compound(solids);
    return solids.length && k.isValid(out) && (patch || k.volume(out) > k.volume(shape)) ? out : null;
  }

  /**
   * Druga droga: korek przycięty do powierzchni, przy których otwór się kończy, i dołączony do bryły.
   * Potrzebna, gdy brzeg otworu trafia w szew walca albo w krawędź bryły.
   */
  private plug(shape: TopoDS_Shape, sides: readonly Side[], m: Measured, f: Feature, hole: { faces: Side[]; zones: Zone[] }, others: readonly Feature[]): TopoDS_Shape | null {
    const { k } = this;
    const { tol } = m;
    const r = f.d / 2;
    const [, size] = this.middle(shape);
    const depthOf = (x: Feature) => Measured.limit(x) + x.d;
    const near = others.filter((o) => {
      const [p, q] = [{ a: f.at, b: walk(f.at, f.dir, depthOf(f)) }, { a: o.at, b: walk(o.at, o.dir, depthOf(o)) }];
      return apart(p.a, p.b, q.a, q.b) < (Math.max(f.d, f.head?.d ?? 0) + Math.max(o.d, o.head?.d ?? 0)) * 0.55;
    });
    // Sąsiad, który zaczynał się w tym otworze albo ściął coś nad swoim wejściem, zostaje otwarty na zewnątrz.
    const above = (o: Feature) => (within(f, walk(o.at, o.dir, -o.d * 0.05)) || m.spans(o, (o.head?.d ?? o.d) / 2).some((c) => c.a < -tol && c.a < Measured.limit(o)) ? size : o.d * 0.1);
    const foreign = near.flatMap((o) => this.voidOf(sides, m, o).faces);

    // Otwór przez kilka ścian to kilka osobnych kawałków, każdy z własnym korkiem.
    const parts: Side[][] = [];
    const left = [...hole.faces];
    while (left.length) {
      const part = [left.pop()!];
      for (const x of part) for (let i = left.length - 1; i >= 0; i--) if (touching(x, left[i]!)) part.push(left.splice(i, 1)[0]!);
      parts.push(part);
    }
    const full = materialOf(k.triangles(shape, 0.2));
    const slack = Math.max(k.detail(shape).sag * 0.6, r * 0.004);
    const plugs: TopoDS_Shape[] = [];
    const ends = new Set<string>();
    for (const part of parts) {
      const t = part.flatMap((x) => x.edges.flatMap((e) => e.pts.map((p) => dot3(minus(p, f.at), f.dir))));
      const [lo, hi] = [Math.min(...t), Math.max(...t)];
      const zones = hole.zones.filter((z) => z.b > lo + tol && z.a < hi - tol).sort((a, b) => a.a - b.a);
      if (!zones.length) continue;
      // Dno po wiertle: korek kończy się na nim, a nie przechodzi dalej.
      const blind = f.depth !== null && hi > f.depth - tol && !part.some((x) => x.edges.every((e) => e.pts.every((p) => dot3(minus(p, f.at), f.dir) > f.depth! + r * 0.65 + tol)));
      const cone = blind && hi > f.depth! + tol;
      const steps = profileOf(zones.map((z) => (blind ? { ...z, b: Math.min(z.b, f.depth!) } : z)).filter((z) => z.b > z.a + 1e-12));
      // Zapas nad powierzchnią, która może być krzywa albo skośna; nadmiar i tak zostanie odcięty.
      const spare = Math.max(...steps.map((z) => z.r)) * 1.2;
      const [from, to] = [lo - spare, blind ? f.depth! : hi + spare];
      const pts: Vec[] = [{ x: 0, y: from }];
      steps.forEach((z, i) => pts.push({ x: z.r, y: i ? z.a : from }, { x: z.r, y: i < steps.length - 1 ? z.b : to }));
      pts.push({ x: 0, y: to + (cone ? r / Math.sqrt(3) : 0) });
      // Inne otwory zostają puste.
      let cells = this.solids(this.cut(this.turned(f, pts.filter((p, i) => !i || Math.hypot(p.x - pts[i - 1]!.x, p.y - pts[i - 1]!.y) > 1e-12)), near.map((o) => this.cutter(o, above(o), o.depth ?? (within(f, walk(o.at, o.dir, Measured.limit(o) + o.d * 0.05)) ? size : Measured.limit(o) + o.d * 0.3)))));
      const walls = new Map<string, TopoDS_Shape>();
      for (const x of sides) {
        if (hole.faces.includes(x) || foreign.includes(x) || !part.some((y) => touching(x, y))) continue;
        const wall = this.beyond(x.face, f, size);
        if (!wall) return null;
        walls.set(wall.key, wall.body);
        ends.add(wall.key);
      }
      // Powierzchnie, przy których otwór się kończy, dzielą korek na kawałki. Materiałem są te, za których ścianą jest materiał.
      for (const w of walls.values()) cells = cells.flatMap((c) => [...this.solids(this.cut(c, [w], 'BRepAlgoAPI_Common')), ...this.solids(this.cut(c, [w]))]);
      for (const c of cells) {
        const share = this.backed(c, f, zones, full, slack);
        if (share === null || (share > 0.1 && share < 0.9)) return null;
        if (share >= 0.9) plugs.push(c);
      }
    }
    if (!plugs.length) return null;
    const fused = this.cut(shape, plugs, 'BRepAlgoAPI_Fuse');
    // Łączenie ścian bywa zawodne na krzywych powierzchniach; wtedy zostają zbędne krawędzie, ale bryła jest poprawna.
    const merged = k.unified(fused);
    const joined = k.isValid(merged) ? merged : fused;
    // Małe ściany w miejscu otworu to albo łatki na powierzchni bryły, albo ślad po korku, który wystaje lub nie wypełnił otworu.
    const reach = Math.max(...hole.zones.map((z) => z.r));
    const [lo, hi, R] = [Math.min(...hole.zones.map((z) => z.a)) - reach * 3, Math.max(...hole.zones.map((z) => z.b)) + reach * 3, reach + tol];
    const small = (x: TopoDS_Shape) => {
      const after = this.sides(x);
      const kept = near.length ? near.flatMap((o) => this.voidOf(after, new Measured(this, x), o).faces) : [];
      return after.filter((y) => !kept.includes(y) && y.edges.length > 0 && y.edges.every((e) => e.pts.every((q) => { const t = dot3(minus(q, f.at), f.dir); return t > lo && t < hi && offAxis(f.at, f.dir, q) < R; })));
    };
    const patches = small(joined);
    if (patches.some((x) => !ends.has(this.beyond(x.face, f, size)?.key ?? ''))) return null;
    // Łatkę, której brzeg jest osobną pętlą, można zdjąć; inna zostaje i nic nie psuje, bo leży dokładnie na powierzchni.
    const out = patches.reduce((x, y) => this.unwrap(x, [y], true) ?? x, joined);
    const count = (x: TopoDS_Shape) => this.solids(x).length;
    return k.isValid(out) && count(out) <= count(shape) && k.volume(out) > k.volume(shape) ? out : null;
  }

  private solids(shape: TopoDS_Shape): TopoDS_Shape[] { return shape.IsNull() ? [] : [...this.k.each(shape, 'SOLID')]; }

  /** Bryła ograniczona przedłużoną ścianą: prostopadłościan na płaszczyźnie albo cały walec. Innych powierzchni nie przedłużamy. */
  private beyond(x: TopoDS_Shape, f: Feature, size: number): { key: string; body: TopoDS_Shape } | null {
    const { k } = this;
    const { oc, s } = k;
    const surface = s.use(new oc.BRepAdaptor_Surface(s.use(oc.TopoDS.Face(x)), true));
    const type = surface.GetType();
    const flat = type === oc.GeomAbs_SurfaceType.GeomAbs_Plane;
    if (!flat && type !== oc.GeomAbs_SurfaceType.GeomAbs_Cylinder) return null;
    const cylinder = flat ? null : s.use(surface.Cylinder());
    const axis = s.use((cylinder ?? s.use(surface.Plane())).Axis());
    const [q, d] = [s.use(axis.Location()), s.use(axis.Direction())];
    const [o, n] = [{ x: q.X(), y: q.Y(), z: q.Z() }, { x: d.X(), y: d.Y(), z: d.Z() }];
    const key = (...l: number[]) => l.map((v) => (Math.round((v / size) * 1e6) + 0).toString()).join();
    const make = (at: Vec3, u: Vec3) => s.use(new oc.gp_Ax2(k.point(at.x, at.y, at.z), s.use(new oc.gp_Dir(n.x, n.y, n.z)), s.use(new oc.gp_Dir(u.x, u.y, u.z))));
    const along = dot3(minus(o, f.at), n);
    if (!cylinder) {
      const u = across(n);
      const foot = walk(walk(walk(f.at, n, along), u, -size * 2), cross3(n, u), -size * 2);
      const sign = n.x + n.y * 1.1 + n.z * 1.3 < 0 ? -1 : 1;
      return { key: `p${key(n.x * sign * size, n.y * sign * size, n.z * sign * size, dot3(o, n) * sign)}`, body: s.use(s.use(new oc.BRepPrimAPI_MakeBox(make(foot, u), size * 4, size * 4, size * 4)).Shape()) };
    }
    // Szew pomocniczego walca z dala od otworu, bo przeciąłby czoło korka.
    const w = cross3(n, f.dir);
    const foot = walk(o, n, -along - size * 2);
    const on = walk(o, n, -dot3(o, n));
    return { key: `c${key(on.x, on.y, on.z, cylinder.Radius())}`, body: s.use(s.use(new oc.BRepPrimAPI_MakeCylinder(make(foot, Math.hypot(w.x, w.y, w.z) > 1e-6 ? w : across(n)), cylinder.Radius(), size * 4)).Shape()) };
  }

  /** Jaka część bocznej ściany kawałka korka opiera się o materiał? null, gdy kawałek nie dotyka ściany otworu. */
  private backed(cell: TopoDS_Shape, f: Feature, zones: readonly Zone[], full: (p: Vec3) => boolean, slack: number): number | null {
    const mine = materialOf(this.k.triangles(cell, 0.2));
    const t = this.sides(cell).flatMap((x) => x.edges.flatMap((e) => e.pts.map((p) => dot3(minus(p, f.at), f.dir))));
    const [lo, hi] = [Math.min(...t), Math.max(...t)];
    const u = across(f.dir);
    const w = cross3(f.dir, u);
    let [all, held] = [0, 0];
    for (let i = 0; i < 24; i++) {
      const foot = walk(f.at, f.dir, lo + ((hi - lo) * (i + 0.5)) / 24);
      const at = lo + ((hi - lo) * (i + 0.5)) / 24;
      const r = zones.reduce((best, z) => (at > z.a && at < z.b ? Math.max(best, z.r) : best), 0) || (at < zones[0]!.a ? zones[0]!.r : zones.at(-1)!.r);
      for (let j = 0; j < 72; j++) {
        const a = ((j + 0.37) / 72) * TAU;
        const out = { x: u.x * Math.cos(a) + w.x * Math.sin(a), y: u.y * Math.cos(a) + w.y * Math.sin(a), z: u.z * Math.cos(a) + w.z * Math.sin(a) };
        if (!mine(walk(foot, out, r * 0.997))) continue;
        all++;
        if (full(walk(foot, out, r + slack))) held++;
      }
    }
    return all ? held / all : null;
  }

  // ── Rozpoznawanie ─────────────────────────────────────────────────────────

  /** Punkty krawędzi każdej ściany stożkowej i torusowej, czyli tam, gdzie mogą być fazy i zaokrąglenia przy walcach. */
  bevels(shape: TopoDS_Shape): { round: boolean; edges: Vec3[][] }[] {
    const { oc, s } = this.k;
    const kinds = oc.GeomAbs_SurfaceType;
    const out: { round: boolean; edges: Vec3[][] }[] = [];
    for (const x of this.k.each(shape, 'FACE')) {
      const type = s.use(new oc.BRepAdaptor_Surface(s.use(oc.TopoDS.Face(x)), true)).GetType();
      if (type !== kinds.GeomAbs_Cone && type !== kinds.GeomAbs_Torus) continue;
      out.push({ round: type === kinds.GeomAbs_Torus, edges: [...this.k.each(x, 'EDGE')].map((y) => s.use(oc.TopoDS.Edge(y))).filter((e) => !oc.BRep_Tool.Degenerated(e)).map((e) => this.sample(e)) });
    }
    return out;
  }

  /**
   * Otwory i gwinty, które nadal są w bryle, zmierzone na niej od nowa: każda operacja mogła walec usunąć, skrócić,
   * sfazować albo zasłonić. Głębokość i długość gwintu liczą się od powierzchni, a pod pogłębieniem walcowym gwint od jego dna.
   */
  survey(shape: TopoDS_Shape, features: readonly Feature[], mesh: Mesh): Feature[] {
    if (!features.length) return [];
    const list = withIds(features);
    const m = new Measured(this, shape);
    const { tol } = m;
    const full = materialOf(mesh);
    const solid = (f: Feature, t: number) => full(walk(f.at, f.dir, t));
    /** Czy na tej głębokości jest jakikolwiek materiał w obrysie otworu? Oś może leżeć na samej krawędzi bryły. */
    const some = (f: Feature, t: number) => { const [u, c] = [across(f.dir), walk(f.at, f.dir, t)]; const w = cross3(f.dir, u); return [0.3, 0.75].some((k) => Array.from({ length: 12 }, (_, i) => ((i + 0.31) / 12) * TAU).some((a) => full(walk(walk(c, u, Math.cos(a) * k * (f.d / 2)), w, Math.sin(a) * k * (f.d / 2))))); };
    const coreOf = (f: Feature) => m.find(f, f.d / 2, 0, Measured.limit(f));
    // Walec, od którego zaczyna się inny otwór, nie jest dalszą ścianą tego.
    const taken = new Set(list.map((f) => coreOf(f)?.i));
    const one = (f: Feature, turned = false): { f: Feature; i: number } | null => {
      const r = f.d / 2;
      const hole = f.kind === 'hole';
      const core = coreOf(f);
      if (!core) return null;
      const { head, reach: _, lead: _l, walls: _w, thread, ...rest } = f;
      const spans = [core, ...(hole ? m.spans(f, r).filter((c) => c.a > core.b - tol && c.a < Measured.limit(f) - tol && c.i !== core.i && !taken.has(c.i)) : [])];
      const last = spans.at(-1)!;
      const bore = head?.kind === 'bore' ? m.find(f, head.d / 2, -tol, head.depth) : undefined;
      const mouth = bore ? m.rim(f, head!.d / 2, bore.a, -1) : m.rim(f, r, core.a, -1, (thread?.d ?? f.d) / 2);
      // Na krzywej albo skośnej powierzchni brzeg otworu nie leży w jednej płaszczyźnie, a głębokość liczy się od powierzchni na osi.
      const edge0 = bore ?? core;
      const top = edge0.a < -tol && m.kept(f, edge0) ? 0 : mouth.end;
      const beyond = last.b + f.d * 0.32;
      // Otwór nieprzelotowy, który kończy się w innym otworze, nadal jest nieprzelotowy i ma swoją głębokość.
      const joined = hole && f.depth !== null && f.depth > last.b - tol && list.some((o) => o !== f && o.kind === 'hole' && within(o, walk(f.at, f.dir, beyond)));
      const open = hole && !joined && !solid(f, beyond) && (f.depth === null || (!m.tip(f, last.b) && !some(f, beyond)));
      // Wejście zasłonięte, a drugi koniec wolny: to otwór wiercony od drugiej strony.
      if (open && !turned && !head && (!thread || thread.length === null) && solid(f, top - f.d * 0.05)) {
        return one({ ...rest, ...(thread && { thread }), at: walk(f.at, f.dir, last.b), dir: walk({ x: 0, y: 0, z: 0 }, f.dir, -1), depth: last.b - core.a }, true);
      }
      const sunk = head?.kind === 'sink' && core.a - top > tol;
      // Gwint kończy się tam, gdzie się kończył; walec mógł się w tym czasie skrócić albo wydłużyć.
      const base = bore ? bore.b : top;
      const end = !thread ? 0 : thread.length === null ? Measured.limit(f) : (head?.kind === 'bore' ? head.depth : 0) + thread.length;
      const cut = thread && end > core.a + tol ? { ...thread, length: end >= last.b - tol ? null : end - base } : undefined;
      // Cienka linia gwintu zaczyna się na fazie dopiero tam, gdzie faza ma średnicę gwintu.
      const lead = cut && hole && !bore ? mouth.at - top : 0;
      const edge = (t: number, way: 1 | -1) => (cut ? m.rim(f, r, t, way, cut.d / 2).at : t) - top;
      return {
        i: core.i,
        f: {
          ...rest, at: walk(f.at, f.dir, top), depth: open ? null : (joined ? f.depth! : last.b) - top,
          ...((open || spans.length > 1) && { reach: edge(core.b, 1) }), ...(spans.length > 1 && { walls: spans.slice(1).map((c) => [edge(c.a, -1), c === last && !open ? c.b - top : edge(c.b, 1)] as const) }),
          ...(lead > tol && { lead }), ...(cut && { thread: cut }),
          ...(bore ? { head: { ...head!, depth: bore.b - top } } : sunk ? { head: { ...head, d: f.d + 2 * (core.a - top), depth: core.a - top } } : {}),
        },
      };
    };
    const used = new Map<number, number>();
    const out: Feature[] = [];
    for (const x of list) {
      const found = one(x);
      if (!found) continue;
      // Ten sam walec opisany dwa razy, na przykład po ponownym wierceniu: zostaje opis z gwintem.
      const old = used.get(found.i);
      if (old === undefined) { used.set(found.i, out.length); out.push(found.f); } else if (found.f.thread && !out[old]!.thread) out[old] = found.f;
    }
    return out;
  }
}

/** Strefy ułożone w schodki bez zakładek; tam, gdzie zachodzą na siebie, wygrywa większy promień. */
function profileOf(zones: readonly Zone[]): Zone[] {
  const at = [...new Set(zones.flatMap((z) => [z.a, z.b]))].sort((a, b) => a - b);
  const out: Zone[] = [];
  for (let i = 1; i < at.length; i++) {
    const [a, b] = [at[i - 1]!, at[i]!];
    if (b - a < 1e-9) continue;
    const r = zones.reduce((m, z) => (z.a <= a && z.b >= b ? Math.max(m, z.r) : m), 0) || out.at(-1)!.r;
    const last = out.at(-1);
    if (last && Math.abs(last.r - r) < 1e-9) last.b = b; else out.push({ a: last ? last.b : a, b, r });
  }
  return out;
}

/** Czy punkt leży w walcu otworu o? */
const within = (o: Feature, p: Vec3): boolean => { const t = dot3(minus(p, o.at), o.dir); return t > -o.d && t < Measured.limit(o) + o.d / 2 && offAxis(o.at, o.dir, p) < Math.max(o.d, (o.head && t < o.head.depth ? o.head.d : 0)) / 2; };

/** Czy to próbki tej samej krawędzi, być może przebieganej w drugą stronę? */
const alike = (a: readonly Vec3[], b: readonly Vec3[], tol: number): boolean => { const near = (p: Vec3, q: Vec3) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) < tol; return near(a[4]!, b[4]!) && ((near(a[0]!, b[0]!) && near(a[8]!, b[8]!)) || (near(a[0]!, b[8]!) && near(a[8]!, b[0]!))); };

/** Czy ściany mają wspólną krawędź? */
const touching = (a: Side, b: Side): boolean => a.edges.some((x) => b.edges.some((y) => x.edge.IsSame(y.edge)));

/** Czy otwór a w całości obejmuje otwór b w tym samym miejscu? */
function covers(a: Feature, b: Feature, tol: number): boolean {
  if (Math.hypot(a.at.x - b.at.x, a.at.y - b.at.y, a.at.z - b.at.z) > tol || dot3(a.dir, b.dir) < 1 - 1e-9 || a.d < b.d - tol) return false;
  if (a.depth !== null && (b.depth === null || a.depth < b.depth - tol)) return false;
  return !b.head || a.d >= b.head.d - tol || (a.head?.kind === 'bore' && a.head.d >= b.head.d - tol && a.head.depth >= b.head.depth - tol) || (a.head?.kind === b.head.kind && a.head.d - a.d >= b.head.d - b.d - tol && a.head.d >= b.head.d - tol);
}

/** Najmniejsza odległość dwóch odcinków. */
function apart(p1: Vec3, q1: Vec3, p2: Vec3, q2: Vec3): number {
  const [d1, d2, r] = [minus(q1, p1), minus(q2, p2), minus(p1, p2)];
  const [a, e, f, c, b] = [dot3(d1, d1), dot3(d2, d2), dot3(d2, r), dot3(d1, r), dot3(d1, d2)];
  const clamp = (x: number) => Math.min(1, Math.max(0, x));
  const den = a * e - b * b;
  let s = den > 1e-12 * a * e ? clamp((b * f - c * e) / den) : 0;
  let t = (b * s + f) / e;
  if (t < 0 || t > 1) { t = clamp(t); s = clamp((b * t - c) / a); }
  const [x, y] = [walk(p1, d1, s), walk(p2, d2, t)];
  return Math.hypot(x.x - y.x, x.y - y.y, x.z - y.z);
}

