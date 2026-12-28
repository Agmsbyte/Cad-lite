import type { TopoDS_Shape } from 'replicad-opencascadejs';
import { cross3, dot3 } from '../document/looks';
import { withIds } from '../document/features';
import type { Cover, Feature, Shape } from '../document/types';
import { insideLoops } from '../geometry/clip';
import { type Curve, type Path, arcFrom3, distanceTo, flattenPath, pathCurves, seg, signedArea } from '../geometry/curves';
import { I3, type Vec3, isSimilarity3, shift3 } from '../geometry/mat3d';
import { offsetPath } from '../geometry/offset';
import { allRegions } from '../geometry/region';
import { type Vec, dist } from '../geometry/vec';
import { Skins, awayFrom } from './facets';
import type { Holes, Side } from './holes';
import { type FitNote, KernelError, type Lid, type Placed } from './protocol';
import type { Shells } from './shells';

const minus = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const unit3 = (a: Vec3): Vec3 => { const l = Math.hypot(a.x, a.y, a.z); return { x: a.x / l, y: a.y / l, z: a.z / l }; };

/** Obrys odsunięty na zewnątrz albo, przy ujemnej odległości, do środka. Może się rozpaść na części albo zniknąć. */
export function shifted(path: Path, by: number, crumb: number): Path[] {
  if (Math.abs(by) < 1e-12) return [path];
  // Obrys obiega w lewo, więc środek ma po lewej stronie.
  const left = signedArea(pathCurves(path)) > 0 ? -by : by;
  // Tam, gdzie łuk zastępujący krzywą nie jest idealnie styczny do boku, zostają okruchy krótsze niż włos.
  return offsetPath(path, left).filter((x) => x.closed).map((x) => ({ ...x, pts: x.pts.filter((p, i) => dist(p, x.pts[(i + 1) % x.pts.length]!) > crumb) })).filter((x) => x.pts.length > 1);
}

/** Krzywa zastąpiona łukami, które odbiegają od niej najwyżej o tol. */
export function fitted(at: (t: number) => Vec, t0: number, t1: number, tol: number, depth = 0): Curve[] {
  const [a, m, b] = [at(t0), at((t0 + t1) / 2), at(t1)];
  const one = arcFrom3(a, m, b) ?? seg(a, b);
  const off = Math.max(...[0.125, 0.25, 0.375, 0.625, 0.75, 0.875].map((q) => distanceTo(one, at(t0 + (t1 - t0) * q))));
  if (depth >= 7 || (depth > 0 || dist(a, b) > tol) && off <= tol) return [one];
  return [...fitted(at, t0, (t0 + t1) / 2, tol, depth + 1), ...fitted(at, (t0 + t1) / 2, t1, tol, depth + 1)];
}

const FAILED = 'Nie udało się zrobić pokrywy tego otwarcia. Zmień wymiary rantu albo zrób samą płytę';
/** Płaski brzeg dookoła otwarcia: jego obrys, otwarcie, punkt na płaszczyźnie i kierunek na zewnątrz. */
export interface Rim { readonly outline: TopoDS_Shape; readonly opening: TopoDS_Shape; readonly o: Vec3; readonly n: Vec3; readonly tol: number }

/**
 * Pokrywa otwarcia: płyta z obrysem brzegu i rant, który wchodzi do środka. Rant jest prosty, więc jego obrys bierze się z miejsca,
 * w którym się kończy: tam widać i pochylone ścianki, i słupki, które sięgają pod pokrywę.
 */
export class Lids {
  private readonly skins: Skins;
  constructor(private readonly h: Holes, private readonly shells: Shells) { this.skins = new Skins(h.k); }

  cover(a: Placed, spec: Lid, face?: number): Shape {
    const { h } = this;
    const { k } = h;
    if (!isSimilarity3(a.m)) throw new KernelError('Ta bryła jest rozciągnięta nierówno i nie nadaje się do tej operacji');
    this.checked(spec);
    const scale = Math.hypot(a.m[0], a.m[1], a.m[2]);
    const own: Lid = { plate: spec.plate / scale, height: spec.height / scale, width: spec.width / scale, gap: spec.gap / scale };
    const shape = k.load(a.brep);
    const rim = this.rim(a, shape, this.skins.add(shape, h.sides(shape)), face);
    const { top, ring } = this.parts(a, shape, rim, own);
    return { ...k.solid(ring ? this.joined(top, ring) : top), cover: this.memory(rim, own, ring) };
  }

