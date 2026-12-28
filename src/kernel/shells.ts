import type { TopoDS_Shape } from 'replicad-opencascadejs';
import { withIds } from '../document/features';
import { WHY_FIXED } from '../document/hollow';
import { cross3, dot3 } from '../document/looks';
import { ribSpec, widened } from '../document/pocket';
import type { Feature, Hollow, Shape } from '../document/types';
import { I3, type Vec3, isSimilarity3 } from '../geometry/mat3d';
import { isVoid } from './bosses';
import { materialOf } from './cover';
import { Skins, type Triangle, awayFrom } from './facets';
import { type Holes, type Side, across } from './holes';
import { KernelError, type Placed } from './protocol';

const TOO_THICK = 'Ścianka jest za gruba dla tej bryły: w wąskim miejscu wnętrze by się zamknęło. Zmniejsz grubość';
/** Powierzchnie, którymi silnik wypełnia naroża o różnych promieniach. */
const FREE = ['GeomAbs_BSplineSurface', 'GeomAbs_BezierSurface', 'GeomAbs_OtherSurface'] as const;
const TOO_ROUND = 'Tej bryły nie da się wydrążyć: ścianka jest za gruba w wąskim miejscu albo zaokrąglenia są zbyt złożone. Zmniejsz grubość albo zrób skorupę przed zaokrągleniem krawędzi';
const walk = (p: Vec3, d: Vec3, t: number): Vec3 => ({ x: p.x + d.x * t, y: p.y + d.y * t, z: p.z + d.z * t });
const minus = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const size = (a: Vec3): number => Math.hypot(a.x, a.y, a.z);

/**
 * Wydrążanie bryły do ścianek o stałej grubości. Wnętrze liczy się z bryły bez otworów, kieszeni, nadlewów i żeber, a potem wycina
 * z prawdziwej. Dzięki temu otwór na wylot przechodzi przez ściankę, nadlew zostaje pełny, a otwór ślepy i kieszeń dostają ściankę dookoła.
 */
export class Shells {
  /** Najcieńsze miejsce ostatniej skorupy, gdy w zaokrąglonych narożach ścianka wyszła cieńsza; inaczej null. */
  thinnest: number | null = null;
  private readonly skins: Skins;
  constructor(private readonly h: Holes) { this.skins = new Skins(h.k); }

  hollow(a: Placed, faces: readonly number[], thick: number): Shape {
    const { h } = this;
    const t = this.inside(a, thick);
    if (!faces.length) throw new KernelError('Wskaż co najmniej jedną ścianę, która ma być otwarta');
    const shape = h.k.load(a.brep);
    const sides = this.skins.add(shape, h.sides(shape));
    const open = [...new Set(faces)].map((i) => sides[i]!);
    if (open.some((x) => !x)) throw new KernelError('Nie znaleziono wskazanej ściany. Wskaż ją jeszcze raz');
    return this.carved(shape, sides, open, withIds(a.features ?? []), t);
  }

  /** Grubość w jednostkach kształtu. */
  private inside(a: Placed, thick: number): number {
    if (!(thick > 1e-9)) throw new KernelError('Grubość ścianki musi być większa od zera');
    if (!isSimilarity3(a.m)) throw new KernelError('Ta bryła jest rozciągnięta nierówno i nie nadaje się do tej operacji');
    return thick / Math.hypot(a.m[0], a.m[1], a.m[2]);
  }
  private tol(shape: TopoDS_Shape): number { return Math.max(this.h.k.detail(shape).size * 1e-6, 1e-7) * 10; }

  private carved(shape: TopoDS_Shape, sides: readonly Side[], open: readonly Side[], known: readonly Feature[], t: number): Shape {
    const { h } = this;
    const { k } = h;
    const tol = this.tol(shape);
    const raised = known.filter((f) => f.kind === 'boss').map((f) => ({ f, faces: h.bossFaces(sides, f, tol) }));
    const foreign = new Set([...h.facesOf(shape, sides, known.filter(isVoid)), ...raised.flatMap((x) => x.faces)]);
    if (open.some((x) => foreign.has(x))) throw new KernelError('Otworzyć można tylko ścianę samej bryły, a nie otworu, kieszeni, nadlewu ani żebra');
    if (raised.some(({ faces: own }) => own.some((x) => open.some((y) => h.touching(x, y))))) throw new KernelError('Na otwieranej ścianie stoi nadlew albo żebro. Usuń je przedtem albo otwórz inną ścianę');

    const { body, gone } = this.stripped(shape, known);
    const core = this.core(body, shape, open, t);
    const around = gone.filter((f) => isVoid(f) && f.depth !== null).map((f) => this.coated(f, t));
    const inner = h.solids(around.length ? h.cut(core.body, around) : core.body).filter((x) => core.reaches(x));
    if (!inner.length) throw new KernelError(TOO_THICK);
    const raw = h.cut(shape, inner);
    // Gdy z bryły po scaleniu ścian nie da się zrobić siatki, zostaje ta sprzed scalenia.
    for (const out of [this.tidied(raw), raw]) {
      if (!k.isValid(out) || h.solids(out).length !== h.solids(shape).length || !(k.volume(out) < k.volume(shape))) continue;
      try {
        const done = h.finish(out, known);
        const whole = k.compound(inner);
        // Otwory na wylot nie mają ścianki dookoła; wszystkie pozostałe wycięcia należą do kształtu, za którym ona idzie.
        const through = new Set(gone.filter((f) => f.depth === null));
        return { ...done, hollow: { t, core: k.packed(whole), gates: open.map((x) => this.gate(whole, x)), around: known.filter((f) => isVoid(f) && !through.has(f)).map((f) => f.id!) } };
      } catch (e) { if (!(e instanceof KernelError)) throw e; }
    }
    throw new KernelError(TOO_ROUND);
  }

  /** Punkt otwartej ściany, przez który widać wnętrze. */
  private gate(inner: TopoDS_Shape, open: Side): Vec3 {
    const slack = this.h.k.detail(inner).sag * 4;
    const own = this.skins.of(open);
    const near = this.skins.add(inner, this.h.sides(inner)).flatMap((x) => this.skins.of(x)).filter((q) => own.some((y) => awayFrom(q.mid, y) < slack));
    return near.reduce((best, q) => (q.size > best.size ? q : best), near[0] ?? this.skins.main(open)).mid;
  }

