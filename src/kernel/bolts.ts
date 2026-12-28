import type { TopoDS_Shape } from 'replicad-opencascadejs';
import { withIds } from '../document/features';
import { dot3 } from '../document/looks';
import { girth, inSlot, toOutline } from '../document/pocket';
import type { Feature, Shape } from '../document/types';
import { type Curve, type Path, bulgeOf, distanceTo, lengthOf, pathCurves, pointAt, reversed, signedArea, startOf, tangentAt } from '../geometry/curves';
import { type Mat3D, type Vec3, apply3, invert3, isSimilarity3, mul3 } from '../geometry/mat3d';
import { type Vec, add, cross, dist, dot, mul, norm, perp, v } from '../geometry/vec';
import { Skins } from './facets';
import type { Holes, Side } from './holes';
import { type Lids, type Rim, shifted } from './lids';
import { type Bolts, KernelError, type HoleSpec, type Placed } from './protocol';
import type { Shells } from './shells';

const minus = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const walk = (p: Vec3, d: Vec3, t: number): Vec3 => ({ x: p.x + d.x * t, y: p.y + d.y * t, z: p.z + d.z * t });
const scaleOf = (m: Mat3D): number => Math.hypot(m[0], m[1], m[2]);
const turnOf = (m: Mat3D, d: Vec3): Vec3 => { const [p, o] = [apply3(m, d.x, d.y, d.z), apply3(m, 0, 0, 0)]; const q = minus(p, o); const l = Math.hypot(q.x, q.y, q.z); return { x: q.x / l, y: q.y / l, z: q.z / l }; };
const moved = (m: Mat3D, p: Vec3): Vec3 => apply3(m, p.x, p.y, p.z);
const circleOf = (c: Vec, r: number): Path => ({ closed: true, pts: [{ x: c.x - r, y: c.y, bulge: bulgeOf(Math.PI) }, { x: c.x + r, y: c.y, bulge: bulgeOf(Math.PI) }] });
/** Pierwsza oś płaszczyzny brzegu. */
const acrossAt = (at: (p: Vec) => Vec3): Vec3 => minus(at(v(1, 0)), at(v(0, 0)));
export const placed = (s: Shape, m: Mat3D): Placed => ({ brep: s.brep!, m, ...(s.features && { features: s.features }), ...(s.hollow && { hollow: s.hollow }), ...(s.cover && { cover: s.cover }) });
/** Te same śruby w innych jednostkach. */
export const scaled = ({ post, run, count, tap, hole }: Bolts, k: number): Bolts => ({
  post: post * k, run: run * k, count,
  tap: { ...tap, d: tap.d * k, depth: tap.depth === null ? null : tap.depth * k, thread: { ...tap.thread!, d: tap.thread!.d * k, core: tap.thread!.core * k, length: tap.thread!.length === null ? null : tap.thread!.length * k } },
  hole: { ...hole, d: hole.d * k, ...(hole.head && { head: { ...hole.head, d: hole.head.d * k, depth: hole.head.depth * k } }) },
});

/** Miejsce słupka na płaszczyźnie brzegu i kierunki do ścianek, między którymi stoi. */
export interface Spot { readonly p: Vec; readonly walls?: readonly [Vec, Vec] }

/** Krzywe obiegające obrys w lewo. */
const around = (path: Path): Curve[] => { const l = pathCurves(path); return signedArea(l) > 0 ? l : l.map(reversed).reverse(); };

/**
 * Wypukłe naroża obrysu. Zaokrąglenie albo kilka małych załamań blisko siebie to jedno naroże, a łagodny łuk żadne.
 * near mówi, jak blisko muszą leżeć załamania, żeby liczyć je razem.
 */
