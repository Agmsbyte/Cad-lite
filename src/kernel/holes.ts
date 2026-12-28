import type { BRepAdaptor_Surface, TopoDS_Edge, TopoDS_Shape } from 'replicad-opencascadejs';
import { localFeature, withIds } from '../document/features';
import { dot3 } from '../document/looks';
import { girth, inSlot, toOutline } from '../document/pocket';
import type { Feature, Shape } from '../document/types';
import { type Vec3, isSimilarity3 } from '../geometry/mat3d';
import { type Vec, TAU } from '../geometry/vec';
import { type Mesh, materialOf } from './cover';
import type { Runner } from './ops';
import { Bosses, isVoid } from './bosses';
import { Pockets } from './pockets';
import { type Cylinder, type HoleSpec, type HoleSpot, KernelError, type Placed } from './protocol';

const walk = (p: Vec3, d: Vec3, t: number): Vec3 => ({ x: p.x + d.x * t, y: p.y + d.y * t, z: p.z + d.z * t });
/** Rodzaj cechy z jej wymiarów; kieszeń bez podanego kierunku biegnie w dowolnym. */
const shapeOf = (s: HoleSpec, dir: Vec3, u?: Vec3): Pick<Feature, 'kind' | 'slot'> => (s.slot ? { kind: 'pocket', slot: { ...s.slot, u: u ?? across(dir) } } : { kind: 'hole' });
const minus = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const cross3 = (a: Vec3, b: Vec3): Vec3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
/** Dowolny kierunek prostopadły do d. */
export const across = (d: Vec3): Vec3 => { const c = cross3(d, Math.abs(d.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 }); const l = Math.hypot(c.x, c.y, c.z); return { x: c.x / l, y: c.y / l, z: c.z / l }; };
const offAxis = (o: Vec3, d: Vec3, p: Vec3): number => { const c = cross3(minus(p, o), d); return Math.hypot(c.x, c.y, c.z); };
/** Gdzie na krawędzi czytamy punkty; pierwszy i ostatni to jej końce. */
const SAMPLES = [0, 0.13, 0.26, 0.38, 0.5, 0.63, 0.74, 0.87, 1];
/** Na tyle części dzielimy obwód, żeby sprawdzić, czy walec jest pełny. */
const BINS = 72;
const positive = (...sizes: number[]): void => { if (!sizes.every((x) => x > 1e-9)) throw new KernelError('Wymiary muszą być większe od zera'); };

type End = 'bottom' | 'shoulder' | 'open';
/** Kawałek walca otworu wzdłuż osi, licząc od punktu at; i to numer walca w kształcie. */
interface Span { a: number; b: number; i: number }
/** Miejsce w kształcie, które zajmuje otwór: na odcinku a–b sięga promienia r. */
interface Zone { a: number; b: number; r: number }
interface Ruling { readonly p: Vec3; readonly g: Vec3 }
export interface Side { face: TopoDS_Shape; edges: { edge: TopoDS_Edge; pts: Vec3[] }[] }

/** Walce, fazy i krawędzie jednego kształtu, po których rozpoznaje się otwory. */
class Measured {
  readonly tol: number;
  readonly all: (Cylinder & { rims: Vec3[][]; round: boolean })[];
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
  /**
   * Stożek 90° rozszerzający się od walca o promieniu r w miejscu t ku wejściu, który kończy się na krzywej powierzchni, więc jego brzeg
   * nie jest okręgiem. Zwraca krawędzie tego brzegu; null, gdy takiego stożka nie ma.
   */
  flare(f: Feature, r: number, t: number): Vec3[][] | null {
    const { tol } = this;
    const near = Math.max(tol * 3, r * 0.01);
    const lines = this.bevels.flatMap((x) => {
      if (x.round) return [];
      const at = x.edges.map((l) => l.map((p) => ({ t: dot3(minus(p, f.at), f.dir), r: offAxis(f.at, f.dir, p) })));
      const touches = at.some((l) => l.every((q) => Math.abs(q.t - t) < tol * 3 && Math.abs(q.r - r) < tol * 3));
      if (!touches || at.flat().some((q) => Math.abs(q.r - r - (t - q.t)) > near)) return [];
      // Krawędzie wzdłuż tworzącej to szwy, a nie brzeg.
      return x.edges.filter((_, i) => at[i]!.every((q) => q.r > r + near) && Math.max(...at[i]!.map((q) => q.t)) < t - near);
    });
    return lines.length ? lines : null;
  }
  /** Czy otwór zaczyna się w miejscu t = 0 na płaskiej ścianie prostopadłej do osi? */
  flat(f: Feature, c: { i: number; a: number; b: number }): boolean {
    // Brzeg w innym miejscu niż oba końce znaczy, że wiertło po drodze coś zahaczyło.
    const t = this.all[c.i]!.rims.map((l) => l.map((p) => dot3(minus(p, f.at), f.dir)));
    return t.some((l) => l.every((x) => Math.abs(x) < this.tol)) && t.every((l) => l.every((x) => Math.abs(x) < this.tol) || l.every((x) => Math.abs(x - (c.b - c.a)) < this.tol));
  }
  /** Czy za walcem jest jeszcze stożek po czubku wiertła? Wtedy otwór jest nieprzelotowy, nawet gdy sam czubek wyszedł na drugą stronę. */
  tip(f: Feature, t: number): boolean {
    return this.bevels.some((x) => {
      const at = x.edges.flat().map((p) => ({ t: dot3(minus(p, f.at), f.dir), r: offAxis(f.at, f.dir, p) }));
      return !x.round && at.length > 0 && at.every((p) => p.t > t - this.tol && p.r < f.d / 2 + this.tol) && at.some((p) => Math.abs(p.t - t) < this.tol);
    });
  }
  /** Czy dno da się odtworzyć wiertłem: płaskie albo stożek 118–120°. Inne trzeba zostawić takie, jakie jest. */
  plain(f: Feature): boolean {
    if (f.depth === null || f.flat) return true;
    const deep = Math.max(0, ...this.bevels.flatMap((x) => { const at = x.edges.flat().map((p) => ({ t: dot3(minus(p, f.at), f.dir), r: offAxis(f.at, f.dir, p) })); return at.length && at.every((p) => p.t > f.depth! - this.tol && p.r < f.d / 2 + this.tol) ? at.map((p) => p.t - f.depth!) : []; }));
    // Bez stożka i bez płaskiego dna: koniec leży w innym otworze.
    return deep === 0 || Math.abs(deep - f.d / 2 / Math.sqrt(3)) < f.d * 0.02 || Math.abs(deep - f.d / 2 / Math.tan((59 * Math.PI) / 180)) < f.d * 0.02;
  }
  find(f: Feature, r: number, lo: number, hi: number): Span | undefined { return this.spans(f, r).find((c) => c.b > lo + this.tol && c.a < hi - this.tol); }

  /**
   * Czy w miejscu t zaczyna się na osi osobny walec o promieniu r? Wiertło stożkowe na wałku też zostawia nad stożkiem kawałek walca,
   * ale ten kołnierz schodzi miejscami do zera, bo kończy się na krzywej powierzchni.
   */
  private leads(f: Feature, t: number, r: number): boolean {
    const { tol } = this;
    return this.all.some((c) => {
      if (c.inner !== (f.kind === 'hole') || Math.abs(c.r - r) > tol || offAxis(f.at, f.dir, c.a) > tol || offAxis(f.at, f.dir, c.b) > tol) return false;
      if (![c.a, c.b].some((p) => Math.abs(dot3(minus(p, f.at), f.dir) - t) < tol * 3)) return false;
      const far = c.rims.map((l) => l.map((p) => Math.abs(dot3(minus(p, f.at), f.dir) - t))).filter((l) => l.some((x) => x > tol * 3)).flat();
      return !far.length || Math.min(...far) > r * 0.1;
    });
  }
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
      // Stożek, za którym jest szerszy walec, to dno tamtego otworu, a nie faza tego.
      if (this.leads(f, end.t, end.r)) continue;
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
  private readonly pockets = new Pockets(this);
  private readonly bosses = new Bosses(this);
  constructor(readonly k: Runner) {}
  /** Pomiar kształtu do wielokrotnego użycia. */
  measured(shape: TopoDS_Shape): Measured { return new Measured(this, shape); }