  // ── Zmiana gotowej skorupy ────────────────────────────────────────────────

  /** Nowa grubość. Wnętrze wraca do bryły i jest wycinane od nowa, a to, co dodano po zrobieniu skorupy, na końcu trafia z powrotem na swoje ściany. */
  changed(a: Placed, thick: number): Shape {
    const { h } = this;
    const { k } = h;
    const { hollow } = a;
    if (!hollow) throw new KernelError('Ta bryła nie jest skorupą. Zrób z niej skorupę komendą SKORUPA');
    if (hollow.fixed) throw new KernelError(WHY_FIXED[hollow.fixed]);
    const t = this.inside(a, thick);
    const known = withIds(a.features ?? []);
    const core = k.load(hollow.core);
    const tol = this.tol(core);
    const lining = [this.skins.add(core, h.sides(core)).flatMap((x) => this.skins.of(x)), materialOf(k.triangles(core))] as const;
    // Nadlew albo żebro w środku stoi na ścianie wnętrza albo na innym nadlewie, który tam stoi.
    const within = (p: Vec3) => lining[1](p) || lining[0].some((q) => awayFrom(p, q) < Math.max(tol, hollow.t * 1e-3));
    const later = known.filter((f) => f.kind !== 'stud' && (isVoid(f) ? !hollow.around.includes(f.id!) : within(f.at)));
    const early = known.filter((f) => !later.includes(f));
    // To, co całe mieści się we wnętrzu, zniknie w nim samo. Zasypać trzeba tylko otwory, które przebijają ściankę.
    const holes = later.filter((f) => isVoid(f) && !this.outline(f).every(lining[1]));
    const bare = holes.length ? h.drill({ brep: a.brep, m: I3, features: known }, undefined, [], holes.map((f) => f.id!)) : null;
    const plain = k.load(bare?.brep ?? a.brep);
    // Od którego do którego miejsca wolno ciąć każdy otwór: do połowy pustki przed nim i za nim. Ściany się przesuną, ale tego nie przekroczą.
    const voids = later.filter(isVoid);
    const spans = new Map(this.pierced(plain, voids).map((walls, i): [number, [number, number]] => {
      const f = voids[i]!;
      const end = f.depth ?? Math.max(f.reach ?? 0, ...(f.walls ?? []).map((w) => w[1]));
      const [before, after] = [walls.filter(([p, q]) => (p + q) / 2 < 0), walls.filter(([p, q]) => (p + q) / 2 > end)];
      return [f.id!, [before.length ? Math.max(...before.map((w) => w[1])) / 2 : -Infinity, after.length && f.depth === null ? (end + Math.min(...after.map((w) => w[0]))) / 2 : Infinity]];
    }));
    const body = this.tidied(h.cut(plain, h.solids(core), 'BRepAlgoAPI_Fuse'));
    if (!k.isValid(body) || h.solids(body).length !== 1) throw new KernelError('Nie udało się odtworzyć bryły sprzed zrobienia skorupy, więc grubości nie da się zmienić');
    const sides = this.skins.add(body, h.sides(body));
    const open = [...new Set(hollow.gates.map((p) => { const away = sides.map((x) => this.skins.of(x).reduce((d, q) => Math.min(d, awayFrom(p, q)), Infinity)); return sides[away.indexOf(Math.min(...away))]!; }))];
    const thin = this.carved(body, sides, open, early, t);
    if (!later.length) return thin;
    const order = new Map(known.map((f, i) => [f.id, i]));
    // Dno podnosi się albo opada, a słupek równy z brzegiem ma się z nim kończyć dalej, więc zmienia wysokość. Niższy zachowuje swoją.
    const planes = open.flatMap((x) => { const q = h.flatOf(x.face); return q ? [q] : []; });
    const flush = (f: Feature) => { const end = walk(f.at, f.dir, f.depth!); return planes.some((q) => Math.abs(dot3(q.d, f.dir)) > 1 - 1e-6 && Math.abs(dot3(minus(end, q.o), q.d)) < this.tol(body) * 10); };
    const fitted = later.map((f) => (f.kind === 'boss' && !f.slot!.rib && flush(f) ? { ...f, depth: f.depth! - (t - hollow.t) } : f));
    const done = this.returned(thin, fitted, Math.max(0, hollow.t - t), spans);
    return { ...done, ...(done.features && { features: [...done.features].sort((x, y) => (order.get(x.id) ?? Infinity) - (order.get(y.id) ?? Infinity)) }), hollow: thin.hollow! };
  }

  /** Nadlewy, żebra i otwory z powrotem na bryle, której ściany cofnęły się o shift. Żebro musi do nich dosięgnąć; ściana, która podeszła bliżej, sama je skróci. */
  returned(thin: Shape, later: readonly Feature[], shift: number, spans: ReadonlyMap<number, readonly [number, number]>): Shape {
    const { h } = this;
    const { k } = h;
    let now: Shape = thin;
    for (const f of later.filter((x) => x.kind === 'boss')) {
      const s = f.slot!;
      const [e0, e1] = [0, 1].map((i) => (s.rib?.joined?.[i] ? shift : 0)) as [number, number];
      const spec = s.rib ? ribSpec(s.length + e0 + e1, f.d, s.rib.h, s.draft) : { boss: true as const, d: f.d, depth: f.depth, slot: (({ u: _, ...rest }) => rest)(s) };
      const before = new Set((now.features ?? []).map((x) => x.id));
      const next = h.drill({ brep: now.brep!, m: I3, ...(now.features && { features: now.features }) }, spec, [{ p: walk(f.at, s.u, (e1 - e0) / 2), dir: f.dir, u: s.u, near: true, ...((f.pattern || f.copy) && { tie: { ...(f.pattern && { pattern: f.pattern }), ...(f.copy && { copy: f.copy }) } }) }]);
      now = { ...next, features: next.features!.map((x) => (before.has(x.id) ? x : { ...x, id: f.id! })) };
    }
    const voids = later.filter(isVoid);
    if (!voids.length) return now;
    const body = k.load(now.brep!);
    const [, far] = h.middle(body);
    const all = this.pierced(body, voids);
    const placed = voids.map((f, i) => {
      const [from, to] = spans.get(f.id!)!;
      const walls = all[i]!.filter(([p, q]) => q > from && p < to);
      if (!walls.length) throw new KernelError('Po zmianie grubości nie ma ściany, w której był jeden z otworów. Usuń go i spróbuj jeszcze raz');
      const start = Math.max(walls[0]![0], from);
      const end = f.depth ?? Math.min(to, far) - start;
      const { reach: _, walls: _w, lead: _l, ...rest } = f;
      const moved: Feature = { ...rest, at: walk(f.at, f.dir, start) };
      return { f: moved, tool: h.cutter(moved, start - Math.max(from, start - far), end) };
    });
    const out = this.tidied(h.cut(body, placed.map((x) => x.tool)));
    if (!k.isValid(out) || h.solids(out).length !== 1) throw new KernelError('Po zmianie grubości otwory rozcięłyby bryłę. Usuń je i spróbuj jeszcze raz');
    return h.finish(out, [...(now.features ?? []), ...placed.map((x) => x.f)]);
  }