export function cornersOf(path: Path, near: number): Spot[] {
  const curves = around(path);
  const bends: { p: Vec; turn: number; from: Vec; to: Vec }[] = [];
  curves.forEach((c, i) => {
    const before = curves[(i + curves.length - 1) % curves.length]!;
    const [from, to] = [tangentAt(before, 1), tangentAt(c, 0)];
    const turn = Math.atan2(cross(from, to), dot(from, to));
    if (Math.abs(turn) > 1e-3) bends.push({ p: startOf(c), turn, from, to });
    if (c.t === 'arc') bends.push({ p: pointAt(c, 0.5), turn: c.sweep, from: tangentAt(c, 0), to: tangentAt(c, 1) });
  });
  const n = bends.length;
  // Obieg zaczyna się za przerwą, żeby pierwsze naroże nie rozpadło się na dwie części.
  const gap = bends.findIndex((b, i) => { const q = bends[(i + n - 1) % n]!; return dist(b.p, q.p) >= near || b.turn > 0 !== q.turn > 0; });
  if (n < 2 || gap < 0) return [];
  const groups: (typeof bends)[] = [];
  for (let i = 0; i < n; i++) {
    const b = bends[(gap + i) % n]!;
    const last = groups.at(-1);
    if (last && dist(last.at(-1)!.p, b.p) < near && b.turn > 0 === last[0]!.turn > 0) last.push(b); else groups.push([b]);
  }
  return groups.flatMap((g): Spot[] => {
    const turn = g.reduce((s, b) => s + b.turn, 0);
    if (turn < 0.87 || turn > 2.5) return [];
    const p = mul(g.reduce((s, b) => add(s, b.p), v(0, 0)), 1 / g.length);
    return [{ p, walls: [mul(perp(g[0]!.from), -1), mul(perp(g.at(-1)!.to), -1)] }];
  });
}

/** Miejsca równo po obwodzie, zaczynając od ukosa, żeby przekrój przez środek ich nie rozcinał. */
export function spreadOf(path: Path, count: number): Spot[] {
  const curves = around(path);
  const total = curves.reduce((s, c) => s + lengthOf(c), 0);
  const at = (s: number): Vec => {
    let left = ((s % total) + total) % total;
    for (const c of curves) { const l = lengthOf(c); if (left <= l) return pointAt(c, left / l); left -= l; }
    return startOf(curves[0]!);
  };
  const mid = mul(Array.from({ length: 64 }, (_, i) => at((total * i) / 64)).reduce(add, v(0, 0)), 1 / 64);
  const slant = norm(v(1, 1));
  const steps = 720;
  const start = Array.from({ length: steps }, (_, i) => (total * i) / steps).reduce((best, s) => (dot(norm(add(at(s), mul(mid, -1))), slant) > dot(norm(add(at(best), mul(mid, -1))), slant) ? s : best), 0);
  return Array.from({ length: count }, (_, i) => ({ p: at(start + (total * i) / count) }));
}

/** Najmniejsza odległość dwóch odcinków. */
function apart(a: readonly [Vec3, Vec3], b: readonly [Vec3, Vec3]): number {
  const [u, w, r] = [minus(a[1], a[0]), minus(b[1], b[0]), minus(a[0], b[0])];
  const [uu, uw, ww, ur, wr] = [dot3(u, u), dot3(u, w), dot3(w, w), dot3(u, r), dot3(w, r)];
  const clamp = (x: number) => Math.min(1, Math.max(0, x));
  const den = uu * ww - uw * uw;
  const at = (s: number, t: number) => { const d = minus(walk(a[0], u, s), walk(b[0], w, t)); return Math.hypot(d.x, d.y, d.z); };
  const s0 = den > 1e-12 * uu * ww ? clamp((uw * wr - ww * ur) / den) : 0;
  const t0 = clamp(ww > 0 ? (uw * s0 + wr) / ww : 0);
  const on = (t: number) => clamp(uu > 0 ? (uw * t - ur) / uu : 0);
  return Math.min(at(on(t0), t0), at(0, clamp(wr / (ww || 1))), at(1, clamp((uw + wr) / (ww || 1))), at(on(0), 0), at(on(1), 1));
}

