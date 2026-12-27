import type { TopoDS_Shape } from 'replicad-opencascadejs';
import { withIds } from '../document/features';
import { cross3, dot3 } from '../document/looks';
import { inSlot, ribLoop, ribSpec, shapeAt } from '../document/pocket';
import type { Feature, Shape } from '../document/types';
import { I3, type Vec3, isSimilarity3 } from '../geometry/mat3d';
import { isVoid } from './bosses';
import type { Holes, Side } from './holes';
import { KernelError, type Placed } from './protocol';

/** Od której płaszczyzny liczy się kąt: punkt na niej i kierunek w głąb bryły, w którym ściany się zwężają. */
interface Base { readonly o: Vec3; readonly up: Vec3 }
const FAILED = 'Tych ścian nie da się pochylić o taki kąt. Zmniejsz go albo pochyl ściany przed zaokrągleniem krawędzi, które się z nimi stykają';
const walk = (p: Vec3, d: Vec3, t: number): Vec3 => ({ x: p.x + d.x * t, y: p.y + d.y * t, z: p.z + d.z * t });
const minus = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });

interface Triangle { readonly p: readonly [Vec3, Vec3, Vec3]; readonly mid: Vec3; readonly size: number }
const triangles = ({ pos, idx }: Pick<Shape, 'pos' | 'idx'>): Triangle[] => Array.from({ length: idx.length / 3 }, (_, t) => {
  const p = [0, 1, 2].map((k) => { const i = idx[t * 3 + k]! * 3; return { x: pos[i]!, y: pos[i + 1]!, z: pos[i + 2]! }; }) as [Vec3, Vec3, Vec3];
  const n = cross3(minus(p[1], p[0]), minus(p[2], p[0]));
  return { p, mid: { x: (p[0].x + p[1].x + p[2].x) / 3, y: (p[0].y + p[1].y + p[2].y) / 3, z: (p[0].z + p[1].z + p[2].z) / 3 }, size: Math.hypot(n.x, n.y, n.z) };
});
/** Odległość punktu od trójkąta. */
function awayFrom(q: Vec3, { p, size }: Triangle): number {
  const n = cross3(minus(p[1], p[0]), minus(p[2], p[0]));
  const sides = [0, 1, 2].map((i) => [p[i]!, p[(i + 1) % 3]!] as const);
  if (size > 0 && sides.every(([a, b]) => dot3(cross3(minus(b, a), minus(q, a)), n) >= 0)) return Math.abs(dot3(minus(q, p[0]), n)) / size;
  return Math.min(...sides.map(([a, b]) => {
    const [u, w] = [minus(b, a), minus(q, a)];
    const t = Math.max(0, Math.min(1, dot3(u, w) / (dot3(u, u) || 1)));
    const d = minus(q, walk(a, u, t));
    return Math.hypot(d.x, d.y, d.z);
  }));
}

/** Pochylanie ścian gotowej bryły. Na podstawie wymiary zostają, a dalej od niej bryła się zwęża, tak żeby dała się wyjąć z formy. */
export class Tilts {
  constructor(private readonly h: Holes) {}

  /** Numery ścian prostopadłych do podstawy, bez ścian otworów, kieszeni, nadlewów i żeber, bo te mają własne pochylenie. */
  walls(a: Placed, base?: number): number[] {
    const { h } = this;
    const { oc, s } = h.k;
    const shape = h.k.load(a.brep);
    const sides = h.sides(shape);
    const { up } = this.base(a, shape, sides, base);
    const known = withIds(a.features ?? []);
    const tol = this.tol(shape);
    const own = new Set([...h.facesOf(shape, sides, known.filter(isVoid)), ...known.filter((f) => f.kind === 'boss').flatMap((f) => h.bossFaces(sides, f, tol))]);
    return sides.flatMap((x, i) => {
      if (own.has(x)) return [];
      const surface = s.use(new oc.BRepAdaptor_Surface(s.use(oc.TopoDS.Face(x.face)), true));
      const kinds = oc.GeomAbs_SurfaceType;
      const type = surface.GetType();
      if (type !== kinds.GeomAbs_Plane && type !== kinds.GeomAbs_Cylinder) return [];
      const d = s.use(s.use(type === kinds.GeomAbs_Plane ? s.use(surface.Plane()).Axis() : s.use(surface.Cylinder()).Axis()).Direction());
      const k = Math.abs(dot3({ x: d.X(), y: d.Y(), z: d.Z() }, up));
      return (type === kinds.GeomAbs_Plane ? k < 1e-6 : k > 1 - 1e-9) ? [i] : [];
    });
  }