  /** Ściany na drodze każdego otworu: początki i końce licząc od jego wejścia, także przed nim. */
  private pierced(body: TopoDS_Shape, voids: readonly Feature[]): [number, number][][] {
    const { h } = this;
    if (!voids.length) return [];
    const [, far] = h.middle(body);
    // Pięć linii, bo w osi otworu bywa pusto: kieszeń może wychodzić za brzeg, a obrys mieć wyspę.
    const hits = h.inside(body, voids.flatMap((f) => {
      const u = f.slot?.u ?? across(f.dir);
      const w = cross3(f.dir, u);
      const R = (Math.max(Math.min(f.d, f.slot?.length ?? Infinity), f.head?.d ?? 0) / 2) * 0.97;
      return [f.at, walk(f.at, u, R), walk(f.at, u, -R), walk(f.at, w, R), walk(f.at, w, -R)].map((p) => ({ p: walk(p, f.dir, -far), q: walk(p, f.dir, far) }));
    }));
    return voids.map((f, i) => hits.slice(i * 5, i * 5 + 5).flat().map(([p, q]): [number, number] => [p - far, q - far]).sort((p, q) => p[0] - q[0])
      .reduce<[number, number][]>((l, w) => { const last = l.at(-1); if (last && w[0] <= last[1] + f.d * 1e-3) last[1] = Math.max(last[1], w[1]); else l.push([...w]); return l; }, []));
  }

  /** Punkty na ścianach otworu, od wejścia do dna, odrobinę na zewnątrz. */
  private outline(f: Feature): Vec3[] {
    const long = f.depth ?? Math.max(f.reach ?? 0, ...(f.walls ?? []).map((w) => w[1]));
    const u = f.slot?.u ?? across(f.dir);
    const w = cross3(f.dir, u);
    const [a, b] = f.slot ? [f.slot.length / 2, f.d / 2] : [f.d / 2, f.d / 2];
    return [0.04, 0.35, 0.65, 1].flatMap((k) => Array.from({ length: 12 }, (_, i) => { const t = (i * Math.PI) / 6; return walk(walk(walk(f.at, f.dir, long * k), u, a * Math.cos(t) * 0.98), w, b * Math.sin(t) * 0.98); }));
  }