/** Skręcenie pokrywy ze skorupą: słupki z gwintem w środku, a w pokrywie otwory nad nimi i rant przerwany wokół słupków. */
export class BoltedLids {
  private readonly skins: Skins;
  constructor(private readonly h: Holes, private readonly shells: Shells, private readonly lids: Lids) { this.skins = new Skins(h.k); }

  join(a: Placed, b: Placed, spec: Bolts): [Shape, Shape] {
    const { h, lids } = this;
    const { k } = h;
    if (!isSimilarity3(a.m) || !isSimilarity3(b.m)) throw new KernelError('Ta bryła jest rozciągnięta nierówno i nie nadaje się do tej operacji');
    // Całość liczy się w układzie skorupy, a rozmiary zmniejszają się tak jak ona.
    const scale = scaleOf(a.m);
    const [D, run, bore] = [spec.post / scale, spec.run / scale, spec.tap.d / scale];
    const R = D / 2;
    if (!(spec.post > spec.tap.thread!.d * 1.2)) throw new KernelError('Słupek musi być wyraźnie grubszy od gwintu');
    const shape = k.uncrooked(k.load(a.brep));
    const sides = this.skins.add(shape, h.sides(shape));
    const lid = k.uncrooked(k.load(b.brep));
    const { rim, to } = this.seat(a, b, lids.rims(shape, sides), lid);
    const { n, o, tol } = rim;
    const hair = tol * 10;
    const down = { x: -n.x, y: -n.y, z: -n.z };
    const { flat, at, prism } = lids.plane(rim);

    const tall = Math.max(...sides.flatMap((x) => x.edges.flatMap((e) => e.pts.map((p) => dot3(minus(o, p), n)))));
    const area = (x: Path) => Math.abs(signedArea(pathCurves(x)));
    // O miejscu decyduje obrys przy samym brzegu, bo tam wchodzi śruba. Pochylona ścianka może niżej odejść od słupka albo go objąć.
    const mouth = lids.room(a, shape, rim, tall * 0.02);
    if (!mouth) throw new KernelError('Skorupa jest za płytka na słupki');
    const base = lids.path(mouth, flat, n);
    const rims = pathCurves(lids.path(rim.outline, flat, n));
    const wall = a.hollow?.t ?? Math.min(...pathCurves(base).map((c) => Math.min(...[0, 0.5].map((t) => Math.min(...rims.map((x) => distanceTo(x, pointAt(c, t))))))));
    // Słupek wtapia się w obie ścianki tak, żeby zakryć naroże.
    const c = Math.max((0.98 * R) / Math.SQRT2, R - wall * 0.6);
    const crowded = `Słupki o tej średnicy nie mieszczą się w otwarciu. Wybierz cieńsze${spec.count === null ? '' : ' albo mniej śrub'}`;
    const line = shifted(base, -c, hair).reduce<Path | null>((x, y) => (x && area(x) > area(y) ? x : y), null);
    if (!line) throw new KernelError(crowded);
    const corners = spec.count === null ? cornersOf(line, D) : [];
    const spots = corners.length > 2 ? corners : spreadOf(line, spec.count ?? 4);
    spots.forEach((s, i) => { if (spots.slice(0, i).some((q) => dist(q.p, s.p) < D * 1.1)) throw new KernelError(crowded); });

    const post = this.posts(a, shape, rim, spots, at, prism, R, tall);
    const plates = this.plates(b, lid, spots.map((s) => moved(to, at(s.p))), turnOf(to, n), (spec.hole.d / 2 / scale) * scaleOf(to), hair * scaleOf(to)).map((x) => x / scaleOf(to));
    this.heads(spec.hole, Math.min(...plates), scale, spots, rims);

    // Skorupa: słupki do samego brzegu, a w nich gwint. Wiertło nie wchodzi w dno.
    const out = (p: Vec3) => moved(a.m, p);
    const downW = turnOf(a.m, down);
    const room = Math.min(...post.heights) - bore / 2 / Math.sqrt(3);
    const want = spec.tap.thread!.length!;
    const length = Math.min(want, (room - run) * scale);
    if (length < spec.tap.thread!.d * 1.2) throw new KernelError(`Skorupa jest za płytka na gwint ${spec.tap.thread!.name}. Wybierz mniejszą śrubę`);
    const raised = this.shells.kept(a, post.raise());
    const ready = placed(raised, a.m);
    const tap: HoleSpec = { ...spec.tap, depth: length + spec.run, thread: { ...spec.tap.thread!, length } };
    const shell = this.shells.kept(ready, h.drill(ready, tap, spots.map((s) => ({ p: out(at(s.p)), dir: downW }))));

    // Pokrywa: rant przerwany wokół słupków, a potem otwory.
    const cut = this.cleared(a, b, shape, lid, rim, to, spots, { R, c, prism });
    const cover = placed(cut?.shape ?? { ...(b as unknown as Shape) }, b.m);
    const drilled = h.drill(cover, spec.hole, spots.map((s, i) => ({ p: moved(b.m, moved(to, walk(at(s.p), n, plates[i]!))), dir: turnOf(mul3(b.m, to), down) })));
    const done = this.shells.kept(cover, drilled);
    if (!b.cover) return [shell, done];
    // Pokrywa pamięta swoje śruby i rant już po przerwaniu, żeby dało się ją dopasować do zmienionej skorupy.
    const fresh = (was: readonly Feature[] | undefined, now: readonly Feature[] | undefined) => { const old = new Set(withIds(was ?? []).map((f) => f.id)); return withIds(now ?? []).filter((f) => !old.has(f.id)).map((f) => f.id!); };
    const own = scaled(spec, 1 / scaleOf(b.m));
    const ring = b.cover.ring && cut ? k.packed(h.cut(k.load(b.cover.ring), cut.tools)) : b.cover.ring;
    return [shell, { ...done, cover: { ...b.cover, ...(ring && { ring }), bolts: { post: own.post, run: own.run, count: own.count, tap: own.tap, hole: own.hole, posts: fresh(a.features, shell.features), holes: fresh(b.features, done.features) } } }];
  }