  tilt(a: Placed, faces: readonly number[], angle: number, base?: number): Shape {
    const { h } = this;
    if (!faces.length) throw new KernelError('Wskaż co najmniej jedną ścianę');
    if (!(angle > 1e-6 && angle <= Math.PI / 3 + 1e-9)) throw new KernelError('Kąt pochylenia musi być większy od zera i mieć najwyżej 60°');
    const shape = h.k.load(a.brep);
    const sides = h.sides(shape);
    const picked = [...new Set(faces)].map((i) => sides[i]!);
    if (picked.some((x) => !x)) throw new KernelError('Nie znaleziono wskazanej ściany. Wskaż ją jeszcze raz');
    const plane = this.base(a, shape, sides, base);
    const known = withIds(a.features ?? []);
    const tol = this.tol(shape);
    const ribs = known.filter((f) => f.slot?.rib && Math.abs(dot3(f.dir, plane.up)) > 1 - 1e-9).map((f) => { const mine = h.bossFaces(sides, f, tol); return { f, mine, own: picked.some((x) => mine.includes(x)) }; });
    const rest = picked.filter((x) => !ribs.some((r) => r.mine.includes(x)));
    if (!ribs.length) return this.lean(shape, sides, rest, known, plane, angle);

    // Żebro dochodzi do ścian, które się odsuwają, więc zdejmuje się je i stawia od nowa na pochylonej bryle.
    const next = ribs.map(({ f, own }) => (own ? this.leaned(f, plane, angle) : f));
    try {
      const plain = h.drill({ brep: a.brep, m: I3, features: known }, undefined, [], ribs.map((r) => r.f.id!));
      let now = plain;
      if (rest.length) {
        const bare = h.k.load(plain.brep!);
        const free = h.sides(bare);
        now = this.lean(bare, free, this.matched(shape, rest, bare, free), withIds(plain.features ?? []), plane, angle);
      }
      const order = new Map(known.map((f, i) => [f.id, i]));
      next.forEach((f) => {
        const before = new Set((now.features ?? []).map((x) => x.id));
        const s = f.slot!;
        const shift = rest.length ? Math.abs(dot3(minus(f.at, plane.o), plane.up)) * Math.tan(angle) : 0;
        const [e0, e1] = [0, 1].map((i) => (s.rib!.joined?.[i] ? shift : 0)) as [number, number];
        // Koniec przy ścianie zaczyna się tam, dokąd się ona odsunęła. Wysokości na obu końcach zostają takie, jakie podano.
        const [x0, x1] = [-s.length / 2 - e0, s.length / 2 + e1];
        const spec = ribSpec(x1 - x0, f.d, s.rib!.h, s.draft);
        now = h.drill({ brep: now.brep!, m: I3, ...(now.features && { features: now.features }) }, spec, [{ p: walk(f.at, s.u, (x0 + x1) / 2), dir: f.dir, u: s.u, ...((f.pattern || f.copy) && { tie: { ...(f.pattern && { pattern: f.pattern }), ...(f.copy && { copy: f.copy }) } }) }]);
        now = { ...now, features: now.features!.map((x) => (before.has(x.id) ? x : { ...x, id: f.id! })) };
      });
      return { ...now, features: [...now.features!].sort((x, y) => (order.get(x.id) ?? Infinity) - (order.get(y.id) ?? Infinity)) };
    } catch (e) {
      // Żebra, którego nie da się zdjąć, silnik pochyla razem z bryłą; zostaje wtedy zwykłym materiałem.
      if (ribs.some((r) => r.own) || !(e instanceof KernelError)) throw e;
      return this.lean(shape, sides, rest, known, plane, angle);
    }
  }