  /** Pokrywa po zmianie skorupy albo swoich wymiarów, w układzie skorupy. To, co dorobiono na płycie, zostaje; wymienia się rant, a płytę tylko wtedy, gdy musi być inna. */
  refit(a: Placed, b: Placed, spec: Lid): { shape: Shape; notes: FitNote[] } {
    const { h } = this;
    const { k } = h;
    this.checked(spec);
    const old = b.cover!;
    const shape = k.load(a.brep);
    const centre = (x: Rim) => k.centre(x.outline);
    const away = (x: Rim) => { const d = minus(centre(x), old.at); return Math.hypot(d.x, d.y, d.z); };
    const rims = this.rims(shape, h.sides(shape)).filter((x) => dot3(x.n, old.n) > 1 - 1e-6 && Math.abs(dot3(minus(x.o, old.at), old.n)) < x.tol * 10);
    if (!rims.length) throw new KernelError('Brzeg, na którym leży pokrywa, jest przerwany albo go nie ma. Zrób pokrywę od nowa');
    const rim = rims.reduce((x, y) => (away(y) < away(x) ? y : x));
    const { top, ring } = this.parts(a, shape, rim, spec);
    const lid = k.load(b.brep);
    const known = withIds(b.features ?? []);
    const notes: FitNote[] = [];
    const before = old.ring ? k.load(old.ring) : null;
    const bare = before ? this.shells.tidied(h.cut(lid, h.solids(before))) : lid;
    if (before && k.volume(lid) - k.volume(bare) < k.volume(before) * (1 - 1e-3)) notes.push('rim');
    const cover = this.memory(rim, spec, ring);
    if (Math.abs(spec.plate - old.plate) < rim.tol && Math.abs(cover.area - old.area) < old.area * 1e-6) return { shape: { ...h.finish(ring ? this.joined(bare, ring) : bare, known), cover }, notes };

    // Płyta powstaje od nowa, a otwory i nadlewy wracają na swoje miejsca. Te od góry idą za jej górną powierzchnią.
    if (!this.plain(bare, known, old)) notes.push('plate');
    const up = spec.plate - old.plate;
    const later = known.map((f) => { const { x, y, z } = f.at; const t = (f.kind === 'boss' ? dot3(f.dir, rim.n) : -dot3(f.dir, rim.n)) > 0.5 ? up : 0; return { ...f, at: { x: x + rim.n.x * t, y: y + rim.n.y * t, z: z + rim.n.z * t } }; });
    const fresh = k.solid(ring ? this.joined(top, ring) : top);
    const open = new Map(later.map((f): [number, [number, number]] => [f.id!, [-Infinity, Infinity]]));
    return { shape: { ...(later.length ? this.shells.returned(fresh, later, 0, open) : fresh), cover }, notes };
  }
  /** Czy na płycie nie ma niczego poza jej otworami i nadlewami? */
  private plain(bare: TopoDS_Shape, known: readonly Feature[], old: Cover): boolean {
    const { h } = this;
    const { k } = h;
    try {
      const empty = known.length ? k.load(h.drill({ brep: k.packed(bare), m: I3, features: known }, undefined, [], known.map((f) => f.id!)).brep!) : bare;
      return Math.abs(k.volume(empty) - old.area * old.plate) < old.area * old.plate * 1e-5;
    } catch (e) { if (e instanceof KernelError) return false; throw e; }
  }
  private memory(rim: Rim, { plate, height, width, gap }: Lid, ring: TopoDS_Shape | null): Cover {
    const { k } = this.h;
    return { plate, height, width, gap, at: k.centre(rim.outline), n: rim.n, area: k.surface(rim.outline), ...(ring && { ring: k.packed(ring) }) };
  }
  private joined(top: TopoDS_Shape, ring: TopoDS_Shape): TopoDS_Shape {
    const { h } = this;
    const lid = this.shells.tidied(h.cut(top, h.solids(ring), 'BRepAlgoAPI_Fuse'));
    if (!h.k.isValid(lid) || h.solids(lid).length !== 1) throw new KernelError(FAILED);
    return lid;
  }