  /** Brzeg skorupy, na którym leży pokrywa, i przejście z układu skorupy do układu pokrywy. Pokrywa odsunięta na bok pasuje w swoim dawnym miejscu. */
  private seat(a: Placed, b: Placed, rims: readonly Rim[], lid: TopoDS_Shape): { rim: Rim; to: Mat3D } {
    const { h } = this;
    const sides = this.skins.add(lid, h.sides(lid)).flatMap((x) => { const p = h.flatOf(x.face); return p ? [{ o: p.o, d: this.skins.facing(x) }] : []; });
    const same = Math.abs(scaleOf(a.m) - scaleOf(b.m)) < 1e-6 * scaleOf(a.m);
    const ways: Mat3D[] = [mul3(invert3(b.m), a.m), ...(same ? [[1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0] as Mat3D] : [])];
    for (const to of ways) for (const rim of rims) {
      const [o, n] = [moved(to, rim.o), turnOf(to, rim.n)];
      if (sides.some((x) => dot3(x.d, n) < -1 + 1e-6 && Math.abs(dot3(minus(x.o, o), n)) < rim.tol * 10 * scaleOf(to))) return { rim, to };
    }
    throw new KernelError('Ta pokrywa nie leży na brzegu tej skorupy. Zaznacz skorupę i pokrywę, które do siebie pasują');
  }