  /** Walce kształtu. Połówki tego samego walca liczą się razem. */
  cylinders(shape: TopoDS_Shape, rims = false): (Cylinder & { rims: Vec3[][]; round: boolean })[] {
    const { oc, s } = this.k;
    const out: { o: Vec3; d: Vec3; r: number; inner: boolean; v0: number; v1: number; rims: Vec3[][]; turn: Set<number> }[] = [];
    const tol = Math.max(this.k.detail(shape).size * 1e-6, 1e-7);
    for (const x of this.k.each(shape, 'FACE')) {
      const cyl = this.roundOf(x, tol);
      if (!cyl) continue;
      const { o, d, r, inner, v0, v1 } = cyl;
      // Krawędzie wzdłuż osi to szwy i boki, a nie brzeg.
      const lines = !rims ? [] : [...this.k.each(x, 'EDGE')].map((e) => s.use(oc.TopoDS.Edge(e))).filter((e) => !oc.BRep_Tool.Degenerated(e)).map((e) => this.sample(e)).filter((l) => { const e = minus(l.at(-1)!, l[0]!); return Math.hypot(...Object.values(cross3(e, d))) > tol || Math.hypot(e.x, e.y, e.z) < tol; });
      // Które kawałki obwodu zajmuje ta ściana. Rowek i zaokrąglone naroże też są walcami, ale niepełnymi.
      const turn = (axis: Vec3): number[] => {
        if (!rims) return [];
        const e = across(axis);
        const g = cross3(axis, e);
        return cyl.around().map((q) => Math.floor(((Math.atan2(dot3(q, g), dot3(q, e)) / TAU + 1) % 1) * BINS) % BINS);
      };
      const same = out.find((c) => {
        if (c.inner !== inner || Math.abs(c.r - r) > tol || Math.abs(dot3(c.d, d)) < 1 - 1e-9 || offAxis(c.o, c.d, o) > tol) return false;
        const [t0, t1] = [v0, v1].map((v) => dot3(minus(walk(o, d, v), c.o), c.d)).sort((a, b) => a - b) as [number, number];
        return t0 <= c.v1 + tol && t1 >= c.v0 - tol;
      });
      if (!same) { out.push({ o, d, r, inner, v0: Math.min(v0, v1), v1: Math.max(v0, v1), rims: lines, turn: new Set(turn(d)) }); continue; }
      const t = [v0, v1].map((v) => dot3(minus(walk(o, d, v), same.o), same.d));
      same.v0 = Math.min(same.v0, ...t); same.v1 = Math.max(same.v1, ...t);
      for (const b of turn(same.d)) same.turn.add(b);
      // Krawędź między dwiema częściami tego samego walca nie jest jego brzegiem.
      for (const l of lines) { const i = same.rims.findIndex((m) => alike(m, l, tol * 10)); if (i < 0) same.rims.push(l); else same.rims.splice(i, 1); }
    }
    return out.map((c) => ({ a: walk(c.o, c.d, c.v0), b: walk(c.o, c.d, c.v1), r: c.r, inner: c.inner, rims: c.rims, round: c.turn.size >= BINS - 2 }));
  }

  /**
   * Walec, na którym leży ściana, z zakresem wzdłuż osi; null, gdy to inna powierzchnia. Część programów zapisuje w STEP walce
   * jako powierzchnie B-spline albo wyciągnięcia, więc te sprawdzamy po punktach i normalnych. around to kierunki od osi do ściany.
   */
  roundOf(x: TopoDS_Shape, tol: number): { o: Vec3; d: Vec3; r: number; inner: boolean; v0: number; v1: number; around: () => Vec3[] } | null {
    const { oc, s } = this.k;
    const face = s.use(oc.TopoDS.Face(x));
    const f = s.use(new oc.BRepAdaptor_Surface(face, true));
    const kinds = oc.GeomAbs_SurfaceType;
    const type = f.GetType();
    const flipped = face.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED;
    const [u0, u1, v0, v1] = [f.FirstUParameter(), f.LastUParameter(), f.FirstVParameter(), f.LastVParameter()];
    if (type === kinds.GeomAbs_Cylinder) {
      const cyl = s.use(f.Cylinder());
      const axis = s.use(cyl.Axis());
      const [p, q] = [s.use(axis.Location()), s.use(axis.Direction())];
      return {
        o: { x: p.X(), y: p.Y(), z: p.Z() }, d: { x: q.X(), y: q.Y(), z: q.Z() }, r: cyl.Radius(), inner: flipped === cyl.Direct(), v0, v1,
        around: () => {
          const [e, g] = [s.use(s.use(cyl.XAxis()).Direction()), s.use(s.use(cyl.YAxis()).Direction())];
          const n = Math.max(2, Math.ceil(((u1 - u0) / TAU) * BINS * 2));
          return Array.from({ length: n }, (_, i) => { const u = u0 + ((u1 - u0) * (i + 0.5)) / n; return { x: e.X() * Math.cos(u) + g.X() * Math.sin(u), y: e.Y() * Math.cos(u) + g.Y() * Math.sin(u), z: e.Z() * Math.cos(u) + g.Z() * Math.sin(u) }; });
        },
      };
    }
    if (type === kinds.GeomAbs_Plane || type === kinds.GeomAbs_Cone || type === kinds.GeomAbs_Sphere || type === kinds.GeomAbs_Torus || ![u0, u1, v0, v1].every((n) => Math.abs(n) < 1e9)) return null;
    const point = (u: number, v: number): Vec3 => { const q = s.use(f.Value(u, v)); return { x: q.X(), y: q.Y(), z: q.Z() }; };
    const [q, a, b] = [this.k.point(0, 0, 0), s.use(new oc.gp_Vec(0, 0, 0)), s.use(new oc.gp_Vec(0, 0, 0))];
    const probes: { p: Vec3; n: Vec3 }[] = [];
    for (const i of [0.1, 0.37, 0.63, 0.9]) for (const j of [0.13, 0.5, 0.87]) {
      f.D1(u0 + (u1 - u0) * i, v0 + (v1 - v0) * j, q, a, b);
      const n = cross3({ x: a.X(), y: a.Y(), z: a.Z() }, { x: b.X(), y: b.Y(), z: b.Z() });
      const l = Math.hypot(n.x, n.y, n.z);
      if (!(l > 1e-12)) return null;
      probes.push({ p: { x: q.X(), y: q.Y(), z: q.Z() }, n: { x: n.x / l, y: n.y / l, z: n.z / l } });
    }
    // Wszystkie normalne walca są prostopadłe do osi, a cofnięte o promień trafiają w nią.
    const first = probes[0]!;
    const other = probes.reduce((m, y) => (Math.abs(dot3(y.n, first.n)) < Math.abs(dot3(m.n, first.n)) ? y : m));
    const c = cross3(first.n, other.n);
    const bend = Math.hypot(c.x, c.y, c.z);
    if (bend < 0.02) return null;
    const d = { x: c.x / bend, y: c.y / bend, z: c.z / bend };
    if (probes.some((y) => Math.abs(dot3(y.n, d)) > 1e-5)) return null;
    const dn = minus(first.n, other.n);
    const R = dot3(minus(first.p, other.p), dn) / dot3(dn, dn);
    const o = walk(first.p, first.n, -R);
    if (probes.some((y) => Math.abs(offAxis(o, d, y.p) - Math.abs(R)) > tol * 3 || Math.hypot(...Object.values(cross3(minus(walk(y.p, y.n, -R), o), d))) > tol * 10)) return null;
    const t = [...this.k.each(x, 'EDGE')].map((e) => s.use(oc.TopoDS.Edge(e))).filter((e) => !oc.BRep_Tool.Degenerated(e)).flatMap((e) => this.sample(e, 32).map((y) => dot3(minus(y, o), d)));
    return {
      o, d, r: Math.abs(R), inner: R > 0 === flipped, v0: Math.min(...t), v1: Math.max(...t),
      around: () => Array.from({ length: 48 * 3 }, (_, i) => { const y = point(u0 + ((u1 - u0) * ((i % 48) + 0.5)) / 48, v0 + ((v1 - v0) * (Math.floor(i / 48) + 0.5)) / 3); return minus(y, walk(o, d, dot3(minus(y, o), d))); })
        .concat(Array.from({ length: 48 * 3 }, (_, i) => { const y = point(u0 + ((u1 - u0) * (Math.floor(i / 48) + 0.5)) / 3, v0 + ((v1 - v0) * ((i % 48) + 0.5)) / 48); return minus(y, walk(o, d, dot3(minus(y, o), d))); })),
    };
  }