  /** Płyta i rant na brzegu skorupy, w jej układzie i jednostkach. Rant jest null, gdy ma wysokość 0. */
  private parts(a: Placed, shape: TopoDS_Shape, rim: Rim, { plate, height, width, gap }: Lid): { top: TopoDS_Shape; ring: TopoDS_Shape | null } {
    const { h } = this;
    const { k } = h;
    const { n } = rim;
    const top = this.raised(rim.outline, n, plate);
    const cut = (x: TopoDS_Shape, tools: readonly TopoDS_Shape[], kind?: 'BRepAlgoAPI_Common' | 'BRepAlgoAPI_Fuse') => {
      try { return h.cut(x, tools, kind); } catch (e) { throw e instanceof KernelError ? new KernelError(FAILED) : e; }
    };
    // Ściany, które leżą dokładnie jedna na drugiej, mylą silnik, więc kolizji szuka się o włos dalej.
    const hair = rim.tol * 10;
    const collides = (x: TopoDS_Shape) => { const both = cut(x, [shape], 'BRepAlgoAPI_Common'); return h.solids(both).length > 0 && k.volume(both) > k.volume(x) * 1e-6; };
    if (collides(k.moved(top, shift3(n.x * hair, n.y * hair, n.z * hair)))) throw new KernelError('Coś wystaje ponad brzeg otwarcia, na przykład słupek, i pokrywa by na nim nie usiadła');
    if (!(height > 0)) return { top, ring: null };

    const deep = height + gap;
    const floors = (column: TopoDS_Shape) => this.floors(column, rim, deep);
    const outline = this.room(a, shape, rim, deep);
    if (!outline) throw new KernelError('Rant jest wyższy niż wnętrze. Zmniejsz jego wysokość');
    const whole = this.raised(outline, n, deep);
    const open = floors(cut(whole, [shape])).map((x) => this.raised(x.face, n, deep));
    if (!open.length) throw new KernelError('Rant jest wyższy niż wnętrze. Zmniejsz jego wysokość');
    // Rant powstaje na płaszczyźnie z odcinków i łuków, bo krzywych po odsunięciu elipsy silnik nie umie potem ciąć.
    const { flat, prism } = this.plane(rim);
    const lifted = (outer: Path, holes: readonly Path[] = []) => prism(outer, holes, height, 0);
    const around = this.path(outline, flat, n);
    // Słupki i żebra, które sięgają pod pokrywę, przerywają rant.
    const posts = h.solids(cut(whole, open)).filter((x) => k.volume(x) > k.volume(whole) * 1e-7).flatMap((x) => floors(x)).map((x) => this.path(x.face, flat, n));
    const thick = 'Rant z tym luzem jest za gruby dla tego otwarcia. Zmniejsz jego grubość albo luz';
    const ringAt = (away: number): TopoDS_Shape => {
      const [out, inside] = [shifted(around, -away, hair), shifted(around, -gap - width, hair)];
      if (!out.length || !inside.length) throw new KernelError(thick);
      let frames: TopoDS_Shape[];
      try {
        frames = out.map((x) => { const loop = flattenPath(x, width / 50); return lifted(x, inside.filter((y) => insideLoops(y.pts[0]!, [loop]))); });
      } catch (e) { throw e instanceof KernelError ? new KernelError(thick) : e; }
      const frame = frames.length === 1 ? frames[0]! : k.compound(frames);
      const ring = posts.length ? cut(frame, posts.flatMap((x) => shifted(x, away, hair)).map((x) => lifted(x))) : frame;
      if (!h.solids(ring).length || !k.isValid(ring) || k.volume(ring) > k.volume(frame) * (1 + 1e-9)) throw new KernelError('Nie udało się zrobić rantu tego otwarcia. Zmień jego wymiary albo zrób samą płytę');
      return ring;
    };
    const ring = ringAt(gap);
    // Rant jest prosty, a wnętrze może mieć coś, co wystaje tylko w połowie jego wysokości.
    if (collides(gap < hair ? ringAt(hair) : ring)) throw new KernelError('Rant zahaczałby o coś w środku. Zmniejsz jego wysokość albo zwiększ luz');
    return { top, ring };
  }
  private checked(spec: Lid): void {
    if (!(spec.plate > 1e-9)) throw new KernelError('Grubość płyty musi być większa od zera');
    if (!(spec.height >= 0) || (spec.height > 0 && !(spec.width > 1e-9))) throw new KernelError('Grubość rantu musi być większa od zera');
    if (!(spec.gap >= 0)) throw new KernelError('Luz nie może być ujemny');
  }

  /** Układ na płaszczyźnie brzegu. prism to graniastosłup od głębokości deep do up nad brzegiem. */
  plane(rim: Rim): { flat: (p: Vec3) => Vec; at: (p: Vec) => Vec3; prism: (outer: Path, holes: readonly Path[], deep: number, up: number) => TopoDS_Shape } {
    const { k } = this.h;
    const { o, n } = rim;
    const u = unit3(cross3(Math.abs(n.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 }, n));
    const w = cross3(n, u);
    const face = (outer: Path, holes: readonly Path[]) => k.face({ outer: { ...outer, closed: true }, holes: holes.map((x) => ({ ...x, closed: true as const })) });
    return {
      flat: (p) => { const d = minus(p, o); return { x: dot3(d, u), y: dot3(d, w) }; },
      at: (p) => ({ x: o.x + u.x * p.x + w.x * p.y, y: o.y + u.y * p.x + w.y * p.y, z: o.z + u.z * p.x + w.z * p.y }),
      prism: (outer, holes, deep, up) => this.raised(k.moved(face(outer, holes), [u.x, u.y, u.z, w.x, w.y, w.z, n.x, n.y, n.z, o.x - n.x * deep, o.y - n.y * deep, o.z - n.z * deep]), n, deep + up),
    };
  }