  /**
   * Słupki od dna do brzegu. Stoją częściowo w ściankach, więc dno liczy się na osi, a to, co przy zaokrągleniach wyszłoby na zewnątrz,
   * znika razem z cięciem do pełnej bryły, czyli skorupy z wnętrzem.
   */
  private posts(a: Placed, shape: TopoDS_Shape, rim: Rim, spots: readonly Spot[], at: (p: Vec) => Vec3, prism: ReturnType<Lids['plane']>['prism'], R: number, tall: number): { heights: number[]; raise: () => Shape } {
    const { h } = this;
    const { k } = h;
    const { n, tol } = rim;
    const slack = tol * 10;
    const down = { x: -n.x, y: -n.y, z: -n.z };
    const known = withIds(a.features ?? []);
    const [voids, bosses] = [known.filter((f) => f.kind === 'hole' || f.kind === 'pocket'), known.filter((f) => f.kind === 'boss')];
    const ring = Array.from({ length: 24 }, (_, q) => mul(v(Math.cos((q * Math.PI) / 12), Math.sin((q * Math.PI) / 12)), R * 0.998));
    const lines = spots.flatMap((s) => [s.p, ...ring.map((q) => add(s.p, q))]).map((p) => ({ p: at(p), q: walk(at(p), down, tall * 1.1) }));
    const hits = h.inside(shape, lines);
    const made = spots.map((s, i) => {
      const [axis, ...edge] = hits.slice(i * (ring.length + 1), (i + 1) * (ring.length + 1)) as [[number, number][], ...[number, number][][]];
      const p = at(s.p);
      const height = axis[0]?.[0] ?? null;
      const line = [p, walk(p, down, height ?? tall)] as const;
      if (bosses.some((f) => { const q = inSlot(f, p); return toOutline(f, q.x, q.y) < R * 0.9 && Math.abs(dot3(f.dir, n)) > 0.9; })) throw new KernelError('W miejscu słupka jest już inny słupek albo żebro');
      if (this.blocked(voids, line, R, tall)) throw new KernelError('W miejscu słupka jest już otwór. Usuń go albo zmień średnicę słupków');
      if (height === null) throw new KernelError('W miejscu słupka nie ma dna, na którym mógłby stanąć');
      if (height < slack) throw new KernelError('W miejscu słupka jest już materiał. Zmień średnicę słupków');
      // Dno niższe niż na osi: słupek musi do niego dojść na całym obrysie.
      const lower = edge.flatMap((l) => { const w = l.find((x) => x[1] > height + slack); return w && w[0] > height + slack && w[0] < tall ? [w] : []; });
      const deep = lower.length ? Math.max(...lower.map((w) => w[0])) - height + Math.min(R * 0.1, ...lower.map((w) => (w[1] - w[0]) / 2)) : 0;
      // Linia w ściance musi biec w materiale od brzegu aż do dna, inaczej słupek wychodzi przez zaokrągloną krawędź.
      const out = edge.some((l) => !l.length || l.at(-1)![1] < height + deep - slack || (l[0]![0] > slack && l[0]![0] < height * 0.5));
      return { f: { kind: 'boss', at: walk(p, down, height), dir: n, d: R * 2, depth: height, merged: true, slot: { length: R * 2, r: 0, loops: [{ ...circleOf(v(0, 0), R), closed: true }], u: acrossAt(at) } } as Feature, height, deep, out, p: s.p };
    });
    const raise = (): Shape => {
      const failure = 'Nie udało się postawić słupków w tej skorupie. Zmień ich średnicę';
      const tools = made.map((x) => prism(circleOf(x.p, R), [], x.height + x.deep, 0));
      const whole = made.some((x) => x.out) ? this.whole(a, shape, rim, made.map(({ p }) => ({ p: at(p), q: walk(at(p), down, tall) })), prism, tall) : null;
      const before = k.volume(shape);
      const build = (fuzz: number): TopoDS_Shape | null => {
        try {
          const fused = k.combined('Fuse', [shape], tools, failure, fuzz);
          const out = this.shells.tidied(whole ? k.combined('Common', [fused], [whole], failure, fuzz) : fused);
          return k.isValid(out) && h.solids(out).length === 1 && k.volume(out) > before ? out : null;
        } catch (e) { if (e instanceof KernelError) return null; throw e; }
      };
      // Tam, gdzie słupek dochodzi do ścianki pod małym kątem, końce krawędzi rozmijają się o mikrometry i zostaje między nimi okruch.
      const size = k.detail(shape).size;
      const crumbs = (x: TopoDS_Shape) => [...k.each(x, 'EDGE')].filter((e) => { const l = h.sample(k.s.use(k.oc.TopoDS.Edge(e))); return l.reduce((sum, p, i) => (i ? sum + Math.hypot(p.x - l[i - 1]!.x, p.y - l[i - 1]!.y, p.z - l[i - 1]!.z) : 0), 0) < size * 2e-4; }).length;
      let best: { out: TopoDS_Shape; left: number } | null = null;
      for (const fuzz of [0, size * 3e-5, size * 2e-4]) {
        const out = build(fuzz);
        const left = out ? crumbs(out) : Infinity;
        if (out && left < (best?.left ?? Infinity)) best = { out, left };
        if (best?.left === 0) break;
      }
      if (!best) throw new KernelError(failure);
      return h.finish(best.out, withIds([...known, ...made.map((x) => x.f)]));
    };
    return { heights: made.map((x) => x.height), raise };
  }
  /** Pełna bryła: skorupa razem z wnętrzem. Gdy go nie pamięta, wnętrzem jest wolne miejsce pod brzegiem, przez które idą osie słupków. */
  private whole(a: Placed, shape: TopoDS_Shape, rim: Rim, axes: readonly { p: Vec3; q: Vec3 }[], prism: ReturnType<Lids['plane']>['prism'], tall: number): TopoDS_Shape | null {
    const { h, lids } = this;
    const { hollow } = a;
    if (hollow && !hollow.fixed) return h.cut(shape, h.solids(h.k.load(hollow.core)), 'BRepAlgoAPI_Fuse');
    const free = h.solids(h.cut(prism(lids.path(rim.outline, lids.plane(rim).flat, rim.n), [], tall, 0), [shape]));
    // Oś przechodzi też przez powietrze pod dnem, więc liczy się tylko to, co zaczyna się przy brzegu.
    const inner = free.filter((x) => h.inside(x, axes).some((l) => l.length && l[0]![0] < rim.tol * 10));
    return inner.length ? h.cut(shape, inner, 'BRepAlgoAPI_Fuse') : null;
  }