  /** Skorupa po innej operacji: pamięta wnętrze, dopóki da się je z powrotem wypełnić. edges to krawędzie, które zaokrąglono albo sfazowano. */
  kept(a: Placed, out: Shape, edges: readonly (readonly number[])[] = []): Shape {
    const { hollow } = a;
    if (a.cover) out = { ...out, cover: a.cover };
    if (!hollow) return out;
    if (hollow.fixed) return { ...out, hollow };
    const left = new Set((out.features ?? []).map((f) => f.id));
    let next: Hollow = { ...hollow, around: hollow.around.filter((id) => left.has(id)) };
    if (edges.length) {
      const { h } = this;
      const core = h.k.load(hollow.core);
      const lining = this.skins.add(core, h.sides(core)).flatMap((x) => this.skins.of(x));
      const shape = h.k.load(a.brep);
      const sides = this.skins.add(shape, h.sides(shape));
      const known = withIds(a.features ?? []);
      const tol = this.tol(shape);
      const own = new Set([...h.facesOf(shape, sides, known.filter(isVoid)), ...known.filter((f) => f.kind === 'boss').flatMap((f) => h.bossFaces(sides, f, tol))]);
      const slack = h.k.detail(shape).sag * 2;
      const on = (p: Vec3) => lining.some((q) => awayFrom(p, q) < slack);
      for (const line of edges) {
        const i = Math.floor(line.length / 6) * 3;
        const [p, q] = [{ x: line[i - 3]!, y: line[i - 2]!, z: line[i - 1]! }, { x: line[i]!, y: line[i + 1]!, z: line[i + 2]! }];
        const mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2, z: (p.z + q.z) / 2 };
        if (!on(mid)) continue;
        const near = [...sides].map((x) => ({ x, d: this.skins.of(x).reduce((d, y) => Math.min(d, awayFrom(mid, y)), Infinity) })).sort((x, y) => x.d - y.d).slice(0, 2).map(({ x }) => x);
        // Krawędź otworu albo nadlewu znika razem z nim, gdy bryła wraca do stanu sprzed skorupy.
        if (near.some((x) => own.has(x))) continue;
        if (near.every((x) => on(this.skins.main(x).mid))) next = { ...next, soft: true }; else return { ...out, hollow: { t: hollow.t, fixed: 'rim' } };
      }
    }
    return { ...out, hollow: next };
  }

  /** Bryła ze scalonymi ścianami, a gdy silnik nie umie ich scalić, taka, jaka była. */
  tidied(raw: TopoDS_Shape): TopoDS_Shape {
    const { k } = this.h;
    try { const out = k.unified(k.copied(raw)); return k.isValid(out) ? out : raw; } catch { return raw; }
  }

  /** Bryła bez wszystkiego, co da się z niej zdjąć. To, czego się nie da, zostaje jej częścią i ścianka idzie za tym. */
  private stripped(shape: TopoDS_Shape, known: readonly Feature[]): { body: TopoDS_Shape; gone: Feature[] } {
    const { h } = this;
    const list = known.filter((f) => f.kind !== 'stud');
    if (!list.length) return { body: shape, gone: [] };
    const without = (brep: string, features: readonly Feature[], drop: readonly Feature[]) => { try { return h.drill({ brep, m: I3, features }, undefined, [], drop.map((f) => f.id!)); } catch (e) { if (e instanceof KernelError) return null; throw e; } };
    const brep = h.k.packed(shape);
    const all = without(brep, known, list);
    if (all) return { body: h.k.load(all.brep!), gone: list };
    let now: Pick<Shape, 'brep' | 'features'> = { brep, features: known };
    const gone: Feature[] = [];
    for (const f of list) {
      const next = now.features?.some((x) => x.id === f.id) ? without(now.brep!, now.features, [f]) : null;
      if (next) { now = next; gone.push(f); }
    }
    return { body: h.k.load(now.brep!), gone };
  }

  /** Otwór ślepy albo kieszeń powiększone o grubość ścianki. */
  private coated(f: Feature, t: number): TopoDS_Shape {
    const { h } = this;
    if (f.slot) {
      const wide = widened(f, t);
      if (!wide) throw new KernelError('Ścianki nie da się poprowadzić wokół tej kieszeni. Usuń ją, wydrąż bryłę i wytnij kieszeń na nowo');
      return h.cutter({ ...f, ...wide, depth: f.depth! + t }, 0, f.depth! + t);
    }
    const { head, thread } = f;
    const next: Feature = {
      ...f, d: Math.max(f.d, thread?.d ?? 0) + 2 * t,
      ...(head && { head: { ...head, d: head.d + 2 * t * (head.kind === 'sink' ? Math.SQRT2 : 1), depth: head.depth + t } }),
    };
    // Czubek wiertła ma 120°, więc odsunięty o grubość ścianki leży trochę płycej niż płaskie dno.
    return h.cutter(next, 0, f.depth! + (f.flat ? t : t / Math.sqrt(3)));
  }

  /** Wnętrze skorupy i sprawdzenie, czy jego kawałek dochodzi do otwartej ściany. */
  private core(whole: TopoDS_Shape, from: TopoDS_Shape, open: readonly Side[], t: number): { body: TopoDS_Shape; reaches: (x: TopoDS_Shape) => boolean } {
    const { h } = this;
    const { k } = h;
    const { oc, s } = k;
    const slack = k.detail(from).sag * 4;
    const gatesOf = (sides: readonly Side[], list: readonly Side[] = open) => this.skins.same(list, sides, slack);
    let body = whole;
    let sides = this.skins.add(body, h.sides(body));
    let mixed: readonly Side[] = [];
    // Każda metoda może się nie udać na trudnym kształcie; wtedy próbuje następna.
    const tried = <T>(f: () => T | null): T | null => { try { return f(); } catch { return null; } };
    for (let i = 0; i < 4; i++) {
      const gates = gatesOf(sides);
      if (!gates || gates.length === sides.length) throw new KernelError('Nie wszystkie ściany mogą być otwarte');
      const small = this.vanishing(sides, gates, t);
      if (!small.length) break;
      const next = tried(() => this.filled(body, sides, small, t));
      // Małe zaokrąglenie, które schodzi się w narożu z dużym, da się wypełnić tylko razem z nim.
      if (!next) { mixed = small; break; }
      body = next;
      sides = this.skins.add(body, h.sides(body));
    }
    const gates = gatesOf(sides);
    if (!gates) throw new KernelError(TOO_THICK);
    const soft = this.blends(sides);
    const big = soft.filter((x) => x.r > t * (1 + 1e-3));
    // Ściana, w którą przechodzi duże zaokrąglenie, nie ma ostrego brzegu, od którego dałoby się odmierzyć ściankę. Otwiera się ją osobno, dokładnie po jej obrysie.
    const doors = gates.filter((g) => big.some((x) => this.smooth(g, x.side)));
    const free = gates.filter((g) => !doors.includes(g));
    if (doors.some((g) => sides.some((x) => x !== g && h.touching(g, x) && !big.some((b) => b.side === x && this.smooth(g, x))))) throw new KernelError(TOO_ROUND);
    const outer = sides.filter((x) => !free.includes(x));
    // Naroże, w którym schodzą się różne promienie, to swobodna łata. Zaokrąglone od nowa bywa cieńsze od reszty, i lepiej to przyjąć niż odmówić.
    const typeOf = (x: Side) => s.use(new oc.BRepAdaptor_Surface(s.use(oc.TopoDS.Face(x.face)), true)).GetType();
    const corners = outer.some((x) => FREE.some((q) => oc.GeomAbs_SurfaceType[q] === typeOf(x)));
    const flats = outer.filter((x) => typeOf(x) === oc.GeomAbs_SurfaceType.GeomAbs_Plane);
    let loose = null as { x: TopoDS_Shape; d: number } | null;
    const checked = (rough: TopoDS_Shape | null) => {
      const x = rough && this.rounded(rough, big, t);
      if (!x || this.folded(x)) return null;
      if (this.apart(x, outer, t)) return x;
      // Cieńsze może być tylko naroże i końce zaokrągleń, które do niego dochodzą. Płaskie ściany mają pełną grubość.
      if (corners && !loose && flats.length && this.apart(x, flats, t)) { const d = this.distance(x, outer); if (d > t * 0.8 && d < t) loose = { x, d }; }
      return null;
    };
    let inner = mixed.length ? null : this.offset(body, free, outer, t);
    if (!inner) { const out = new Set([...soft.map((x) => x.side), ...mixed]); inner = tried(() => checked(this.common(body, sides.filter((x) => !out.has(x)), free, t))); }
    if (!inner && (big.length || mixed.length)) inner = tried(() => {
      const sharp = this.filled(body, sides, [...new Set([...soft.map((x) => x.side), ...mixed])], t);
      const again = sharp && this.skins.add(sharp, h.sides(sharp));
      const opened = again && gatesOf(again, free);
      return opened ? checked(this.offset(sharp, opened, again.filter((x) => !opened.includes(x)), t)) : null;
    });
    if (!inner && loose) { inner = loose.x; this.thinnest = loose.d; }
    if (!inner) throw new KernelError(big.length ? TOO_ROUND : TOO_THICK);
    for (const g of doors) {
      const n = this.outward(g, g.edges[0]!.pts[0]!).n;
      if (s.use(new oc.BRepAdaptor_Surface(s.use(oc.TopoDS.Face(g.face)), true)).GetType() !== oc.GeomAbs_SurfaceType.GeomAbs_Plane) throw new KernelError(TOO_ROUND);
      inner = h.cut(inner, [s.use(s.use(new oc.BRepPrimAPI_MakePrism(g.face, s.use(new oc.gp_Vec(-n.x * t * 1.05, -n.y * t * 1.05, -n.z * t * 1.05)))).Shape())], 'BRepAlgoAPI_Fuse');
    }
    return { body: inner, reaches: (x) => this.distance(x, gates) < t * 1e-3 };
  }

  /**
   * Wnętrze bryły wypukłej: część wspólna wszystkich jej ścian przedłużonych i odsuniętych do środka. null, gdy bryła nie jest wypukła
   * albo ma ścianę, której nie umiemy przedłużyć.
   */
  private common(body: TopoDS_Shape, walls: readonly Side[], gates: readonly Side[], t: number): TopoDS_Shape | null {
    const { h } = this;
    const { k } = h;
    const { oc, s } = k;
    const [mid, far] = h.middle(body);
    const slack = k.detail(body).sag * 2;
    const { pos } = k.triangles(body);
    const points = Array.from({ length: pos.length / 3 }, (_, i): Vec3 => ({ x: pos[i * 3]!, y: pos[i * 3 + 1]!, z: pos[i * 3 + 2]! }));
    const zero = { x: 0, y: 0, z: 0 };
    const shifted = (x: TopoDS_Shape, by: Vec3) => k.moved(x, [1, 0, 0, 0, 1, 0, 0, 0, 1, by.x, by.y, by.z]);
    let out: TopoDS_Shape = s.use(s.use(new oc.BRepPrimAPI_MakeBox(k.point(mid.x - far, mid.y - far, mid.z - far), far * 2, far * 2, far * 2)).Shape());
    const seen = new Set<string>();
    for (const x of walls) {
      const deep = gates.includes(x) ? 0 : t;
      const wall = h.beyond(x.face, { at: mid, dir: { x: 0.36, y: 0.48, z: 0.8 } } as Feature, far, true);
      if (!wall) return null;
      if (seen.has(wall.key)) continue;
      seen.add(wall.key);
      const type = s.use(new oc.BRepAdaptor_Surface(s.use(oc.TopoDS.Face(x.face)), true)).GetType();
      let [tool, inside] = [wall.body, true];
      if (type === oc.GeomAbs_SurfaceType.GeomAbs_Plane) {
        const { n, mid: p } = this.outward(x, this.skins.main(x).mid);
        if (points.some((q) => dot3(minus(q, p), n) > slack)) return null;
        tool = shifted(wall.body, walk(zero, n, -deep));
        inside = wall.has(walk(p, n, -far * 1e-3));
      } else {
        const round = h.roundOf(x.face, far * 1e-6);
        const cone = round ? null : h.funnelOf(x.face);
        if (round ? round.inner || !(round.r > deep * (1 + 1e-6)) || points.some((q) => size(cross3(minus(q, round.o), round.d)) > round.r + slack)
          : !cone || !h.holds(x.face) || points.some((q) => { const l = dot3(minus(q, cone.at), cone.dir); return size(cross3(minus(q, cone.at), cone.dir)) * Math.cos(cone.half) - l * Math.sin(cone.half) > slack; })) return null;
        if (round) tool = s.use(s.use(new oc.BRepPrimAPI_MakeCylinder(s.use(new oc.gp_Ax2(k.point(round.o.x - round.d.x * far * 2, round.o.y - round.d.y * far * 2, round.o.z - round.d.z * far * 2), s.use(new oc.gp_Dir(round.d.x, round.d.y, round.d.z)))), round.r - deep, far * 4)).Shape());
        else if (cone) tool = shifted(wall.body, walk(zero, cone.dir, deep / Math.sin(cone.half)));
      }
      out = h.cut(out, [tool], inside ? 'BRepAlgoAPI_Common' : 'BRepAlgoAPI_Cut');
      if (h.solids(out).length !== 1) return null;
    }
    return k.isValid(out) && k.volume(out) < k.volume(body) ? out : null;
  }

  /** Najmniejsza odległość brył. Pomiar całości silnikowi czasem się nie udaje i wtedy idzie ściana po ścianie. */
  private distance(a: TopoDS_Shape, outer: readonly Side[]): number {
    const { h } = this;
    const { oc, s } = h.k;
    const exact = (x: TopoDS_Shape, y: TopoDS_Shape): number | null => { try { const d = s.use(new oc.BRepExtrema_DistShapeShape(x, y)); return d.IsDone() ? d.Value() : null; } catch { return null; } };
    const all = exact(a, h.k.compound(outer.map((x) => x.face)));
    if (all !== null) return all;
    // Dla opornej pary ścian zostaje przybliżenie z siatki.
    const rough = (x: Side, y: Side) => this.skins.of(x).reduce((d, p) => this.skins.of(y).reduce((e, q) => Math.min(e, awayFrom(p.mid, q)), d), Infinity);
    return this.skins.add(a, h.sides(a)).reduce((d, x) => outer.reduce((e, y) => Math.min(e, exact(x.face, y.face) ?? rough(x, y)), d), Infinity);
  }

  /**
   * Czy odsunięta łata zawija się sama na siebie? Dzieje się tak w narożu, w którym zewnętrzna jest zakrzywiona ciaśniej niż grubość ścianki.
   * Bryła uchodzi wtedy za poprawną i ma dobrą grubość, ale każde następne cięcie w tym miejscu się gubi.
   */
  private folded(shape: TopoDS_Shape): boolean {
    const { k } = this.h;
    const { oc, s } = k;
    const n = 24;
    for (const f of k.each(shape, 'FACE')) {
      const g = s.use(new oc.BRepAdaptor_Surface(s.use(oc.TopoDS.Face(f)), true));
      if (g.GetType() !== oc.GeomAbs_SurfaceType.GeomAbs_OffsetSurface) continue;
      const [u, v, du, dv] = [g.FirstUParameter(), g.FirstVParameter(), (g.LastUParameter() - g.FirstUParameter()) / n, (g.LastVParameter() - g.FirstVParameter()) / n];
      const at = Array.from({ length: n + 1 }, (_, i) => Array.from({ length: n + 1 }, (_, j): Vec3 => { const p = s.use(g.Value(u + du * i, v + dv * j)); return { x: p.X(), y: p.Y(), z: p.Z() }; }));
      const normal = (i: number, j: number) => cross3(minus(at[i + 1]![j]!, at[i]![j]!), minus(at[i]![j + 1]!, at[i]![j]!));
      for (let i = 0; i < n; i++) for (let j = 0; j + 1 < n; j++) if (dot3(normal(i, j), normal(i, j + 1)) < 0 || dot3(normal(j, i), normal(j + 1, i)) < 0) return true;
    }
    return false;
  }

  /** Czy wnętrze jest wszędzie oddalone od zewnętrznych ścian dokładnie o grubość ścianki? */
  private apart(inner: TopoDS_Shape, outer: readonly Side[], t: number): boolean { return Math.abs(this.distance(inner, outer) - t) < t * 2e-3; }

  /** Czy ściany gładko przechodzą jedna w drugą? Kierunki pochodzą z siatki, więc na łuku różnią się o parę stopni. */
  private smooth(a: Side, b: Side): boolean {
    return a.edges.some((e) => { const p = e.pts[Math.floor(e.pts.length / 2)]!; return b.edges.some((g) => g.edge.IsSame(e.edge)) && dot3(this.outward(a, p).n, this.outward(b, p).n) > 0.98; });
  }

  /**
   * Wypukłe zaokrąglenia: łuki, które gładko przechodzą w co najmniej dwie sąsiednie ściany. Naroże, w którym schodzą się różne promienie,
   * bywa powierzchnią bez nazwy; należy do zaokrągleń, które się w nim spotykają.
   */
  private blends(sides: readonly Side[]): { side: Side; r: number }[] {
    const next = (x: Side) => sides.filter((y) => y !== x && this.smooth(x, y));
    const round = sides.flatMap((side) => { const r = this.bend(side); return r !== null && next(side).length > 1 ? [{ side, r }] : []; });
    const { oc, s } = this.h.k;
    const kinds = oc.GeomAbs_SurfaceType;
    const named: unknown[] = [kinds.GeomAbs_Plane, kinds.GeomAbs_Cylinder, kinds.GeomAbs_Cone, kinds.GeomAbs_Sphere, kinds.GeomAbs_Torus];
    const patches = sides.filter((x) => !named.includes(s.use(new oc.BRepAdaptor_Surface(s.use(oc.TopoDS.Face(x.face)), true)).GetType())).flatMap((side) => {
      const around = round.filter((x) => this.smooth(side, x.side));
      return around.length > 1 ? [{ side, r: Math.max(...around.map((x) => x.r)) }] : [];
    });
    return [...round, ...patches];
  }

  /** Ostre wnętrze z krawędziami zaokrąglonymi tak, że razem z zaokrągleniami na zewnątrz dają stałą grubość. */
  private rounded(inner: TopoDS_Shape, big: readonly { side: Side; r: number }[], t: number): TopoDS_Shape | null {
    const { h } = this;
    const { k } = h;
    const { oc, s } = k;
    if (!big.length) return inner;
    try {
      const parts = h.solids(inner).map((part) => {
        const make = s.use(new oc.BRepFilletAPI_MakeFillet(part, oc.ChFi3d_FilletShape.ChFi3d_Rational));
        const seen: TopoDS_Shape[] = [];
        for (const { edge, pts } of h.sides(part).flatMap((x) => x.edges)) {
          if (seen.some((e) => e.IsSame(edge))) continue;
          seen.push(edge);
          const p = pts[Math.floor(pts.length / 2)]!;
          const mark = s.use(s.use(new oc.BRepBuilderAPI_MakeVertex(k.point(p.x, p.y, p.z))).Vertex());
          const near = big.map((x) => ({ r: x.r, d: s.use(new oc.BRepExtrema_DistShapeShape(mark, x.side.face)).Value() })).reduce((a, b) => (b.d < a.d ? b : a));
          // Ostra krawędź wnętrza leży bliżej zaokrąglenia, niż pozwala ścianka.
          if (near.d < t * (1 - 1e-4)) make.Add(near.r - t, edge);
        }
        if (!make.NbContours()) return part;
        make.Build(k.progress());
        return make.IsDone() ? s.use(make.Shape()) : null;
      });
      if (parts.some((x) => !x)) return null;
      const out = parts.length === 1 ? parts[0]! : k.compound(parts as TopoDS_Shape[]);
      return k.isValid(out) ? out : null;
    } catch (e) {
      if (e instanceof KernelError) throw e;
      return null;
    }
  }

  /** Wnętrze policzone przez silnik; null, gdy się nie udało albo ścianka gdzieś nie ma swojej grubości. */
  private offset(body: TopoDS_Shape, gates: readonly Side[], outer: readonly Side[], t: number): TopoDS_Shape | null {
    const { h } = this;
    const { k } = h;
    const { oc, s } = k;
    try {
      const make = s.use(new oc.BRepOffsetAPI_MakeThickSolid());
      make.MakeThickSolidByJoin(body, k.list(gates.map((x) => x.face)), -t, Math.min(t * 1e-4, 1e-4), oc.BRepOffset_Mode.BRepOffset_Skin, false, false, oc.GeomAbs_JoinType.GeomAbs_Intersection, false, k.progress());
      make.Build(k.progress());
      if (!make.IsDone()) return null;
      const walls = s.use(make.Shape());
      const whole = k.volume(body);
      if (!k.isValid(walls) || !(k.volume(walls) < whole * (1 - 1e-9))) return null;
      // Bez otwartych ścian silnik oddaje od razu samo wnętrze, czasem jako powłokę bez bryły.
      const inner = gates.length ? h.cut(body, [walls]) : h.solids(walls).length ? walls : k.compound([...k.each(walls, 'SHELL')].map((x) => { const y = s.use(s.use(new oc.BRepBuilderAPI_MakeSolid(s.use(oc.TopoDS.Shell(x)))).Solid()); oc.BRepLib.OrientClosedSolid(y); return y; }));
      if (!k.isValid(inner) || !h.solids(inner).length || (gates.length > 0 && Math.abs(k.volume(inner) + k.volume(walls) - whole) > whole * 1e-6)) return null;
      return !this.folded(inner) && this.apart(inner, outer, t) ? inner : null;
    } catch (e) {
      if (e instanceof KernelError) throw e;
      return null;
    }
  }

  /**
   * Zaokrąglenia i fazy, po których we wnętrzu nie ma śladu, bo są mniejsze od ścianki. Silnik nie umie ich odsunąć, a wnętrze jest
   * bez nich takie samo.
   */
  private vanishing(sides: readonly Side[], gates: readonly Side[], t: number): Side[] {
    return sides.filter((x) => {
      if (gates.includes(x)) return false;
      const r = this.bend(x);
      return r === null ? this.narrow(x, sides, gates, t) : r <= t * (1 + 1e-3);
    });
  }

  /** Najmniejszy promień wypukłej ściany: walca, kuli albo rurki torusa. null, gdy to inna ściana albo materiał jest po zewnętrznej stronie. */
  private bend(x: Side): number | null {
    const { k } = this.h;
    const { oc, s } = k;
    const f = s.use(new oc.BRepAdaptor_Surface(s.use(oc.TopoDS.Face(x.face)), true));
    const [type, kinds] = [f.GetType(), oc.GeomAbs_SurfaceType];
    const straight = type === kinds.GeomAbs_Cylinder;
    if (!straight && type !== kinds.GeomAbs_Torus && type !== kinds.GeomAbs_Sphere) return null;
    const [u0, u1, v0, v1] = [f.FirstUParameter(), f.LastUParameter(), f.FirstVParameter(), f.LastVParameter()];
    // Walec zakrzywia się wzdłuż pierwszego parametru, a rurka torusa i kula wzdłuż drugiego.
    const at = (i: number): Vec3 => { const q = s.use(straight ? f.Value(u0 + (u1 - u0) * i, (v0 + v1) / 2) : f.Value((u0 + u1) / 2, v0 + (v1 - v0) * i)); return { x: q.X(), y: q.Y(), z: q.Z() }; };
    const [a, b, c] = [at(0.2), at(0.45), at(0.7)];
    const [p, q] = [minus(b, a), minus(c, a)];
    const n = cross3(p, q);
    const n2 = dot3(n, n);
    if (!(n2 > 0)) return null;
    // Środek okręgu przez trzy punkty.
    const w = cross3(n, p);
    const z = cross3(q, n);
    const o = walk(walk(a, z, dot3(p, p) / (2 * n2)), w, dot3(q, q) / (2 * n2));
    const [q0, du, dv] = [k.point(0, 0, 0), s.use(new oc.gp_Vec(0, 0, 0)), s.use(new oc.gp_Vec(0, 0, 0))];
    if (straight) f.D1(u0 + (u1 - u0) * 0.45, (v0 + v1) / 2, q0, du, dv); else f.D1((u0 + u1) / 2, v0 + (v1 - v0) * 0.45, q0, du, dv);
    const out = cross3({ x: du.X(), y: du.Y(), z: du.Z() }, { x: dv.X(), y: dv.Y(), z: dv.Z() });
    const flip = s.use(oc.TopoDS.Face(x.face)).Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED ? -1 : 1;
    return dot3(out, minus(b, o)) * flip > 0 ? size(minus(b, o)) : null;
  }

  /** Kierunek na zewnątrz ściany w pobliżu punktu i środek trójkąta, który tam leży. */
  private outward(x: Side, p: Vec3): { n: Vec3; mid: Vec3 } {
    const l = this.skins.of(x).reduce((best, q) => (awayFrom(p, q) < awayFrom(p, best) - 1e-12 ? q : best));
    const n = cross3(minus(l.p[1], l.p[0]), minus(l.p[2], l.p[0]));
    return { n: { x: n.x / l.size, y: n.y / l.size, z: n.z / l.size }, mid: l.mid };
  }

  /**
   * Czy z fazy po odsunięciu nic by nie zostało? Każda wypukła krawędź cofa się w głąb ściany tym bardziej, im ostrzejszy jest za nią
   * zakręt. Przy otwartej ścianie liczy się, czy faza zmieści się w grubości ścianki: wtedy po prostu ścina jej róg.
   */
  private narrow(x: Side, sides: readonly Side[], gates: readonly Side[], t: number): boolean {
    const { h } = this;
    const { oc, s } = h.k;
    const [type, kinds] = [s.use(new oc.BRepAdaptor_Surface(s.use(oc.TopoDS.Face(x.face)), true)).GetType(), oc.GeomAbs_SurfaceType];
    if (type !== kinds.GeomAbs_Plane && type !== kinds.GeomAbs_Cone) return false;
    const edges = x.edges.flatMap((e) => {
      const i = Math.floor(e.pts.length / 2);
      const p = e.pts[i]!;
      const other = sides.find((y) => y !== x && y.edges.some((g) => g.edge.IsSame(e.edge)));
      const along = minus(p, e.pts[i - 1]!);
      const l = size(along);
      if (!other || !(l > 0)) return [];
      const [{ n, mid }, { n: m }] = [this.outward(x, p), this.outward(other, p)];
      let into = cross3(n, { x: along.x / l, y: along.y / l, z: along.z / l });
      if (dot3(minus(mid, p), into) < 0) into = { x: -into.x, y: -into.y, z: -into.z };
      const angle = Math.acos(Math.max(-1, Math.min(1, dot3(n, m))));
      const chord = minus(e.pts.at(-1)!, e.pts[0]!);
      // Kierunki z siatki są na łuku niedokładne, więc gładkie przejścia odpadają z zapasem.
      const convex = dot3(m, into) < 0 && angle > 0.12;
      return [{ e, p, n, into, angle, convex, gate: gates.includes(other), straight: size(cross3(chord, along)) < size(chord) * l * 1e-6 && size(chord) > 0 }];
    });
    const gate = edges.find((g) => g.gate);
    const deep = ({ into, angle, convex, gate: open }: (typeof edges)[number]) => (open || angle < 0.12 ? 0 : !convex ? -t * Math.tan(angle / 2) : gate && dot3(into, gate.into) < -0.8 ? (t * 0.999) / Math.sin(angle) : t * Math.tan(angle / 2));
    // Naprzeciw siebie muszą leżeć ściany, które się schylają: dwie równoległe to cienka ścianka, a nie ścięte naroże.
    const pairs = edges.flatMap((a, i) => edges.slice(i + 1).filter((b) => (a.convex || a.gate) && (b.convex || b.gate) && !(a.gate && b.gate) && dot3(a.into, b.into) < -0.45).map((b) => [a, b] as const));
    if (!pairs.some(([a, b]) => a.angle + b.angle < Math.PI - 1e-3)) return false;
    if (type === kinds.GeomAbs_Plane && edges.every((g) => g.straight)) {
      // Wielokąt z bokami cofniętymi o swoje odległości: pusty znaczy, że ściana znika.
      const { p: o, n, into: u } = edges[0]!;
      const w = cross3(n, u);
      const far = edges.reduce((d, g) => Math.max(d, ...g.e.pts.map((q) => size(minus(q, o)))), 0) * 2;
      let poly = [[-far, -far], [far, -far], [far, far], [-far, far]] as [number, number][];
      for (const g of edges) {
        const [a, b] = [dot3(g.into, u), dot3(g.into, w)];
        const c = dot3(minus(g.p, o), g.into) + deep(g) * (1 + 1e-6);
        const side = ([px, py]: [number, number]) => px * a + py * b - c;
        poly = poly.flatMap((q, i): [number, number][] => { const r = poly[(i + 1) % poly.length]!; const [d0, d1] = [side(q), side(r)]; const cut: [number, number][] = d0 * d1 < 0 ? [[q[0] + ((r[0] - q[0]) * d0) / (d0 - d1), q[1] + ((r[1] - q[1]) * d0) / (d0 - d1)]] : []; return d0 >= 0 ? [q, ...cut] : cut; });
      }
      return poly.length < 3;
    }
    // Pas między dwoma łukami: szerokość to najkrótsza droga od środka jednej krawędzi do drugiej w głąb ściany.
    return pairs.some(([a, b]) => {
      const line = h.sample(b.e.edge, 24);
      const wide = line.slice(1).reduce((d, q, i) => { const c = line[i]!; const u = minus(q, c); const k = Math.max(0, Math.min(1, dot3(minus(a.p, c), u) / (dot3(u, u) || 1))); const w = minus(walk(c, u, k), a.p); return dot3(w, a.into) > size(w) * 0.9 ? Math.min(d, size(w)) : d; }, Infinity);
      return wide < (deep(a) + deep(b)) * (1 + 1e-6);
    });
  }

  /** Bryła z narożami wypełnionymi do ostrych krawędzi: sąsiednie ściany przedłużone do przecięcia. null, gdy się nie schodzą. */
  private filled(body: TopoDS_Shape, sides: readonly Side[], small: readonly Side[], t: number): TopoDS_Shape | null {
    const { h } = this;
    const { k } = h;
    const { oc, s } = k;
    const [, far] = h.middle(body);
    const rest = [...small];
    const added: TopoDS_Shape[] = [];
    while (rest.length) {
      const group = [rest.shift()!];
      for (let i = 0; i < group.length; i++) for (const y of rest.filter((z) => h.touching(group[i]!, z))) { group.push(y); rest.splice(rest.indexOf(y), 1); }
      const near = sides.filter((x) => !small.includes(x) && group.some((y) => h.touching(x, y)));
      const box = s.use(new oc.Bnd_Box());
      oc.BRepBndLib.Add(k.compound(group.map((x) => x.face)), box, false);
      box.Enlarge(t * 3);
      const [lo, hi] = [s.use(box.CornerMin()), s.use(box.CornerMax())];
      const [mid, span] = [{ x: (lo.X() + hi.X()) / 2, y: (lo.Y() + hi.Y()) / 2, z: (lo.Z() + hi.Z()) / 2 }, { x: hi.X() - lo.X(), y: hi.Y() - lo.Y(), z: hi.Z() - lo.Z() }];
      const block = s.use(s.use(new oc.BRepPrimAPI_MakeBox(lo, span.x, span.y, span.z)).Shape());
      let cells = h.solids(h.cut(block, [body]));
      // Naroże to te kawałki pustki, których któraś ściana leży na usuwanej. Pozostałe najwyżej stykają się z nią wzdłuż linii.
      const skin: Triangle[] = group.flatMap((x) => this.skins.of(x));
      const slack = Math.max(...group.map((x) => this.bend(x) ?? 0)) * 0.008 + t * 1e-3;
      const touches = (c: TopoDS_Shape) => { const l = this.skins.add(c, h.sides(c)); return l.some((x) => { if (!this.skins.of(x).length) return false; const p = this.skins.main(x).mid; return skin.some((q) => awayFrom(p, q) < slack); }); };
      const seen = new Set<string>();
      for (const x of near) {
        const wall = h.extended(x.face, { at: mid, dir: { x: 0, y: 0, z: 1 } } as Feature, far);
        if (!wall) return null;
        if (seen.has(wall.key)) continue;
        seen.add(wall.key);
        // Gdy usuwane ściany leżą w całości po jednej stronie sąsiedniej, po drugiej stronie naroża nie ma.
        const [some, all] = [skin.some((q) => wall.has(q.mid)), skin.every((q) => wall.has(q.mid))];
        cells = cells.flatMap((c) => [...(all ? [] : h.solids(h.cut(c, [wall.body]))), ...(some ? h.solids(h.cut(c, [wall.body], 'BRepAlgoAPI_Common')) : [])]);
        if (cells.length > 12) cells = cells.filter(touches);
      }
      const own = cells.filter(touches);
      if (!own.length) return null;
      // Kawałek, który sięga brzegu prostopadłościanu, nie jest zamknięty: sąsiednie ściany się nie schodzą.
      const edge = t * 1e-3;
      if (own.some((c) => h.sides(c).some((x) => x.edges.some((e) => e.pts.some((p) => p.x < lo.X() + edge || p.y < lo.Y() + edge || p.z < lo.Z() + edge || p.x > hi.X() - edge || p.y > hi.Y() - edge || p.z > hi.Z() - edge))))) return null;
      added.push(...own);
    }
    const out = this.tidied(h.cut(body, added, 'BRepAlgoAPI_Fuse'));
    return k.isValid(out) && h.solids(out).length === h.solids(body).length && k.volume(out) > k.volume(body) ? out : null;
  }
}