  /** Ściany kolumny, które leżą na głębokości deep pod brzegiem. */
  private floors(column: TopoDS_Shape, { o, n, tol }: Rim, deep: number): Side[] {
    return this.skins.add(column, this.h.sides(column)).filter((x) => x.edges.length > 0 && x.edges.every((e) => e.pts.every((p) => Math.abs(dot3(minus(p, o), n) + deep) < tol)));
  }
  /** Obrys wnętrza na głębokości deep; null, gdy jest tam już dno. Skorupa pamięta swoje wnętrze, więc słupki i żebra go nie zmieniają. */
  room(a: Placed, shape: TopoDS_Shape, rim: Rim, deep: number): TopoDS_Shape | null {
    const { h } = this;
    const column = this.raised(rim.opening, rim.n, -deep);
    const { hollow } = a;
    const area = (x: Side) => this.skins.of(x).reduce((sum, t) => sum + t.size, 0);
    const free = this.floors(hollow && !hollow.fixed ? h.cut(column, h.solids(h.k.load(hollow.core)), 'BRepAlgoAPI_Common') : h.cut(column, [shape]), rim, deep);
    return free.length ? this.filled(this.wires(free.reduce((x, y) => (area(y) > area(x) ? y : x)).face).outer, rim.o, rim.n) : null;
  }

  /** Wszystkie płaskie ściany z dziurą w środku, od największego otwarcia. */
  rims(shape: TopoDS_Shape, sides: readonly Side[]): Rim[] {
    const { h } = this;
    const tol = this.tol(shape);
    this.skins.add(shape, sides);
    const size = (x: Rim) => h.k.surface(x.opening);
    return sides.filter((x) => h.flatOf(x.face) && this.wires(x.face).inner.length).map((x) => this.rimOf(x, tol)).sort((x, y) => size(y) - size(x));
  }
  private tol(shape: TopoDS_Shape): number { return Math.max(this.h.k.detail(shape).size * 1e-6, 1e-7) * 10; }
  private rimOf(x: Side, tol: number): Rim {
    const { d, o } = this.h.flatOf(x.face)!;
    const { outer, inner } = this.wires(x.face);
    const n = dot3(d, this.skins.facing(x)) < 0 ? { x: -d.x, y: -d.y, z: -d.z } : d;
    const holes = inner.map((w) => this.filled(w, o, n));
    // W brzegu bywają też otwory na śruby; otwarcie to największa dziura.
    return { outline: this.filled(outer, o, n), opening: holes.reduce((p, q) => (this.h.k.surface(q) > this.h.k.surface(p) ? q : p)), o, n, tol };
  }

  /** Brzeg wskazany albo jedyny, który skorupa pamięta. */
  private rim(a: Placed, shape: TopoDS_Shape, sides: readonly Side[], face?: number): Rim {
    const { h } = this;
    const tol = this.tol(shape);
    let x: Side | undefined;
    if (face !== undefined) {
      x = sides[face];
      if (!x) throw new KernelError('Nie znaleziono wskazanej ściany. Wskaż ją jeszcze raz');
    } else {
      const gates = a.hollow && !a.hollow.fixed ? a.hollow.gates : [];
      if (gates.length !== 1) throw new KernelError(gates.length ? 'Ta skorupa ma kilka otwarć. Wskaż brzeg tego, które ma dostać pokrywę' : 'Wskaż w widoku 3D płaski brzeg dookoła otwarcia');
      const g = gates[0]!;
      const away = (y: Side) => this.skins.of(y).reduce((d, t) => Math.min(d, awayFrom(g, t)), Infinity);
      const near = sides.filter((y) => { const p = h.flatOf(y.face); return !!p && Math.abs(dot3(minus(g, p.o), p.d)) < tol * 10 && this.wires(y.face).inner.length > 0; });
      if (!near.length) throw new KernelError('Brzeg otwarcia jest przerwany albo nie jest płaski, więc pokrywy nie da się na nim położyć');
      x = near.reduce((p, q) => (away(q) < away(p) ? q : p));
    }
    if (!h.flatOf(x.face)) throw new KernelError('Pokrywa kładzie się na płaskim brzegu, a wskazana ściana jest krzywa');
    if (!this.wires(x.face).inner.length) throw new KernelError(this.notched(x, sides, this.skins.facing(x)) ? 'Brzeg otwarcia jest przerwany, więc pokrywy nie da się na nim położyć. Zrób pokrywę przed wycięciem' : 'Ta ściana nie ma otwarcia w środku. Wskaż płaski brzeg dookoła otwarcia');
    return this.rimOf(x, tol);
  }