  /** Żebro z bokami pochylonymi tak, że na podstawie całej bryły miałoby dotychczasową grubość. */
  private leaned(f: Feature, { o, up }: Base, angle: number): Feature {
    if (dot3(f.dir, up) < 0) throw new KernelError('Żebro zwężałoby się w stronę swojej podstawy. Wybierz podstawę po drugiej stronie');
    const d = f.d - 2 * dot3(minus(f.at, o), up) * (Math.tan(angle) - Math.tan(f.slot!.draft ?? 0));
    if (!(d > f.d * 1e-3)) throw new KernelError('Pochylenie jest za duże na taką wysokość żebra, bo ściany się schodzą. Zmniejsz kąt albo wysokość');
    return { ...f, d, slot: { ...f.slot!, draft: angle, loops: ribLoop(f.slot!.length, d) } };
  }

  /** Te same ściany na bryle bez żeber: ściana, na której leży środek największego trójkąta. */
  private matched(from: TopoDS_Shape, picked: readonly Side[], to: TopoDS_Shape, sides: readonly Side[]): Side[] {
    const { k } = this.h;
    const slack = k.detail(from).sag * 4;
    k.triangles(from);
    k.triangles(to);
    const mesh = sides.map((x) => triangles(k.triangles(x.face)));
    return [...new Set(picked.map((x) => {
      const p = triangles(k.triangles(x.face)).reduce((best, t) => (t.size > best.size ? t : best)).mid;
      const near = mesh.map((l) => l.reduce((d, t) => Math.min(d, awayFrom(p, t)), Infinity));
      const i = near.indexOf(Math.min(...near));
      if (!(near[i]! < slack)) throw new KernelError(FAILED);
      return sides[i]!;
    }))];
  }

  /** Pochyla ściany naraz, bo sąsiednie muszą się przeciąć w nowym miejscu. */
  private lean(shape: TopoDS_Shape, sides: readonly Side[], picked: readonly Side[], known: readonly Feature[], { o, up }: Base, angle: number): Shape {
    const { h } = this;
    const { k } = h;
    const { oc, s } = k;
    const dir = s.use(new oc.gp_Dir(up.x, up.y, up.z));
    const plane = s.use(new oc.gp_Pln(k.point(o.x, o.y, o.z), dir));
    let out: TopoDS_Shape | null = null;
    try {
      const make = s.use(new oc.BRepOffsetAPI_DraftAngle(shape));
      for (const x of picked) {
        make.Add(s.use(oc.TopoDS.Face(x.face)), dir, angle, plane, true);
        if (!make.AddDone()) throw new KernelError('Tej ściany nie da się pochylić. Wskaż ściany boczne: płaskie albo walcowe, prostopadłe do podstawy');
      }
      make.Build(k.progress());
      if (make.IsDone() && this.straight(shape, (e) => s.use(make.ModifiedShape(e)))) out = s.use(make.Shape());
    } catch (e) {
      if (e instanceof KernelError) throw e;
    }
    const before = k.volume(shape);
    if (!out || !k.isValid(out) || !(k.volume(out) > 0) || h.solids(out).length !== h.solids(shape).length || Math.abs(k.volume(out) - before) < before * 1e-12) throw new KernelError(FAILED);
    return h.finish(out, this.renamed(sides, h.sides(out), known, { o, up }, angle, this.tol(shape)));
  }

  private tol(shape: TopoDS_Shape): number { return Math.max(this.h.k.detail(shape).size * 1e-6, 1e-7) * 10; }