  private blocked(known: readonly Feature[], axis: readonly [Vec3, Vec3], R: number, far: number): boolean {
    return known.some((f) => apart(axis, [f.at, walk(f.at, f.dir, f.depth ?? Math.max(f.reach ?? 0, ...(f.walls ?? []).map((w) => w[1])) ?? far)]) < R + girth(f) / 2);
  }

  /** Grubość pokrywy nad każdym słupkiem. */
  private plates(b: Placed, lid: TopoDS_Shape, spots: readonly Vec3[], n: Vec3, r: number, hair: number): number[] {
    const far = this.h.middle(lid)[1];
    const known = withIds(b.features ?? []).filter((f) => f.kind === 'hole' || f.kind === 'pocket');
    const hits = this.h.inside(lid, spots.map((p) => ({ p: walk(p, n, -hair), q: walk(p, n, far) })));
    return spots.map((p, i) => {
      if (this.blocked(known, [p, walk(p, n, far)], r, far)) throw new KernelError('W pokrywie jest już otwór w miejscu śruby. Usuń go albo zmień średnicę słupków');
      const plate = hits[i]!.find(([x, y]) => x < hair * 3 && y > hair * 3);
      if (!plate) throw new KernelError('Pokrywa nie zakrywa miejsc na śruby. Zaznacz skorupę i pokrywę, które do siebie pasują');
      return plate[1] - hair;
    });
  }