  /** Czy ściana bez dziury jest mimo to brzegiem naczynia? Wtedy zajmuje małą część swojego obrysu. */
  private notched(x: Side, sides: readonly Side[], n: Vec3): boolean {
    const pts = x.edges.flatMap((e) => e.pts);
    const low = sides.flatMap((y) => y.edges.flatMap((e) => e.pts)).some((p) => dot3(minus(p, pts[0]!), n) < -1e-6);
    const [u, w] = Math.abs(n.z) > 0.9 ? [{ x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }] : [{ x: -n.y, y: n.x, z: 0 }, { x: 0, y: 0, z: 1 }];
    const span = (d: Vec3) => { const l = pts.map((p) => dot3(p, d)); return Math.max(...l) - Math.min(...l); };
    return low && this.h.k.surface(x.face) < span(u) * span(w) * 0.5;
  }

  /** Zewnętrzny obrys płaskiej ściany z odcinków i łuków. */
  path(face: TopoDS_Shape, flat: (p: Vec3) => Vec, n: Vec3): Path {
    const { k } = this.h;
    const { oc, s } = k;
    const size = k.detail(face).size;
    const curves = [...k.each(this.wires(face).outer, 'EDGE')].flatMap((e): Curve[] => {
      const c = s.use(new oc.BRepAdaptor_Curve(s.use(oc.TopoDS.Edge(e))));
      if (c.GetType() === oc.GeomAbs_CurveType.GeomAbs_Line || c.GetType() === oc.GeomAbs_CurveType.GeomAbs_Circle) return k.curveOf(e, flat, n);
      const at = (t: number): Vec => { const p = s.use(c.Value(t)); return flat({ x: p.X(), y: p.Y(), z: p.Z() }); };
      return fitted(at, c.FirstParameter(), c.LastParameter(), size * 1e-5);
    });
    const area = (x: Path) => Math.abs(signedArea(pathCurves(x)));
    const regions = allRegions(curves);
    if (!regions.length) throw new KernelError('Obrysu tego otwarcia nie da się zamknąć');
    return regions.map((x) => x.outer).reduce((x, y) => (area(y) > area(x) ? y : x));
  }

  private wires(face: TopoDS_Shape): { outer: TopoDS_Shape; inner: TopoDS_Shape[] } {
    const { oc, s } = this.h.k;
    const outer = s.use(oc.BRepTools.OuterWire(s.use(oc.TopoDS.Face(face))));
    return { outer, inner: [...this.h.k.each(face, 'WIRE')].filter((w) => !w.IsSame(outer)) };
  }
  /** Płaska ściana wypełniająca pętlę. */
  private filled(wire: TopoDS_Shape, o: Vec3, n: Vec3): TopoDS_Shape {
    const { k } = this.h;
    const { oc, s } = k;
    const p = s.use(new oc.BRepBuilderAPI_MakeWire());
    for (const e of k.each(wire, 'EDGE')) p.Add(s.use(oc.TopoDS.Edge(e)));
    const at = [...k.each(wire, 'EDGE')].map((e) => this.h.sample(s.use(oc.TopoDS.Edge(e)))[0]!)[0]!;
    const depth = dot3(minus(at, o), n);
    const plane = s.use(new oc.gp_Pln(k.point(o.x + n.x * depth, o.y + n.y * depth, o.z + n.z * depth), s.use(new oc.gp_Dir(n.x, n.y, n.z))));
    const make = s.use(new oc.BRepBuilderAPI_MakeFace(plane, s.use(p.Wire()), true));
    if (!make.IsDone()) throw new KernelError('Obrysu tego otwarcia nie da się zamknąć');
    return s.use(make.Face());
  }
  private raised(face: TopoDS_Shape, n: Vec3, by: number): TopoDS_Shape {
    const { oc, s } = this.h.k;
    const solid = s.use(oc.TopoDS.Solid(s.use(s.use(new oc.BRepPrimAPI_MakePrism(face, s.use(new oc.gp_Vec(n.x * by, n.y * by, n.z * by)))).Shape())));
    oc.BRepLib.OrientClosedSolid(solid);
    return solid;
  }
}