  private base(a: Placed, shape: TopoDS_Shape, sides: readonly Side[], face?: number): Base {
    const { oc, s } = this.h.k;
    if (!isSimilarity3(a.m)) throw new KernelError('Ta bryła jest rozciągnięta nierówno i nie nadaje się do tej operacji');
    if (face === undefined) {
      // Podstawą jest spód bryły w rysunku, a kształt ma własny układ, często obrócony.
      const l = Math.hypot(a.m[2], a.m[5], a.m[8]);
      const up = { x: a.m[2] / l, y: a.m[5] / l, z: a.m[8] / l };
      const low = Math.min(...this.lowest(shape, up));
      return { o: walk({ x: 0, y: 0, z: 0 }, up, low), up };
    }
    const x = sides[face];
    if (!x) throw new KernelError('Nie znaleziono wskazanej ściany. Wskaż ją jeszcze raz');
    const side = s.use(oc.TopoDS.Face(x.face));
    const surface = s.use(new oc.BRepAdaptor_Surface(side, true));
    if (surface.GetType() !== oc.GeomAbs_SurfaceType.GeomAbs_Plane) throw new KernelError('Podstawą może być tylko płaska ściana');
    const plane = s.use(surface.Plane());
    const [o, n] = [s.use(plane.Location()), s.use(s.use(plane.Axis()).Direction())];
    // Kierunek na zewnątrz zależy od układu powierzchni i od tego, po której jej stronie jest materiał.
    const out = (plane.Direct() ? 1 : -1) * (side.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED ? -1 : 1);
    return { o: { x: o.X(), y: o.Y(), z: o.Z() }, up: { x: 0 - n.X() * out, y: 0 - n.Y() * out, z: 0 - n.Z() * out } };
  }
  /** Położenia punktów bryły wzdłuż kierunku. */
  private lowest(shape: TopoDS_Shape, up: Vec3): number[] {
    const { pos } = this.h.k.triangles(shape);
    let low = Infinity;
    for (let i = 0; i < pos.length; i += 3) low = Math.min(low, pos[i]! * up.x + pos[i + 1]! * up.y + pos[i + 2]! * up.z);
    return [low];
  }

  /** Ściany, które przy zbyt dużym kącie się minęły, dają krawędzie biegnące w przeciwną stronę niż przedtem. */
  private straight(shape: TopoDS_Shape, now: (e: TopoDS_Shape) => TopoDS_Shape): boolean {
    const { h } = this;
    const { oc, s } = h.k;
    for (const x of h.k.each(shape, 'EDGE')) {
      const e = s.use(oc.TopoDS.Edge(x));
      if (oc.BRep_Tool.Degenerated(e)) continue;
      const next = s.use(oc.TopoDS.Edge(now(x)));
      if (oc.BRep_Tool.Degenerated(next)) return false;
      const [p, q] = [h.sample(e, 8), h.sample(next, 8)];
      for (const [i, j] of [[0, 8], [0, 4], [2, 6], [4, 8]] as const) {
        const [u, w] = [minus(p[j]!, p[i]!), minus(q[j]!, q[i]!)];
        const l = Math.hypot(u.x, u.y, u.z);
        if (l > 1e-9 && !(dot3(u, w) > 0)) return false;
      }
    }
    return true;
  }

  /**
   * Nadlew i kieszeń, których wszystkie ściany się pochyliły, dostają nowy obrys i pochylenie, więc nadal da się je zmieniać.
   * Cecha pochylona tylko z jednej strony nie ma już kształtu, który umiemy opisać, i zostaje zwykłym materiałem.
   */
  private renamed(before: readonly Side[], after: readonly Side[], known: readonly Feature[], { o, up }: Base, angle: number, tol: number): Feature[] {
    return known.flatMap((f) => {
      if (!f.slot || f.slot.rib || f.depth === null) return [f];
      const count = (sides: readonly Side[], g: Feature) => this.h.pocketFaces(sides, g, tol).length;
      const all = count(before, f);
      if (count(after, f) >= all) return [f];
      if (f.slot.use || Math.abs(dot3(f.dir, up) - (f.kind === 'boss' ? 1 : -1)) > 1e-9) return [];
      const level = inSlot(f, walk(f.at, up, dot3(minus(o, f.at), up))).t;
      const by = level * (Math.tan(f.slot.draft ?? 0) - Math.tan(angle));
      const next = shapeAt({ ...f, slot: { ...f.slot, draft: angle } }, by / Math.tan(angle));
      const g = next && { ...f, ...next };
      return g && count(after, g) >= all ? [g] : [];
    });
  }
}