  /** Czy łeb zmieści się w płycie i nie wystaje poza jej brzeg? */
  private heads(hole: HoleSpec, plate: number, scale: number, spots: readonly Spot[], rims: readonly Curve[]): void {
    const { head } = hole;
    const deep = head ? (head.kind === 'sink' ? (head.d - hole.d) / 2 : head.depth) : 0;
    const least = deep + hole.d * 0.15;
    const n = (x: number) => String(Math.ceil(x * 10 - 1e-6) / 10).replace('.', ',');
    if (head && plate * scale < least) throw new KernelError(`Łeb nie schowa się w tej pokrywie: płyta musi mieć co najmniej ${n(least)}. Wybierz mniejszą śrubę albo łeb na wierzchu`);
    const r = (head?.d ?? hole.d) / 2 / scale;
    if (spots.some((s) => rims.some((x) => distanceTo(x, s.p) < r * 1.05))) throw new KernelError('Śruba wypadłaby za blisko brzegu pokrywy. Zwiększ średnicę słupków albo wybierz mniejszą śrubę');
  }

  /** Pokrywa z rantem wyciętym wokół słupków; null, gdy rantu nie ma. */
  private cleared(a: Placed, b: Placed, shape: TopoDS_Shape, lid: TopoDS_Shape, rim: Rim, to: Mat3D, spots: readonly Spot[], { R, c, prism }: { R: number; c: number; prism: ReturnType<Lids['plane']>['prism'] }): { shape: Shape; tools: TopoDS_Shape[] } | null {
    const { h } = this;
    const { k } = h;
    const { n, o, tol } = rim;
    const back = k.moved(lid, invert3(to));
    const sides = this.skins.add(back, h.sides(back));
    const low = (x: Side) => Math.max(...x.edges.flatMap((e) => e.pts.map((p) => dot3(minus(o, p), n))));
    const height = Math.max(...sides.filter((x) => x.edges.length).map(low));
    if (height < tol * 10) return null;
    // Luz przy słupku jest taki jak przy ściance.
    const ends = sides.filter((x) => x.edges.length && x.edges.every((e) => e.pts.every((p) => Math.abs(dot3(minus(o, p), n) - height) < tol * 10)));
    const free = ends.length ? this.gap(k.compound(ends.map((x) => x.face)), shape) : null;
    const gap = free !== null && free < R / 2 ? free : R * 0.05;
    const deep = height + gap;
    const tools = spots.flatMap((s) => {
      const post = prism(circleOf(s.p, R + gap), [], deep, 0);
      if (!s.walls) return [post];
      // Kawałek rantu między słupkiem a narożem zostałby sam, więc znika razem z resztą.
      const [n1, n2] = s.walls;
      const away = c * 1.4;
      return [post, prism({ closed: true, pts: [s.p, add(s.p, mul(n1, away)), add(s.p, mul(add(n1, n2), away / (1 + dot(n1, n2)))), add(s.p, mul(n2, away))] }, [], deep, 0)];
    });
    const cut = this.shells.tidied(h.cut(back, tools));
    if (!k.isValid(cut) || h.solids(cut).length !== 1) throw new KernelError('Nie udało się przerwać rantu pokrywy wokół słupków. Zmień średnicę słupków');
    if (!(k.volume(back) - k.volume(cut) > k.volume(back) * 1e-9)) return null;
    return { shape: this.shells.kept(b, h.finish(k.moved(cut, to), withIds(b.features ?? []))), tools: tools.map((x) => k.moved(x, to)) };
  }
  private gap(x: TopoDS_Shape, y: TopoDS_Shape): number | null {
    const { oc, s } = this.h.k;
    try { const d = s.use(new oc.BRepExtrema_DistShapeShape(x, y)); return d.IsDone() ? d.Value() : null; } catch { return null; }
  }
}