  /** Kawałki każdego z odcinków leżące w materiale, jako odległości od jego początku. Jedna operacja na wszystkie. */
  inside(shape: TopoDS_Shape, lines: readonly { p: Vec3; q: Vec3 }[]): [number, number][][] {
    const { k } = this;
    const { oc, s } = k;
    const out = lines.map((): [number, number][] => []);
    const op = s.use(new oc.BRepAlgoAPI_Common());
    op.SetArguments(k.list(lines.map(({ p, q }) => s.use(s.use(new oc.BRepBuilderAPI_MakeEdge(k.point(p.x, p.y, p.z), k.point(q.x, q.y, q.z))).Edge()))));
    op.SetTools(k.list([shape]));
    op.Build(k.progress());
    if (!op.IsDone()) return out;
    const longs = lines.map(({ p, q }) => { const d = minus(q, p); return Math.hypot(d.x, d.y, d.z); });
    const dirs = lines.map(({ p, q }, i) => { const d = minus(q, p); const l = longs[i]!; return { x: d.x / l, y: d.y / l, z: d.z / l }; });
    // Dwa odcinki mogą leżeć na jednej prostej, więc liczy się też odległość wzdłuż niej.
    const off = (q: Vec3, i: number) => { const t = dot3(minus(q, lines[i]!.p), dirs[i]!); return offAxis(lines[i]!.p, dirs[i]!, q) + Math.max(0, -t, t - longs[i]!); };
    for (const x of k.each(s.use(op.Shape()), 'EDGE')) {
      const c = s.use(new oc.BRepAdaptor_Curve(s.use(oc.TopoDS.Edge(x))));
      const [a, b] = [c.FirstParameter(), c.LastParameter()].map((t) => { const q = s.use(c.Value(t)); return { x: q.X(), y: q.Y(), z: q.Z() }; }) as [Vec3, Vec3];
      let [best, gap] = [0, Infinity];
      lines.forEach((_, i) => { const g = off(a, i) + off(b, i); if (g < gap) [best, gap] = [i, g]; });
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
    const shape = k.uncrooked(k.load(a.brep));
    const known = withIds(a.features ?? []);
    const isBoss = (id: number | undefined) => known.some((f) => f.id === id && f.kind === 'boss');
    if (spec?.boss || drop.some(isBoss)) {
      // Otwory zasypuje się przed nadlewami, żeby nadlew zszedł w całości.
      const [bosses, voids] = [drop.filter(isBoss), drop.filter((id) => !isBoss(id))];
      const first = voids.length || !spec?.boss ? (voids.length || spec ? this.drill(a, spec?.boss ? undefined : spec, spec?.boss ? [] : spots, voids) : null) : null;
      return this.bosses.raise(first ? { brep: first.brep!, m: a.m, ...(first.features && { features: first.features }), ...(a.hollow && { hollow: a.hollow }) } : a, spec?.boss ? spec : undefined, spec?.boss ? spots : [], bosses);
    }
    const old = (id: number): Feature => { const f = known.find((x) => x.id === id && isVoid(x)); if (!f) throw new KernelError('Tego otworu nie ma już w bryle. Wskaż go jeszcze raz'); return f; };
    // Kształt zostaje w swoim układzie, więc przeliczamy do niego i miejsca, i wielkości.
    const next = spots.map(({ p, dir, id, u, tie }) => ({ f: localFeature({ ...spec!, at: p, dir, ...shapeOf(spec!, dir, u), ...tie } as Feature, a.m), was: id === undefined ? null : old(id) }));
    if (spec?.slot) for (const { f } of next) Pockets.check(f);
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
    /** Otwór zmieniany w tym samym miejscu zaczyna się tam, gdzie był. */
    const still = next.map(({ f, was }) => !!was && offAxis(was.at, was.dir, f.at) < tol);
    // Oś każdego otworu, a przy zmienianych jeszcze cztery linie przy ścianie: na osi może już być węższy otwór.
    const lines = next.flatMap(({ f }, i) => {
      const p = walk(f.at, f.dir, dot3(minus(mid, f.at), f.dir) - far);
      const u = f.slot?.u ?? across(f.dir);
      const w = cross3(f.dir, u);
      const R = (f.slot?.loops ? -toOutline(f, 0, 0) : Math.max(Math.min(f.d, f.slot?.length ?? Infinity), f.head?.d ?? 0) / 2) * 0.97;
      return [p, ...(still[i] ? [walk(p, u, R), walk(p, u, -R), walk(p, w, R), walk(p, w, -R)] : [])].map((q) => ({ p: q, q: walk(q, f.dir, far * 2), i }));
    });
    const walls: { axis: [number, number][]; all: [number, number][] }[] = next.map(() => ({ axis: [], all: [] }));
    if (lines.length) this.inside(body, lines).forEach((l, n) => { const w = walls[lines[n]!.i]!; if (n === 0 || lines[n - 1]!.i !== lines[n]!.i) w.axis = l; w.all.push(...l); });
    const made = next.map(({ f, was }, i): { f: Feature; up: number; end: number } => {
      const id = was ? { id: was.id! } : {};
      if (was && grown.has(was)) return { f: { ...f, ...id, at: was.at }, up: f.d, end: f.depth ?? far * 2 };
      const from = walk(f.at, f.dir, dot3(minus(mid, f.at), f.dir) - far);
      const here = dot3(minus(f.at, from), f.dir);
      const { axis, all } = walls[i]!;
      if (was && still[i]) {
        const above = all.filter((w) => w[1] < here - tol).map((w) => w[1]);
        // Otwór, który przechodził tylko przez pierwszą ścianę, nie rusza następnych.
        const mine = all.filter((w) => w[1] > here + tol && w[0] - here < Measured.limit(was) - tol);
        const last = Math.max(here, ...mine.map((w) => w[1]));
        const after = all.filter((w) => w[0] > last + tol).map((w) => w[0]);
        const up = above.length ? (here - Math.max(...above)) / 2 : far;
        return { f: { ...f, ...id, at: was === f ? was.at : f.at }, up, end: f.depth ?? last - here + (after.length ? (Math.min(...after) - last) / 2 : far * 0.1 + f.d) };
      }
      if (!axis.length) throw new KernelError('W tym miejscu nie ma materiału. Wskaż środek otworu na bryle');
      // Nowy otwór zaczyna się od zewnątrz, a przesuwany na powierzchni najbliższej tej, na której był.
      const n = was ? axis.reduce((best, w, j) => (Math.abs(w[0] - here) < Math.abs(axis[best]![0] - here) - tol ? j : best), 0) : 0;
      const start = axis[n]![0];
      return { f: { ...f, ...id, at: walk(from, f.dir, start) }, up: n ? (start - axis[n - 1]![1]) / 2 : far, end: f.depth ?? (f.slot?.loops ? far * 2 : axis.at(-1)![1] - start + far * 0.1 + f.d) };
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

  middle(shape: TopoDS_Shape): [Vec3, number] {
    const { oc, s } = this.k;
    const box = s.use(new oc.Bnd_Box());
    oc.BRepBndLib.Add(shape, box, false);
    const [lo, hi] = [s.use(box.CornerMin()), s.use(box.CornerMax())];
    return [{ x: (lo.X() + hi.X()) / 2, y: (lo.Y() + hi.Y()) / 2, z: (lo.Z() + hi.Z()) / 2 }, Math.hypot(hi.X() - lo.X(), hi.Y() - lo.Y(), hi.Z() - lo.Z())];
  }

  cut(shape: TopoDS_Shape, tools: readonly TopoDS_Shape[], op: 'BRepAlgoAPI_Cut' | 'BRepAlgoAPI_Common' | 'BRepAlgoAPI_Fuse' = 'BRepAlgoAPI_Cut'): TopoDS_Shape {
    if (!tools.length) return shape;
    return this.k.combined(op.slice('BRepAlgoAPI_'.length) as 'Cut' | 'Common' | 'Fuse', [shape], tools, 'Nie udało się wywiercić otworu. Zmień jego miejsce albo wymiary');
  }

  /** Bryła obrotowa wokół osi otworu. pts to połowa przekroju: x to promień, y odległość od wejścia w głąb. */
  private turned(f: Pick<Feature, 'at' | 'dir'>, pts: readonly Vec[]): TopoDS_Shape {
    const { k } = this;
    const { oc, s } = k;
    const axis = s.use(new oc.gp_Ax1(k.point(0, 0, 0), s.use(new oc.gp_Dir(0, 1, 0))));
    const tool = s.use(s.use(new oc.BRepPrimAPI_MakeRevol(k.face({ outer: { closed: true, pts }, holes: [] }), axis, TAU, false)).Shape());
    const u = across(f.dir);
    const w = cross3(u, f.dir);
    return k.moved(tool, [u.x, u.y, u.z, f.dir.x, f.dir.y, f.dir.z, w.x, w.y, w.z, f.at.x, f.at.y, f.at.z]);
  }

  /** Wiertło otworu, wystające o up nad wejście. Czubek ma 120°, tak jak rysuje się go według normy. */
  cutter(f: Feature, up: number, end: number): TopoDS_Shape {
    if (f.slot) return this.pockets.tool(f, up, end);
    const r = f.d / 2;
    const { head } = f;
    const top = head ? head.d / 2 : r;
    const pts: Vec[] = [{ x: 0, y: -up }, { x: top, y: -up }];
    if (head?.kind === 'bore') pts.push({ x: top, y: head.depth }, { x: r, y: head.depth });
    if (head?.kind === 'sink') pts.push({ x: top, y: 0 }, { x: r, y: top - r });
    pts.push({ x: r, y: end }, { x: 0, y: f.depth === null || f.flat ? end : end + r / Math.sqrt(3) });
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
  fill(shape: TopoDS_Shape, holes: readonly Feature[], rest: readonly Feature[], spare: (f: Feature) => boolean): { body: TopoDS_Shape; again: Feature[] } {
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
      const free = rest.filter(isVoid).map((f) => ({ f, ...this.voidOf(sides, m, f) }));
      for (let found = true; found;) {
        found = false;
        for (const x of free) if (!again.includes(x.f) && x.faces.some((a) => group.some((b) => touching(a, b)))) { again.push(x.f); group.push(...x.faces.filter((a) => !group.includes(a))); found = true; }
      }
      // Fazy i nietypowe dno nie są zapisane w otworze, więc takiego otworu nie wolno wiercić od nowa.
      const together = () => (again.length && free.every((x) => !again.includes(x.f) || (!x.beveled && m.plain(x.f))) ? this.unwrap(shape, group) : null);
      // Zaślepka na dnie kieszeni zamknęłaby otwór, który przez nią szedł.
      const lidded = () => (holes.some((f) => f.kind === 'pocket') ? null : this.unwrap(shape, own.flat(), { lids: true }));
      // Otwór na wylot, który kończył się w usuwanym, ma dalej iść na wylot; nieprzelotowy zostaje i dostaje płaską zaślepkę.
      for (const [make, redo] of again.some((f) => f.depth === null) ? ([[together, again], [lidded, []]] as const) : ([[lidded, []], [together, again]] as const)) {
        const body = make();
        if (body) return { body, again: [...redo] };
      }
    }
    let body = shape;
    holes.forEach((f, i) => {
      const [now, on] = i ? [this.sides(body), new Measured(this, body)] : [sides, m];
      const hole = this.voidOf(now, on, f);
      const others = [...holes.slice(i + 1), ...rest].filter(isVoid);
      const next = !hole.faces.length ? null
        : f.kind === 'pocket' ? this.unwrap(body, hole.faces) ?? attempt(() => this.pockets.wedge(body, now, f, hole.faces, others.filter((o) => this.meets(f, o)), others.flatMap((o) => this.voidOf(now, on, o).faces), this.middle(body)[1], on.tol))
          : this.unwrap(body, hole.faces, { lids: true }) ?? attempt(() => this.plug(body, now, on, f, hole, others));
      if (next) body = next;
      else if (!spare(f)) throw new KernelError(f.kind === 'pocket' ? 'Tej kieszeni nie da się usunąć, bo jej ściana przechodzi w inny kształt bryły. Zakryj ją bryłą i połącz je komendą SUMA' : 'Tego otworu nie da się zasypać, bo jego ściana przechodzi w inny kształt bryły. Zakryj go bryłą i połącz je komendą SUMA');
    });
    return { body, again: [] };
  }

  /** Czy otwory są tak blisko siebie, że jeden mógł naruszyć drugi? */
  private meets(f: Feature, o: Feature): boolean {
    const end = (x: Feature) => walk(x.at, x.dir, Math.min(Measured.limit(x), 1e6) + girth(x) / 2);
    return apart(f.at, end(f), o.at, end(o)) < (girth(f) + girth(o)) * 0.55;
  }
  touching(a: Side, b: Side): boolean { return touching(a, b); }
  /** Bryła bez podanych żeber; null, gdy któregoś nie da się zdjąć. */
  withoutRibs(shape: TopoDS_Shape, known: readonly Feature[], ribs: readonly Feature[]): TopoDS_Shape | null { return attempt(() => this.bosses.without(shape, known, ribs)); }
  /** Graniastosłup i ściany cechy opisanej obrysem: kieszeń i nadlew różnią się tylko stroną, po której jest materiał. */
  pocketTool(f: Feature, up: number, end: number): TopoDS_Shape { return this.pockets.tool(f, up, end); }
  pocketFaces(sides: readonly Side[], f: Feature, tol: number): Side[] { return this.pockets.faces(sides, f, tol); }
  /** Ściany nadlewu albo żebra. */
  bossFaces(sides: readonly Side[], f: Feature, tol: number): Side[] { return this.bosses.faces(sides, f, tol); }
  /** Ściany podanych otworów i kieszeni. */
  facesOf(shape: TopoDS_Shape, sides: readonly Side[], voids: readonly Feature[]): Side[] {
    if (!voids.length) return [];
    const m = new Measured(this, shape);
    return voids.flatMap((o) => this.voidOf(sides, m, o).faces);
  }
  /** Czy materiał ściany leży w bryle, którą daje beyond: przed płaszczyzną albo wewnątrz walca? */
  holds(x: TopoDS_Shape): boolean {
    const { oc, s } = this.k;
    const cylinder = this.roundOf(x, 1e-6);
    if (cylinder) return !cylinder.inner;
    const face = s.use(oc.TopoDS.Face(x));
    const surface = s.use(new oc.BRepAdaptor_Surface(face, true));
    if (surface.GetType() === oc.GeomAbs_SurfaceType.GeomAbs_Cone) {
      const { at, dir } = this.coneOf(surface);
      const { pos, idx } = this.k.triangles(x);
      const [a, b, c] = [0, 1, 2].map((i) => ({ x: pos[idx[i]! * 3]!, y: pos[idx[i]! * 3 + 1]!, z: pos[idx[i]! * 3 + 2]! })) as [Vec3, Vec3, Vec3];
      const p = minus(a, at);
      return dot3(cross3(minus(b, a), minus(c, a)), minus(p, walk({ x: 0, y: 0, z: 0 }, dir, dot3(p, dir)))) > 0;
    }
    if (surface.GetType() !== oc.GeomAbs_SurfaceType.GeomAbs_Plane) return true;
    const plane = s.use(surface.Plane());
    const [a, b, n] = [s.use(plane.XAxis()), s.use(plane.YAxis()), s.use(plane.Axis())].map((q) => { const d = s.use(q.Direction()); return { x: d.X(), y: d.Y(), z: d.Z() }; }) as [Vec3, Vec3, Vec3];
    const out = (dot3(cross3(a, b), n) > 0 ? 1 : -1) * (face.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED ? -1 : 1);
    return out < 0;
  }

  /** Ściany kształtu z punktami na krawędziach. */
  sides(shape: TopoDS_Shape): Side[] {
    const { oc, s } = this.k;
    return [...this.k.each(shape, 'FACE')].map((face) => ({
      face,
      edges: [...this.k.each(face, 'EDGE')].flatMap((x) => {
        const edge = s.use(oc.TopoDS.Edge(x));
        return oc.BRep_Tool.Degenerated(edge) ? [] : [{ edge, pts: this.sample(edge) }];
      }),
    }));
  }
  sample(edge: TopoDS_Edge, n = 0): Vec3[] {
    const { oc, s } = this.k;
    const c = s.use(new oc.BRepAdaptor_Curve(edge));
    const [a, b] = [c.FirstParameter(), c.LastParameter()];
    return (n ? Array.from({ length: n + 1 }, (_, i) => i / n) : SAMPLES).map((k) => { const q = s.use(c.Value(a + (b - a) * k)); return { x: q.X(), y: q.Y(), z: q.Z() }; });
  }

  /** Ściany, z których zbudowany jest otwór: walec, pogłębienie, dno, fazy. */
  private voidOf(sides: readonly Side[], m: Measured, f: Feature): { faces: Side[]; zones: Zone[]; beveled: boolean } {
    if (f.kind === 'pocket') return { faces: this.pockets.faces(sides, f, m.tol), zones: [], beveled: false };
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
    const flared = head?.kind === 'sink' && mouth.end > first.a - tol && !!m.flare(f, r, first.a);
    if (bore || flared || mouth.end < first.a - tol) zones.push({ a: flared ? 0 : mouth.end, b: first.a, r: Math.max(r, mouth.r, bore || flared ? head!.d / 2 : 0) });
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
    // Krawędzie w obcych plikach bywają mniej dokładne niż powierzchnie.
    const loose = Math.max(tol, r * 0.01);
    const fits = (p: Vec3) => { const [t, x] = [dot3(minus(p, f.at), f.dir), offAxis(f.at, f.dir, p)]; return zones.some((z) => t > z.a - loose && t < z.b + loose && x < z.r + loose); };
    return { faces: sides.filter((x) => x.edges.length && x.edges.every((e) => e.pts.every(fits))), zones, beveled };
  }

  /** Zdejmuje ściany razem z całymi pętlami, które zostawiły na sąsiadach; null, gdy ich brzeg nie jest osobną pętlą. patch: ściany to łatki, więc materiału nie przybywa. lids: okrągłe brzegi na walcach i stożkach wolno zaślepić. */
  unwrap(shape: TopoDS_Shape, faces: readonly Side[], how: { patch?: boolean; lids?: boolean } = {}): TopoDS_Shape | null {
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
          const loops = [...k.each(flat, 'WIRE')].map((w) => { const edges = [...k.each(w, 'EDGE')]; return { w, edges, n: edges.filter((e) => rims.some((q) => q.IsSame(e))).length, of: edges.length }; });
          if (loops.every((l) => !l.n)) { build.Add(shell, face); continue; }
          // Otwór wychodzi w koniec innego walca albo stożka: tam zostaje okrągła dziura do zaślepienia.
          if (!how.lids && loops.some((l) => l.n && l.n < l.of)) return null;
          const lids = loops.filter((l) => l.n && l.n < l.of).map((l) => this.lid(face, l.edges.filter((e) => rims.some((q) => q.IsSame(e))), faces));
          if (lids.some((l) => !l)) return null;
          if (lids.length) { build.Add(shell, face); for (const l of lids) build.Add(shell, l!); if (loops.some((l) => l.n === l.of)) return null; continue; }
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
    return solids.length && k.isValid(out) && (how.patch || k.volume(out) > k.volume(shape)) ? out : null;
  }

  /** Płaskie koło zamykające okrągły brzeg na ścianie walca albo stożka; null, gdy brzeg nie jest całym okręgiem. */
  private lid(face: TopoDS_Shape, ring: readonly TopoDS_Shape[], gone: readonly Side[]): TopoDS_Shape | null {
    const { k } = this;
    const { oc, s } = k;
    const type = s.use(new oc.BRepAdaptor_Surface(s.use(oc.TopoDS.Face(face)), true)).GetType();
    if (type === oc.GeomAbs_SurfaceType.GeomAbs_Plane || type === oc.GeomAbs_SurfaceType.GeomAbs_Sphere || type === oc.GeomAbs_SurfaceType.GeomAbs_Torus) return null;
    const lines = ring.map((e) => this.sample(s.use(oc.TopoDS.Edge(e))));
    const pts = lines.flat();
    const [a, b, c] = [pts[0]!, pts[3]!, pts[6]!];
    const n = cross3(minus(b, a), minus(c, a));
    const l = Math.hypot(n.x, n.y, n.z);
    if (!(l > 0)) return null;
    const dir = { x: n.x / l, y: n.y / l, z: n.z / l };
    // Środek okręgu przez trzy punkty.
    const [u, v] = [minus(b, a), minus(c, a)];
    const w = cross3(n, u);
    const g = cross3(v, n);
    const o = walk(walk(a, g, dot3(u, u) / (2 * l * l)), w, dot3(v, v) / (2 * l * l));
    const r = Math.hypot(a.x - o.x, a.y - o.y, a.z - o.z);
    if (pts.some((p) => Math.abs(dot3(minus(p, o), dir)) > r * 1e-4 || Math.abs(Math.hypot(p.x - o.x, p.y - o.y, p.z - o.z) - r) > r * 1e-4)) return null;
    // Cały okrąg: długości łuków sumują się do obwodu.
    if (Math.abs(lines.reduce((sum, q) => sum + q.slice(1).reduce((t, p, i) => t + 2 * r * Math.asin(Math.min(1, Math.hypot(p.x - q[i]!.x, p.y - q[i]!.y, p.z - q[i]!.z) / (2 * r))), 0), 0) - TAU * r) > r * 0.01) return null;
    // Materiał jest po stronie usuniętego otworu, więc koło patrzy w przeciwną.
    const near = gone.filter((x) => x.edges.some((e) => ring.some((q) => q.IsSame(e.edge)))).flatMap((x) => x.edges.flatMap((e) => e.pts));
    const side = near.reduce((sum, p) => sum + dot3(minus(p, o), dir), 0);
    const out = side > 0 ? { x: -dir.x, y: -dir.y, z: -dir.z } : dir;
    const wire = s.use(new oc.BRepBuilderAPI_MakeWire());
    for (const e of ring) wire.Add(s.use(oc.TopoDS.Edge(e)));
    if (!wire.IsDone()) return null;
    const plane = s.use(new oc.gp_Pln(k.point(o.x, o.y, o.z), s.use(new oc.gp_Dir(out.x, out.y, out.z))));
    const make = s.use(new oc.BRepBuilderAPI_MakeFace(plane, s.use(wire.Wire()), true));
    return make.IsDone() ? s.use(make.Face()) : null;
  }

  /**
   * Druga droga: korek przycięty do powierzchni, przy których otwór się kończy, i dołączony do bryły.
   * Potrzebna, gdy brzeg otworu trafia w szew walca albo w krawędź bryły.
   */
  private plug(shape: TopoDS_Shape, sides: readonly Side[], m: Measured, f: Feature, hole: { faces: Side[]; zones: Zone[] }, others: readonly Feature[]): TopoDS_Shape | null {
    // Korek przycięty tą samą powierzchnią, na której otwór się kończył, zlewa się z nią bez śladu. Szew tej powierzchni czasem
    // przeszkadza i wtedy pomaga pomocniczy walec ze szwem po drugiej stronie, choć zdarza się, że zostawia po sobie łatkę.
    let best: { body: TopoDS_Shape; faces: number } | null = null;
    for (const own of [true, false]) {
      const body = attempt(() => this.plugged(shape, sides, m, f, hole, others, own));
      if (!body) continue;
      if (!this.k.patched(body)) return body;
      const faces = [...this.k.each(body, 'FACE')].length;
      if (!best || faces < best.faces) best = { body, faces };
    }
    return best?.body ?? null;
  }
  private plugged(shape: TopoDS_Shape, sides: readonly Side[], m: Measured, f: Feature, hole: { faces: Side[]; zones: Zone[] }, others: readonly Feature[], own: boolean): TopoDS_Shape | null {
    const { k } = this;
    const { tol } = m;
    const r = f.d / 2;
    const [, size] = this.middle(shape);
    const depthOf = (x: Feature) => Measured.limit(x) + x.d;
    const near = others.filter((o) => {
      const [p, q] = [{ a: f.at, b: walk(f.at, f.dir, depthOf(f)) }, { a: o.at, b: walk(o.at, o.dir, depthOf(o)) }];
      return apart(p.a, p.b, q.a, q.b) < (Math.max(f.d, f.head?.d ?? 0) + (o.kind === 'pocket' ? girth(o) : Math.max(o.d, o.head?.d ?? 0))) * 0.55;
    });
    // Sąsiad, który zaczynał się w tym otworze albo ściął coś nad swoim wejściem, zostaje otwarty na zewnątrz.
    const above = (o: Feature) => (o.kind === 'pocket' || within(f, walk(o.at, o.dir, -o.d * 0.05)) || m.spans(o, (o.head?.d ?? o.d) / 2).some((c) => c.a < -tol && c.a < Measured.limit(o)) ? size : o.d * 0.1);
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
        const wall = own ? this.extended(x.face, f, size) : this.beyond(x.face, f, size);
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
    if (patches.some((x) => !ends.has(this.beyond(x.face, f, size, own)?.key ?? ''))) return null;
    // Łatkę, której brzeg jest osobną pętlą, można zdjąć; inna zostaje i nic nie psuje, bo leży dokładnie na powierzchni.
    const out = patches.reduce((x, y) => this.unwrap(x, [y], { patch: true }) ?? x, joined);
    const count = (x: TopoDS_Shape) => this.solids(x).length;
    return k.isValid(out) && count(out) <= count(shape) && k.volume(out) > k.volume(shape) ? out : null;
  }

  solids(shape: TopoDS_Shape): TopoDS_Shape[] { return shape.IsNull() ? [] : [...this.k.each(shape, 'SOLID')]; }

  private ballOf(surface: BRepAdaptor_Surface): { c: Vec3; r: number } {
    const { oc, s } = this.k;
    const [q, a, b] = [this.k.point(0, 0, 0), s.use(new oc.gp_Vec(0, 0, 0)), s.use(new oc.gp_Vec(0, 0, 0))];
    const [u0, u1, v0, v1] = [surface.FirstUParameter(), surface.LastUParameter(), surface.FirstVParameter(), surface.LastVParameter()];
    // Dwie normalne przecinają się w środku.
    const [m, n] = ([[0.3, 0.35], [0.6, 0.65]] as const).map(([i, j]) => {
      surface.D1(u0 + (u1 - u0) * i, v0 + (v1 - v0) * j, q, a, b);
      const d = cross3({ x: a.X(), y: a.Y(), z: a.Z() }, { x: b.X(), y: b.Y(), z: b.Z() });
      const l = Math.hypot(d.x, d.y, d.z);
      return { p: { x: q.X(), y: q.Y(), z: q.Z() }, n: { x: d.x / l, y: d.y / l, z: d.z / l } };
    }) as [{ p: Vec3; n: Vec3 }, { p: Vec3; n: Vec3 }];
    const dn = minus(m.n, n.n);
    const r = dot3(minus(m.p, n.p), dn) / dot3(dn, dn);
    return { c: walk(m.p, m.n, -r), r: Math.abs(r) };
  }
  private planeOf(surface: BRepAdaptor_Surface): { o: Vec3; d: Vec3 } {
    const { s } = this.k;
    const axis = s.use(s.use(surface.Plane()).Axis());
    const [q, d] = [s.use(axis.Location()), s.use(axis.Direction())];
    return { o: { x: q.X(), y: q.Y(), z: q.Z() }, d: { x: d.X(), y: d.Y(), z: d.Z() } };
  }

  /** Stożek: wierzchołek, kierunek od niego w stronę szerszego końca i połowa kąta; v to parametr wierzchołka, a way strona, po której leży ściana. */
  private coneOf(f: BRepAdaptor_Surface): { at: Vec3; dir: Vec3; half: number; v: number; way: number } {
    const { oc, s } = this.k;
    const [u0, u1, v0, v1] = [f.FirstUParameter(), f.LastUParameter(), f.FirstVParameter(), f.LastVParameter()];
    const [q, a, b] = [this.k.point(0, 0, 0), s.use(new oc.gp_Vec(0, 0, 0)), s.use(new oc.gp_Vec(0, 0, 0))];
    // Tworzące schodzą się w wierzchołku, a końce ich kierunków leżą na okręgu prostopadłym do osi.
    const [x, y, z] = [0.1, 0.4, 0.75].map((i) => { f.D1(u0 + (u1 - u0) * i, (v0 + v1) / 2, q, a, b); const l = Math.hypot(b.X(), b.Y(), b.Z()); return { p: { x: q.X(), y: q.Y(), z: q.Z() }, g: { x: b.X() / l, y: b.Y() / l, z: b.Z() / l } }; }) as [Ruling, Ruling, Ruling];
    const long = dot3(minus(x.p, y.p), minus(x.g, y.g)) / dot3(minus(x.g, y.g), minus(x.g, y.g));
    const n = cross3(minus(x.g, y.g), minus(x.g, z.g));
    const size = Math.hypot(n.x, n.y, n.z) * (dot3(n, x.g) * long < 0 ? -1 : 1);
    const dir = { x: n.x / size, y: n.y / size, z: n.z / size };
    return { at: walk(x.p, x.g, -long), dir, half: Math.acos(Math.min(1, Math.abs(dot3(dir, x.g)))), v: (v0 + v1) / 2 - long, way: Math.sign(long) };
  }

  /**
   * Stożek albo walec zbudowany z tej samej powierzchni co ściana, zamknięty dwoma kołami. Scalanie ścian w silniku myli się, gdy dwie
   * części jednej powierzchni mają inny początek parametrów, więc nowa ściana musi mieć go dokładnie tam, gdzie stara.
   */
  funnel(x: TopoDS_Shape, a: number, b: number): TopoDS_Shape {
    const { oc, s } = this.k;
    const surface = s.use(oc.BRep_Tool.Surface(s.use(oc.TopoDS.Face(x))));
    const shell = s.use(s.use(new oc.BRepBuilderAPI_MakeShell(surface, 0, TAU, Math.min(a, b), Math.max(a, b), false)).Shape());
    const sew = s.use(new oc.BRepBuilderAPI_Sewing(1e-6, true, true, true, false));
    sew.Add(shell);
    for (const e of this.k.each(shell, 'EDGE')) {
      const edge = s.use(oc.TopoDS.Edge(e));
      const line = this.sample(edge);
      if (Math.hypot(...Object.values(minus(line[0]!, line.at(-1)!))) > 1e-9 * Math.abs(b - a)) continue;
      const wire = s.use(s.use(new oc.BRepBuilderAPI_MakeWire(edge)).Wire());
      sew.Add(s.use(s.use(new oc.BRepBuilderAPI_MakeFace(wire, true)).Shape()));
    }
    sew.Perform(this.k.progress());
    const closed = s.use(oc.TopoDS.Shell(s.use(sew.SewedShape())));
    const solid = s.use(s.use(new oc.BRepBuilderAPI_MakeSolid(closed)).Solid());
    oc.BRepLib.OrientClosedSolid(solid);
    return solid;
  }

  /** Jak beyond, ale walec i stożek powstają z tej samej powierzchni co ściana, więc dołożony materiał daje się z nią skleić. */
  extended(x: TopoDS_Shape, f: Feature, size: number): ReturnType<Holes['beyond']> {
    const { oc, s } = this.k;
    const wall = this.beyond(x, f, size, true);
    const surface = s.use(new oc.BRepAdaptor_Surface(s.use(oc.TopoDS.Face(x)), true));
    if (!wall || surface.GetType() !== oc.GeomAbs_SurfaceType.GeomAbs_Cylinder) return wall;
    const v = (surface.FirstVParameter() + surface.LastVParameter()) / 2;
    return { ...wall, body: this.funnel(x, v - size * 2, v + size * 2) };
  }

  /** Punkt i kierunek prostopadły płaskiej ściany; null, gdy jest krzywa. */
  flatOf(x: TopoDS_Shape): { o: Vec3; d: Vec3 } | null {
    const { oc, s } = this.k;
    const f = s.use(new oc.BRepAdaptor_Surface(s.use(oc.TopoDS.Face(x)), true));
    return f.GetType() === oc.GeomAbs_SurfaceType.GeomAbs_Plane ? this.planeOf(f) : null;
  }

  /** Wierzchołek, kierunek i połowa kąta ściany stożkowej; null dla każdej innej. */
  funnelOf(x: TopoDS_Shape): { at: Vec3; dir: Vec3; half: number } | null {
    const { oc, s } = this.k;
    const f = s.use(new oc.BRepAdaptor_Surface(s.use(oc.TopoDS.Face(x)), true));
    return f.GetType() === oc.GeomAbs_SurfaceType.GeomAbs_Cone ? this.coneOf(f) : null;
  }

  /** Bryła ograniczona przedłużoną ścianą: prostopadłościan na płaszczyźnie, cały walec, a na życzenie stożek. Innych powierzchni nie przedłużamy. */
  beyond(x: TopoDS_Shape, f: Feature, size: number, cones = false): { key: string; body: TopoDS_Shape; /** Czy punkt leży w tej bryle? */ has: (p: Vec3) => boolean } | null {
    const { k } = this;
    const { oc, s } = k;
    const surface = s.use(new oc.BRepAdaptor_Surface(s.use(oc.TopoDS.Face(x)), true));
    const flat = surface.GetType() === oc.GeomAbs_SurfaceType.GeomAbs_Plane;
    const ball = surface.GetType() === oc.GeomAbs_SurfaceType.GeomAbs_Sphere ? this.ballOf(surface) : null;
    if (ball) return { key: `s${[ball.c.x, ball.c.y, ball.c.z, ball.r].map((v) => Math.round((v / size) * 1e6)).join()}`, body: s.use(s.use(new oc.BRepPrimAPI_MakeSphere(k.point(ball.c.x, ball.c.y, ball.c.z), ball.r)).Shape()), has: (p) => Math.hypot(p.x - ball.c.x, p.y - ball.c.y, p.z - ball.c.z) < ball.r };
    const cone = cones && surface.GetType() === oc.GeomAbs_SurfaceType.GeomAbs_Cone ? this.coneOf(surface) : null;
    if (cone) return { key: `k${[...[cone.at.x, cone.at.y, cone.at.z].map((v) => v / size), cone.dir.x, cone.dir.y, cone.dir.z].map((v) => Math.round(v * 1e6)).join()}`, body: this.funnel(x, cone.v + cone.way * size * 1e-3, cone.v + cone.way * size * 8), has: (p) => { const q = minus(p, cone.at); const l = dot3(q, cone.dir); return l > 0 && offAxis(cone.at, cone.dir, p) < l * Math.tan(cone.half); } };
    const cylinder = flat ? null : this.roundOf(x, size * 1e-6);
    if (!flat && !cylinder) return null;
    const { o, d: n } = cylinder ?? this.planeOf(surface);
    const key = (...l: number[]) => l.map((v) => (Math.round((v / size) * 1e6) + 0).toString()).join();
    const make = (at: Vec3, u: Vec3) => s.use(new oc.gp_Ax2(k.point(at.x, at.y, at.z), s.use(new oc.gp_Dir(n.x, n.y, n.z)), s.use(new oc.gp_Dir(u.x, u.y, u.z))));
    const along = dot3(minus(o, f.at), n);
    if (!cylinder) {
      const u = across(n);
      const foot = walk(walk(walk(f.at, n, along), u, -size * 2), cross3(n, u), -size * 2);
      const sign = n.x + n.y * 1.1 + n.z * 1.3 < 0 ? -1 : 1;
      return { key: `p${key(n.x * sign * size, n.y * sign * size, n.z * sign * size, dot3(o, n) * sign)}`, body: s.use(s.use(new oc.BRepPrimAPI_MakeBox(make(foot, u), size * 4, size * 4, size * 4)).Shape()), has: (p) => dot3(minus(p, o), n) > 0 };
    }
    // Szew pomocniczego walca z dala od otworu, bo przeciąłby czoło korka.
    const w = cross3(n, f.dir);
    const foot = walk(o, n, -along - size * 2);
    const on = walk(o, n, -dot3(o, n));
    return { key: `c${key(on.x, on.y, on.z, cylinder.r)}`, body: s.use(s.use(new oc.BRepPrimAPI_MakeCylinder(make(foot, Math.hypot(w.x, w.y, w.z) > 1e-6 ? w : across(n)), cylinder.r, size * 4)).Shape()), has: (p) => offAxis(o, n, p) < cylinder.r };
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
      // Stożek bywa zapisany jako B-spline; o tym, czy to faza, i tak decydują jego krawędzie.
      if (type === kinds.GeomAbs_Plane || type === kinds.GeomAbs_Cylinder || type === kinds.GeomAbs_Sphere || type === kinds.GeomAbs_SurfaceOfExtrusion) continue;
      out.push({ round: type === kinds.GeomAbs_Torus, edges: [...this.k.each(x, 'EDGE')].map((y) => s.use(oc.TopoDS.Edge(y))).filter((e) => !oc.BRep_Tool.Degenerated(e)).map((e) => this.sample(e)) });
    }
    return out;
  }

  /**
   * Otwory i gwinty, które nadal są w bryle, zmierzone na niej od nowa: każda operacja mogła walec usunąć, skrócić,
   * sfazować albo zasłonić. Głębokość i długość gwintu liczą się od powierzchni, a pod pogłębieniem walcowym gwint od jego dna.
   */
  survey(shape: TopoDS_Shape, features: readonly Feature[], mesh: Mesh, m = new Measured(this, shape)): Feature[] {
    if (!features.length) return [];
    const list = withIds(features);
    const { tol } = m;
    const full = materialOf(mesh);
    const solid = (f: Feature, t: number) => full(walk(f.at, f.dir, t));
    /** Czy na tej głębokości jest jakikolwiek materiał w obrysie otworu? Oś może leżeć na samej krawędzi bryły. */
    const some = (f: Feature, t: number) => { const [u, c] = [across(f.dir), walk(f.at, f.dir, t)]; const w = cross3(f.dir, u); return [0.3, 0.75].some((k) => Array.from({ length: 12 }, (_, i) => ((i + 0.31) / 12) * TAU).some((a) => full(walk(walk(c, u, Math.cos(a) * k * (f.d / 2)), w, Math.sin(a) * k * (f.d / 2))))); };
    const coreOf = (f: Feature) => m.find(f, f.d / 2, 0, Measured.limit(f));
    // Walec, od którego zaczyna się inny otwór, nie jest dalszą ścianą tego.
    const taken = new Set(list.filter((f) => !f.slot).map((f) => coreOf(f)?.i));
    const sides = list.some((f) => f.slot) ? this.sides(shape) : [];
    const one = (f: Feature, turned = false): { f: Feature; i: number } | null => {
      const r = f.d / 2;
      const hole = f.kind === 'hole';
      const core = coreOf(f);
      if (!core) return null;
      const { head, reach: _, lead: _l, walls: _w, flat: _f, thread, ...rest } = f;
      const spans = [core, ...(hole ? m.spans(f, r).filter((c) => c.a > core.b - tol && c.a < Measured.limit(f) - tol && c.i !== core.i && !taken.has(c.i)) : [])];
      const last = spans.at(-1)!;
      const bore = head?.kind === 'bore' ? m.find(f, head.d / 2, -tol, head.depth) : undefined;
      const mouth = bore ? m.rim(f, head!.d / 2, bore.a, -1) : m.rim(f, r, core.a, -1, (thread?.d ?? f.d) / 2);
      // Na krzywej albo skośnej powierzchni brzeg otworu nie leży w jednej płaszczyźnie, a głębokość liczy się od powierzchni na osi.
      const edge0 = bore ?? core;
      const flared = head?.kind === 'sink' && mouth.end > core.a - tol && !!m.flare(f, r, core.a);
      const top = flared || (edge0.a < -tol && m.kept(f, edge0)) ? 0 : mouth.end;
      const beyond = last.b + f.d * 0.32;
      // Otwór nieprzelotowy, który kończy się w innym otworze, nadal jest nieprzelotowy i ma swoją głębokość.
      const joined = hole && f.depth !== null && f.depth > last.b - tol && list.some((o) => o !== f && isVoid(o) && within(o, walk(f.at, f.dir, beyond)));
      // Pod płaskim dnem bywa cienka ścianka, więc materiał sprawdza się też tuż za nim.
      const open = hole && !joined && !solid(f, beyond) && (f.depth === null || (!m.tip(f, last.b) && !some(f, beyond) && !solid(f, last.b + f.d * 0.02)));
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
          ...(hole && !open && (joined ? f.flat : !m.tip(f, last.b)) && { flat: true as const }),
          ...((open || spans.length > 1) && { reach: edge(core.b, 1) }), ...(spans.length > 1 && { walls: spans.slice(1).map((c) => [edge(c.a, -1), c === last && !open ? c.b - top : edge(c.b, 1)] as const) }),
          ...(lead > tol && { lead }), ...(cut && { thread: cut }),
          ...(bore ? { head: { ...head!, depth: bore.b - top } } : sunk ? { head: { ...head, d: f.d + 2 * (core.a - top), depth: core.a - top } } : {}),
        },
      };
    };
    const used = new Map<number, number>();
    const out: Feature[] = [];
    for (const x of list) {
      if (x.kind === 'pocket') { const f = this.pockets.kept(sides, x, mesh, tol); if (f) out.push(f); continue; }
      if (x.kind === 'boss') { const f = this.bosses.kept(sides, x, mesh, tol); if (f) out.push(f); continue; }
      const found = one(x);
      if (!found) continue;
      // Ten sam walec opisany dwa razy, na przykład po ponownym wierceniu: zostaje opis z gwintem.
      const old = used.get(found.i);
      if (old === undefined) { used.set(found.i, out.length); out.push(found.f); } else if (found.f.thread && !out[old]!.thread) out[old] = found.f;
    }
    return out;
  }

  /**
   * Otwory, które da się odczytać z samej bryły, na przykład z pliku STEP. Znane zostają bez zmian, nowe dochodzą na koniec.
   * Otwór to pełny walec wewnętrzny otwarty z przynajmniej jednej strony. Rowki, naroża kieszeni, kanałki i zamknięte komory nim nie są.
   */
  recognize(shape: TopoDS_Shape, features: readonly Feature[], mesh: Mesh): Feature[] {
    const m = new Measured(this, shape);
    const known = this.survey(shape, features, mesh, m);
    const { tol } = m;
    const full = materialOf(mesh);
    const taken = new Set(known.flatMap((f) => [...m.spans(f, f.d / 2).filter((c) => c.b > tol && c.a < Measured.limit(f) - tol), ...(f.head?.kind === 'bore' ? m.spans(f, f.head.d / 2).filter((c) => c.b > tol && c.a < f.head!.depth - tol) : [])].map((c) => c.i)));

    // Walce na wspólnej osi razem: otwór przez kilka ścian i otwór stopniowany.
    const axes: { o: Vec3; d: Vec3; list: { a: number; b: number; r: number; i: number }[] }[] = [];
    m.all.forEach((c, i) => {
      if (!c.inner || !c.round) return;
      const v = minus(c.b, c.a);
      const l = Math.hypot(v.x, v.y, v.z);
      const d = { x: v.x / l, y: v.y / l, z: v.z / l };
      let axis = axes.find((x) => Math.abs(dot3(x.d, d)) > 1 - 1e-9 && offAxis(x.o, x.d, c.a) < tol && offAxis(x.o, x.d, c.b) < tol);
      if (!axis) axes.push(axis = { o: c.a, d, list: [] });
      const [a, b] = [c.a, c.b].map((p) => dot3(minus(p, axis.o), axis.d)).sort((x, y) => x - y) as [number, number];
      axis.list.push({ a, b, r: c.r, i });
    });

    const made: Feature[] = [];
    let sides: Side[] | null = null;
    for (const { o, d, list } of axes) {
      const solid = (t: number, r = 0): number => {
        if (!r) return full(walk(o, d, t)) ? 1 : 0;
        const [u, w, c] = [across(d), cross3(d, across(d)), walk(o, d, t)];
        return [...Array(8).keys()].filter((i) => full(walk(walk(c, u, r * Math.cos(((i + 0.3) / 8) * TAU)), w, r * Math.sin(((i + 0.3) / 8) * TAU)))).length / 8;
      };
      const holes: { spans: typeof list; r: number; a: number; b: number; ends: [End, End] }[] = [];
      const probe = (r: number) => Math.max(tol * 3, r * 0.03);
      /** Co jest za końcem walca: dno, zwężenie czy wolna przestrzeń. */
      const endOf = (c: { a: number; b: number; r: number }, way: -1 | 1): End => {
        const t = way < 0 ? c.a : c.b;
        const f: Feature = { kind: 'hole', at: walk(o, d, t), dir: way < 0 ? { x: 0 - d.x, y: 0 - d.y, z: 0 - d.z } : d, d: c.r * 2, depth: null };
        if (m.tip(f, 0) || solid(t + way * probe(c.r))) return solid(t + way * c.r * 0.7) || solid(t + way * probe(c.r)) ? 'bottom' : 'shoulder';
        return solid(t + way * probe(c.r), c.r * 0.9) > 0.7 ? 'shoulder' : 'open';
      };
      for (const c of list.filter((x) => !taken.has(x.i)).sort((x, y) => x.r - y.r || x.a - y.a)) {
        const last = holes.at(-1);
        const ends: [End, End] = [endOf(c, -1), endOf(c, 1)];
        const gap = last && Math.abs(last.r - c.r) < tol && last.ends[1] === 'open' && ends[0] === 'open' ? [last.b, c.a] : null;
        if (last && gap && [...Array(8).keys()].every((i) => !solid(gap[0]! + ((gap[1]! - gap[0]!) * (i + 0.5)) / 8))) { last.spans.push(c); last.b = c.b; last.ends[1] = ends[1]; } else holes.push({ spans: [c], r: c.r, a: c.a, b: c.b, ends });
      }

      const heads = new Set<(typeof holes)[number]>();
      // Od najwęższego: pogłębienie należy do walca, przy którym się kończy.
      for (const h of holes) {
        if (heads.has(h) || !h.ends.includes('open')) continue;
        const entry = (way: -1 | 1) => {
          const t = way < 0 ? h.a : h.b;
          const dir = way < 0 ? d : { x: 0 - d.x, y: 0 - d.y, z: 0 - d.z };
          const f: Feature = { kind: 'hole', at: walk(o, d, t), dir, d: h.r * 2, depth: null };
          const rim = m.rim(f, h.r, 0, -1);
          const edge = t + way * -rim.end;
          const bore = holes.find((x) => x !== h && x.spans.length === 1 && x.r > h.r + tol && x.r <= h.r * 3 && x.b - x.a > h.r * 0.2 && Math.abs((way < 0 ? x.b : x.a) - edge) < tol * 3 && x.ends[way < 0 ? 1 : 0] === 'shoulder' && x.ends[way < 0 ? 0 : 1] === 'open');
          // Szeroki stożek 90° to pogłębienie pod łeb wpuszczany; węższy to zwykła faza.
          // Na wałku stożek kończy się krzywą, a nie okręgiem; jego średnicę liczymy wtedy na wysokości powierzchni na osi.
          const flare = bore || rim.end < -tol ? null : m.flare(f, h.r, 0);
          const deep = flare ? this.surfaceAt(f, (l) => flare.some((q) => alike(q, l, tol * 10)), sides ??= this.sides(shape), h.r) : 0;
          if (flare && -deep >= h.r * 0.4) return { f, t, way, bore, rim: { end: deep, r: h.r - deep } };
          const cone = !bore && rim.end < -tol && rim.r >= h.r * 1.4 && Math.abs(rim.r - h.r + rim.end) < (rim.r - h.r) * 0.02 && !holes.some((x) => Math.abs(x.r - rim.r) < tol && Math.min(Math.abs(x.a - edge), Math.abs(x.b - edge)) < tol * 3);
          return { f, t, way, bore, rim: cone ? rim : null };
        };
        const open = ([-1, 1] as const).filter((way) => h.ends[way < 0 ? 0 : 1] === 'open').map(entry);
        const best = open.sort((x, y) => Number(!!(y.bore || y.rim)) - Number(!!(x.bore || x.rim)) || outlook(y.f.dir) - outlook(x.f.dir))[0]!;
        if (best.bore) heads.add(best.bore);
        const far = best.way < 0 ? h.b : h.a;
        const along = (t: number) => Math.abs(t - best.t);
        const spans = best.way < 0 ? h.spans : [...h.spans].reverse();
        /** Powierzchnia na osi przy brzegu walca o promieniu r. Płaskie wejście widać po samym brzegu; tylko krzywe i skośne wymaga szukania. */
        const surface = (r: number, from: number, c: { a: number; b: number; i: number }): number => {
          const g = { ...best.f, at: walk(best.f.at, best.f.dir, from), d: r * 2 };
          if (m.flat(g, c)) return from + m.rim(g, r, 0, -1).end;
          return from + this.surfaceAt(g, (l) => l.every((q) => Math.abs(offAxis(g.at, g.dir, q) - r) < r * 1e-4), sides ??= this.sides(shape), r);
        };
        const { bore } = best;
        const start = bore ? surface(bore.r, -along(best.way < 0 ? bore.a : bore.b), bore.spans[0]!) : best.rim ? best.rim.end : surface(h.r, 0, spans[0]!);
        const up = -start;
        const through = h.ends.every((e) => e === 'open');
        // Płytki ślad, na przykład podtoczenie pod nakrętkę, to nie otwór.
        if (!through && along(far) - start < h.r * 0.2) continue;
        const reach = (t: number) => along(t) - start;
        made.push({
          kind: 'hole', at: walk(best.f.at, best.f.dir, start), dir: best.f.dir, d: h.r * 2, depth: through ? null : reach(far),
          ...(through && { reach: reach(best.way < 0 ? spans[0]!.b : spans[0]!.a) }), ...(through && spans.length > 1 && { walls: spans.slice(1).map((c): [number, number] => (best.way < 0 ? [reach(c.a), reach(c.b)] : [reach(c.b), reach(c.a)])) }),
          ...(best.bore ? { head: { kind: 'bore', d: best.bore.r * 2, depth: up } } : best.rim ? { head: { kind: 'sink', d: best.rim.r * 2, depth: up } } : {}),
        });
      }
    }
    const ids = withIds(known);
    let next = Math.max(0, ...ids.map((f) => f.id!));
    return made.length ? this.survey(shape, [...ids, ...made.sort((a, b) => a.at.z - b.at.z || a.at.y - b.at.y || a.at.x - b.at.x).map((f) => ({ ...f, id: ++next }))], mesh, m) : known;
  }

  /** Gdzie na osi otworu leży powierzchnia, w której jest wywiercony; edge wybiera krawędzie jego brzegu. Na krzywej i skośnej ścianie brzeg otworu nie leży w jednej płaszczyźnie. */
  private surfaceAt(f: Feature, edge: (l: readonly Vec3[]) => boolean, sides: readonly Side[], r: number): number {
    const { oc, s } = this.k;
    const found: { t: number; share: number }[] = [];
    for (const x of sides) {
      const lines = x.edges.filter((e) => edge(e.pts)).map((e) => e.pts);
      const t = lines.flatMap((l) => l.map((p) => dot3(minus(p, f.at), f.dir)));
      // Krawędzie wzdłuż osi to szwy i boki wyżłobień.
      const around = (l: readonly Vec3[]) => l.slice(1).reduce((sum, p, i) => { const e = minus(p, l[i]!); const c = cross3(e, f.dir); return sum + Math.hypot(c.x, c.y, c.z); }, 0);
      const share = lines.reduce((sum, l) => sum + around(l), 0) / (TAU * r);
      if (share < 0.02) continue;
      const surface = s.use(new oc.BRepAdaptor_Surface(s.use(oc.TopoDS.Face(x.face)), true));
      const hits: number[] = [];
      const round = this.roundOf(x.face, r * 1e-4);
      if (round || surface.GetType() === oc.GeomAbs_SurfaceType.GeomAbs_Plane) {
        const { o, d: n } = round ?? this.planeOf(surface);
        if (!round) hits.push(dot3(minus(o, f.at), n) / dot3(f.dir, n));
        else {
          // Odległość punktu osi otworu od osi walca równa jego promieniowi.
          const [u, w] = [cross3(f.dir, n), cross3(minus(f.at, o), n)];
          const [a, b, c] = [dot3(u, u), 2 * dot3(u, w), dot3(w, w) - round.r ** 2];
          const root = Math.sqrt(b * b - 4 * a * c);
          hits.push((-b - root) / (2 * a), (-b + root) / (2 * a));
        }
      }
      const [lo, hi] = [Math.min(...t), Math.max(...t)];
      // Walec oś przecina dwa razy; liczy się miejsce przy tym brzegu.
      for (const h of hits.filter((h) => h > lo - r && h < hi + r).sort((a, b) => Math.min(Math.abs(a - lo), Math.abs(a - hi)) - Math.min(Math.abs(b - lo), Math.abs(b - hi))).slice(0, hi - lo > r * 4 ? 2 : 1)) found.push({ t: h, share });
    }
    // Wejście to pierwsza powierzchnia, której brzeg obejmuje ponad połowę obwodu. Mniej to tylko wyżłobienie po drodze.
    found.sort((a, b) => a.t - b.t);
    return (found.find((x) => x.share > 0.5) ?? found[0])?.t ?? 0;
  }
}

/** Kierunek, z którego naturalnie ogląda się otwór na wylot: z góry, z przodu, z lewej. */
const outlook = (d: Vec3): number => -d.z * 100 + d.y * 10 + d.x;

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

/** Nieudany korek to odmowa, a nie błąd silnika. */
const attempt = <T>(f: () => T | null): T | null => { try { return f(); } catch { return null; } };

/** Czy punkt leży w walcu otworu o? */
const within = (o: Feature, p: Vec3): boolean => {
  if (o.kind === 'pocket') { const q = inSlot(o, p); return q.t > -o.d && q.t < Measured.limit(o) + o.d * 0.05 && toOutline(o, q.x, q.y) < 0; }
  const t = dot3(minus(p, o.at), o.dir); return t > -o.d && t < Measured.limit(o) + o.d / 2 && offAxis(o.at, o.dir, p) < Math.max(o.d, (o.head && t < o.head.depth ? o.head.d : 0)) / 2; };

/** Czy to próbki tej samej krawędzi, być może przebieganej w drugą stronę? */
const alike = (a: readonly Vec3[], b: readonly Vec3[], tol: number): boolean => { const near = (p: Vec3, q: Vec3) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) < tol; return near(a[4]!, b[4]!) && ((near(a[0]!, b[0]!) && near(a[8]!, b[8]!)) || (near(a[0]!, b[8]!) && near(a[8]!, b[0]!))); };

/** Czy ściany mają wspólną krawędź? */
const touching = (a: Side, b: Side): boolean => a.edges.some((x) => b.edges.some((y) => x.edge.IsSame(y.edge)));

/** Czy otwór a w całości obejmuje otwór b w tym samym miejscu? */
function covers(a: Feature, b: Feature, tol: number): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'pocket') return Pockets.covers(a, b, tol);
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

