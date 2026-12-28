import type { OpenCascadeInstance as OC, TopoDS_Edge, TopoDS_Face, TopoDS_Shape, TopoDS_Wire, BRepAdaptor_Surface } from 'replicad-opencascadejs';
import { insertCutout } from '../document/cutout';
import { joinHalves } from '../document/half';
import { joinStrips } from '../document/steps';
import { type Frame, cross3, dot3, project, unproject } from '../document/looks';
import { joinFeatures, moveFeature, crosses, withIds } from '../document/features';
import { acrossOf } from '../document/pocket';
import { BoltedLids } from './bolts';
import { Lids } from './lids';
import { Refits } from './refits';
import { ScrewMaker, belowScrew, throughAxis } from './screws';
import { Shells } from './shells';
import { Tilts } from './tilts';
import type { Feature, Half, HalfLine, Projection, Shape } from '../document/types';
import { type Arc, type Curve, type Path, arc, flatten, isFull, pathCurves, pointAt, reversed, seg, signedArea } from '../geometry/curves';
import { tidy } from '../geometry/tidy';
import { fromBase64, toBase64 } from '../io/base64';
import { type Mat3D, type Vec3, apply3, isSimilarity3, mul3 } from '../geometry/mat3d';
import { allRegions } from '../geometry/region';
import { type Vec, TAU, angleOf, cross, dist, normAngle, sub } from '../geometry/vec';
import { coverOf } from './cover';
import { withoutGhosts } from './ghosts';
import { Holes } from './holes';
import { type Cylinder, type Job, type JobResult, KernelError, type Loop, type Placed, type Profile, isOval } from './protocol';
import { threadLines } from './threadLines';

/** Obiekty silnika żyją poza pamięcią JavaScriptu i trzeba je zwolnić ręcznie. */
class Scope {
  private readonly list: { delete(): void }[] = [];
  use<T>(x: T): T { if (x && typeof (x as { delete?: unknown }).delete === 'function') this.list.push(x as unknown as { delete(): void }); return x; }
  end(): void { for (const x of this.list.reverse()) { try { x.delete(); } catch { /* zwolniony razem z właścicielem */ } } }
}

type Boolean3D = 'Fuse' | 'Cut' | 'Common';

/** Wykonuje jedno zadanie. Niczego nie pamięta między wywołaniami. */
export function runJob(oc: OC, job: Job): JobResult {
  const scope = new Scope();
  try {
    return new Runner(oc, scope).run(job);
  } catch (e) {
    if (e instanceof KernelError) throw e;
    let detail = e instanceof Error ? e.message : String(e);
    try { detail = oc.getExceptionMessage(e as never).filter(Boolean).join(': '); } catch { /* zwykły błąd JavaScriptu */ }
    throw new KernelError(`Silnik 3D nie poradził sobie z tą operacją (${detail.slice(0, 120)})`);
  } finally {
    scope.end();
  }
}

/** Punkt daleko za wszystkim, co może być w rzucie. */
const behind = (p: Vec3, back: Vec3): Vec3 => ({ x: p.x - back.x * 1e9, y: p.y - back.y * 1e9, z: p.z - back.z * 1e9 });
/** Okrąg, w którym widać walec patrząc wzdłuż jego osi. */
interface Round { readonly c: Vec; readonly r: number; readonly tol: number }

export class Runner {
  private readonly holes = new Holes(this);
  private readonly shells = new Shells(this.holes);
  constructor(readonly oc: OC, readonly s: Scope) {}

  run(job: Job): JobResult {
    const { oc, s } = this;
    switch (job.op) {
      case 'extrude': {
        if (!(Math.abs(job.height) > 1e-9)) throw new KernelError('Wysokość musi być różna od zera');
        const dir = s.use(new oc.gp_Vec(0, 0, job.height));
        return { shapes: job.profiles.map((p) => this.solid(s.use(new oc.BRepPrimAPI_MakePrism(this.face(p), dir)).Shape())) };
      }
      case 'revolve': {
        const [a, b] = job.axis;
        if (dist(a, b) < 1e-9) throw new KernelError('Oś obrotu musi mieć dwa różne punkty');
        if (!(Math.abs(job.angle) > 1e-9)) throw new KernelError('Kąt obrotu musi być różny od zera');
        for (const p of job.profiles) checkAxis(p, a, b);
        const u = sub(b, a);
        const axis = s.use(new oc.gp_Ax1(this.point(a.x, a.y, 0), s.use(new oc.gp_Dir(u.x, u.y, 0))));
        // Czwarty argument jest konieczny: wariant z trzema traktuje kąt jak przełącznik i robi pełny obrót.
        const angle = Math.max(-2 * Math.PI, Math.min(2 * Math.PI, job.angle));
        return { shapes: job.profiles.map((p) => this.solid(s.use(new oc.BRepPrimAPI_MakeRevol(this.face(p), axis, angle, false)).Shape())) };
      }
      case 'box':
        positive(job.w, job.d, job.h);
        return { shapes: [this.solid(s.use(new oc.BRepPrimAPI_MakeBox(job.w, job.d, job.h)).Shape())] };
      case 'cylinder':
        positive(job.r, job.h);
        return { shapes: [this.solid(s.use(new oc.BRepPrimAPI_MakeCylinder(job.r, job.h)).Shape())] };
      case 'sphere':
        positive(job.r);
        return { shapes: [this.solid(s.use(new oc.BRepPrimAPI_MakeSphere(job.r)).Shape())] };
      case 'union': return { shapes: [this.combine('union', job.a, job.b)] };
      case 'subtract': return { shapes: [this.combine('subtract', job.a, job.b)] };
      case 'intersect': return { shapes: [this.combine('intersect', job.a, job.b)] };
      case 'fillet': case 'chamfer': return { shapes: [this.shells.kept(job.a, this.soften(job.op, job.a, job.edges, job.size), job.edges)] };
      case 'draft': { const shape = new Tilts(this.holes).tilt(job.a, job.faces, job.angle, job.base); return { shapes: [job.a.hollow ? { ...shape, hollow: { t: job.a.hollow.t, fixed: job.a.hollow.fixed ?? 'draft' } } : shape] }; }
      case 'shell': return this.thin(job.a, () => this.shells.hollow(job.a, job.faces, job.t));
      case 'screw': return { shapes: [new ScrewMaker(this.holes).make(job.mark, job.k)] };
      case 'bolt': return { shapes: new BoltedLids(this.holes, this.shells, new Lids(this.holes, this.shells)).join(job.a, job.b, job) };
      case 'lid': return { shapes: [new Lids(this.holes, this.shells).cover(job.a, job, job.face)] };
      case 'refit': return new Refits(this.holes, this.shells).refit(job);
      case 'reshell': return this.thin(job.a, () => this.shells.changed(job.a, job.t));
      case 'walls': return { faces: new Tilts(this.holes).walls(job.a, job.base) };
      case 'hole': return { shapes: [this.shells.kept(job.a, this.holes.drill(job.a, job.spec, job.spots, job.drop))] };
      case 'survey': return { features: this.surveyed(job.a) };
      case 'recognize': { const shape = this.load(job.a.brep); return { features: this.holes.recognize(shape, job.a.features ?? [], job.a.mesh ?? this.triangles(shape)) }; }
      case 'cylinders': return { cylinders: this.holes.cylinders(this.load(job.a.brep)) };
      case 'project': return { projection: this.opened(job) };
      case 'stepOut': return { text: this.stepOut(job.a, job.toMm) };
      case 'stepIn': return this.stepIn(job.text, job.fromMm);
    }
  }

  point(x: number, y: number, z: number) { return this.s.use(new this.oc.gp_Pnt(x, y, z)); }
  progress() { return this.s.use(new this.oc.Message_ProgressRange()); }

  *each(shape: TopoDS_Shape, kind: 'FACE' | 'WIRE' | 'EDGE' | 'SHELL' | 'SOLID'): Generator<TopoDS_Shape> {
    const { oc, s } = this;
    const e = s.use(new oc.TopExp_Explorer(shape, oc.TopAbs_ShapeEnum[`TopAbs_${kind}`], oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
    for (; e.More(); e.Next()) yield s.use(e.Current());
  }

  isValid(shape: TopoDS_Shape): boolean { return this.s.use(new this.oc.BRepCheck_Analyzer(shape, true, false)).IsValid(); }

  // ── Obrysy ────────────────────────────────────────────────────────────────

  private edge(c: Curve): TopoDS_Edge {
    const { oc, s } = this;
    const at = (t: number) => { const p = pointAt(c, t); return this.point(p.x, p.y, 0); };
    if (c.t === 'seg') return s.use(s.use(new oc.BRepBuilderAPI_MakeEdge(at(0), at(1))).Edge());
    const circ = s.use(new oc.gp_Circ(s.use(new oc.gp_Ax2(this.point(c.c.x, c.c.y, 0), s.use(new oc.gp_Dir(0, 0, c.sweep > 0 ? 1 : -1)))), c.r));
    return s.use(s.use(isFull(c) ? new oc.BRepBuilderAPI_MakeEdge(circ) : new oc.BRepBuilderAPI_MakeEdge(circ, at(0), at(1))).Edge());
  }

  /** Pętla o zadanym kierunku: zewnętrzna przeciwnie do ruchu wskazówek, otwór zgodnie. */
  private wire(path: Loop, ccw: boolean): TopoDS_Wire {
    const { oc, s } = this;
    if (isOval(path)) {
      const [a, b] = [Math.hypot(path.major.x, path.major.y), Math.hypot(path.major.x, path.major.y) * path.ratio];
      if (!(b > 1e-9)) throw new KernelError('Elipsa nie ma pola');
      const axes = s.use(new oc.gp_Ax2(this.point(path.c.x, path.c.y, 0), s.use(new oc.gp_Dir(0, 0, ccw ? 1 : -1)), s.use(new oc.gp_Dir(path.major.x, path.major.y, 0))));
      const edge = s.use(s.use(new oc.BRepBuilderAPI_MakeEdge(s.use(new oc.gp_Elips(axes, a, b)))).Edge());
      return s.use(s.use(new oc.BRepBuilderAPI_MakeWire(edge)).Wire());
    }
    let curves = pathCurves({ ...path, closed: true }).filter((c) => (c.t === 'seg' ? dist(c.a, c.b) : Math.abs(c.sweep) * c.r) > 1e-9);
    const area = signedArea(curves);
    if (curves.length < 1 || !(Math.abs(area) > 1e-12)) throw new KernelError('Obrys nie ma pola albo przecina się sam ze sobą. Wskaż zamknięty kształt');
    // Okrąg złożony z łuków dałby otwór z niepotrzebnymi krawędziami w pionie.
    const [first] = curves;
    if (first?.t === 'arc' && curves.every((c) => c.t === 'arc' && dist(c.c, first.c) < 1e-9 * first.r && Math.abs(c.r - first.r) < 1e-9 * first.r) && Math.abs(Math.abs(curves.reduce((x, c) => x + (c as Arc).sweep, 0)) - TAU) < 1e-9) curves = [arc(first.c, first.r, first.a0, Math.sign(area) * TAU)];
    if (area > 0 !== ccw) curves = curves.map(reversed).reverse();
    const w = s.use(new oc.BRepBuilderAPI_MakeWire());
    for (const c of curves) w.Add(this.edge(c));
    if (!w.IsDone()) throw new KernelError('Obrys nie jest zamknięty');
    return s.use(w.Wire());
  }

  face(p: Profile): TopoDS_Face {
    const { oc, s } = this;
    const plane = s.use(new oc.gp_Pln(this.point(0, 0, 0), s.use(new oc.gp_Dir(0, 0, 1))));
    const make = s.use(new oc.BRepBuilderAPI_MakeFace(plane, this.wire(p.outer, true), true));
    for (const h of p.holes) make.Add(this.wire(h, false));
    if (!make.IsDone()) throw new KernelError('Z tego obrysu nie da się zrobić bryły');
    const face = s.use(make.Face());
    if (!this.isValid(face)) throw new KernelError('Obrys przecina się sam ze sobą albo z otworem');
    return face;
  }

  // ── Składanie ─────────────────────────────────────────────────────────────

  list(shapes: readonly TopoDS_Shape[]) {
    const l = this.s.use(new this.oc.NCollection_List_TopoDS_Shape());
    for (const x of shapes) this.s.use(l.Append(x));
    return l;
  }

  /** Suma, różnica albo część wspólna. */
  combined(kind: Boolean3D, args: readonly TopoDS_Shape[], tools: readonly TopoDS_Shape[], failure: string, fuzz = 0): TopoDS_Shape {
    const { oc, s } = this;
    const x = s.use(new oc[`BRepAlgoAPI_${kind}`]());
    x.SetArguments(this.list(args));
    x.SetTools(this.list(tools));
    if (fuzz) x.SetFuzzyValue(fuzz);
    x.Build(this.progress());
    if (!x.IsDone()) throw new KernelError(failure);
    return s.use(x.Shape());
  }

  /**
   * Bryła, w której szew każdego walca jest prostą. Na ścianie z krzywym szwem silnik potrafi po cichu niczego nie wyciąć.
   * Naprawa to rozcięcie bryły z dala od szwu, oczyszczenie obu połówek i złożenie ich z powrotem.
   */
  uncrooked(shape: TopoDS_Shape): TopoDS_Shape {
    let out = shape;
    for (let i = 0; i < 4; i++) {
      const c = this.crooked(out);
      if (!c) break;
      const next = [0, 0.3, 0.8].reduce<TopoDS_Shape | null>((found, turn) => found ?? this.resewn(out, c, turn), null);
      if (!next) break;
      out = next;
    }
    return out;
  }
  /**
   * Bryła bez zbędnych punktów na okrągłych krawędziach. Po zdjęciu żebra okrąg u podstawy nadlewu bywa pocięty na łuki, których silnik
   * nie skleja, gdy jeden z nich obejmuje większość okręgu. Rozcięcie bryły w środku łuku i złożenie jej z powrotem to usuwa.
   */
  roundedUp(shape: TopoDS_Shape): TopoDS_Shape {
    const count = (x: TopoDS_Shape) => [...this.each(x, 'EDGE')].length;
    let out = shape;
    for (let i = 0; i < 6; i++) {
      const edges = count(out);
      let better: TopoDS_Shape | null = null;
      for (const { o, d, cuts } of this.cutRings(out)) {
        // Gdy środki łuków nie pomogą, zostaje obejść okrąg dookoła; przeciwne kierunki to to samo cięcie.
        const [a, b] = [cuts[0]!, cross3(d, cuts[0]!)];
        const round = Array.from({ length: 12 }, (_, n): Vec3 => { const t = ((n + 0.4) * Math.PI) / 12; const [c, q] = [Math.cos(t), Math.sin(t)]; return { x: a.x * c + b.x * q, y: a.y * c + b.y * q, z: a.z * c + b.z * q }; });
        for (const u of [...cuts, ...round]) {
          const next = this.resewn(out, { o, d, u }, 0);
          if (next && count(next) < edges) { better = next; break; }
        }
        if (better) break;
      }
      if (!better) break;
      out = better;
    }
    return out;
  }
  /** Czy na bryle jest łatka: kawałek walca albo stożka na tej samej powierzchni co ściana obok, z którą silnik go nie skleił? */
  patched(shape: TopoDS_Shape): boolean {
    const tol = Math.max(this.detail(shape).size * 1e-6, 1e-7) * 10;
    const list = this.holes.sides(shape).flatMap((side) => {
      const c = this.holes.roundOf(side.face, tol);
      const k = c ? null : this.holes.funnelOf(side.face);
      return c ? [{ side, o: c.o, d: c.d, r: c.r, half: 0 }] : k ? [{ side, o: k.at, d: k.dir, r: 0, half: k.half }] : [];
    });
    return list.some((a, i) => list.slice(i + 1).some((b) => {
      if (Math.abs(a.r - b.r) > tol || Math.abs(a.half - b.half) > 1e-6 || Math.abs(dot3(a.d, b.d)) < 1 - 1e-9) return false;
      const w = { x: b.o.x - a.o.x, y: b.o.y - a.o.y, z: b.o.z - a.o.z };
      const off = a.half ? w : cross3(w, a.d);
      return Math.hypot(off.x, off.y, off.z) < tol && this.holes.touching(a.side, b.side);
    }));
  }
  /** Pełne okręgi złożone z kilku łuków; cuts to kierunki, w poprzek których warto bryłę rozciąć. */
  private cutRings(shape: TopoDS_Shape): { o: Vec3; d: Vec3; cuts: Vec3[] }[] {
    const { oc, s } = this;
    const cell = this.detail(shape).size * 1e-5;
    const seen: TopoDS_Shape[] = [];
    const rings = new Map<string, { o: Vec3; d: Vec3; arcs: { from: Vec3; mid: Vec3; turn: number }[] }>();
    for (const x of this.each(shape, 'EDGE')) {
      const edge = s.use(oc.TopoDS.Edge(x));
      if (oc.BRep_Tool.Degenerated(edge)) continue;
      const curve = s.use(new oc.BRepAdaptor_Curve(edge));
      if (curve.GetType() !== oc.GeomAbs_CurveType.GeomAbs_Circle || seen.some((e) => e.IsSame(x))) continue;
      seen.push(x);
      const circle = s.use(curve.Circle());
      const [c, a] = [s.use(circle.Location()), s.use(s.use(circle.Axis()).Direction())];
      const sign = a.X() + a.Y() * 1.1 + a.Z() * 1.3 < 0 ? -1 : 1;
      const [o, d] = [{ x: c.X(), y: c.Y(), z: c.Z() }, { x: a.X() * sign, y: a.Y() * sign, z: a.Z() * sign }];
      const key = [o.x, o.y, o.z, circle.Radius()].map((n) => Math.round(n / cell)).concat([d.x, d.y, d.z].map((n) => Math.round(n * 1e5))).join();
      const [t0, t1] = [curve.FirstParameter(), curve.LastParameter()];
      const at = (t: number): Vec3 => { const p = s.use(curve.Value(t)); return { x: p.X() - o.x, y: p.Y() - o.y, z: p.Z() - o.z }; };
      const ring = rings.get(key) ?? { o, d, arcs: [] };
      ring.arcs.push({ from: at(t0), mid: at((t0 + t1) / 2), turn: Math.abs(t1 - t0) });
      rings.set(key, ring);
    }
    return [...rings.values()].filter((r) => r.arcs.length > 1 && Math.abs(r.arcs.reduce((sum, a) => sum + a.turn, 0) - 2 * Math.PI) < 1e-6)
      .map(({ o, d, arcs }) => ({ o, d, cuts: [...arcs].sort((a, b) => a.turn - b.turn).map(({ mid }) => { const l = Math.hypot(mid.x, mid.y, mid.z); const u = cross3(d, mid); return { x: u.x / l, y: u.y / l, z: u.z / l }; }) }));
  }

  /** turn obraca płaszczyznę cięcia wokół osi walca. null, gdy silnik sobie nie poradził albo zmieniła się objętość. */
  private resewn(shape: TopoDS_Shape, { o, d, u: to }: { o: Vec3; d: Vec3; u: Vec3 }, turn: number): TopoDS_Shape | null {
    const { oc, s } = this;
    const box = s.use(new oc.Bnd_Box());
    oc.BRepBndLib.Add(shape, box, false);
    const [lo, hi] = [s.use(box.CornerMin()), s.use(box.CornerMax())];
    const l = Math.hypot(hi.X() - lo.X(), hi.Y() - lo.Y(), hi.Z() - lo.Z()) * 4;
    const t = ((lo.X() + hi.X()) / 2 - o.x) * d.x + ((lo.Y() + hi.Y()) / 2 - o.y) * d.y + ((lo.Z() + hi.Z()) / 2 - o.z) * d.z;
    const v = cross3(d, to);
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    const u = { x: to.x * cos + v.x * sin, y: to.y * cos + v.y * sin, z: to.z * cos + v.z * sin };
    const w = cross3(d, u);
    const size = this.volume(shape);
    const same = (x: TopoDS_Shape) => this.isValid(x) && Math.abs(this.volume(x) - size) < size * 1e-5;
    try {
      const halves = [1, -1].flatMap((side) => {
        // Prostopadłościan leży po jednej stronie płaszczyzny przez oś, w poprzek kierunku do szwu.
        const at = (k: 'x' | 'y' | 'z') => o[k] + d[k] * (t - l / 2) + w[k] * side * (l / 2);
        const axes = s.use(new oc.gp_Ax2(this.point(at('x'), at('y'), at('z')), s.use(new oc.gp_Dir(u.x * side, u.y * side, u.z * side)), s.use(new oc.gp_Dir(d.x, d.y, d.z))));
        const half = s.use(s.use(new oc.BRepPrimAPI_MakeBox(axes, l, l, l)).Shape());
        return [...this.each(this.combined('Common', [shape], [half], ''), 'SOLID')].map((x) => this.simplified(x));
      });
      if (halves.length < 2) return null;
      const joined = this.combined('Fuse', halves.slice(0, 1), halves.slice(1), '');
      const out = this.simplified(joined);
      return same(out) ? out : null;
    } catch { return null; }
  }
  /**
   * Walec, którego szew nie jest prostą. Powstaje po zasypaniu kieszeni przechodzącej przez szew: ściany się sklejają,
   * a szew obiega ślad po kieszeni. u to średni kierunek od osi do szwu.
   */
  private crooked(shape: TopoDS_Shape): { o: Vec3; d: Vec3; u: Vec3 } | null {
    const { oc, s } = this;
    for (const x of this.each(shape, 'FACE')) {
      const surface = s.use(new oc.BRepAdaptor_Surface(s.use(oc.TopoDS.Face(x)), true));
      if (surface.GetType() !== oc.GeomAbs_SurfaceType.GeomAbs_Cylinder) continue;
      const edges = [...this.each(x, 'EDGE')];
      // Krawędź szwu występuje w swojej ścianie dwa razy.
      const seam = edges.filter((e, i) => edges.some((q, j) => j < i && q.IsSame(e)));
      if (seam.length < 2) continue;
      const axis = s.use(s.use(surface.Cylinder()).Axis());
      const xyz = (p: { X(): number; Y(): number; Z(): number }): Vec3 => ({ x: p.X(), y: p.Y(), z: p.Z() });
      const [o, d] = [xyz(s.use(axis.Location())), xyz(s.use(axis.Direction()))];
      const lines = seam.map((e) => this.holes.sample(s.use(oc.TopoDS.Edge(e))));
      const bent = lines.some((l) => { const [a, b] = [l[0]!, l.at(-1)!]; const w = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z }; return Math.abs(dot3(w, d)) < Math.hypot(w.x, w.y, w.z) * (1 - 1e-9); });
      if (!bent) continue;
      const sum = { x: 0, y: 0, z: 0 };
      for (const p of lines.flat()) {
        const t = (p.x - o.x) * d.x + (p.y - o.y) * d.y + (p.z - o.z) * d.z;
        sum.x += p.x - o.x - d.x * t; sum.y += p.y - o.y - d.y * t; sum.z += p.z - o.z - d.z * t;
      }
      const len = Math.hypot(sum.x, sum.y, sum.z);
      if (len > 1e-6) return { o, d, u: { x: sum.x / len, y: sum.y / len, z: sum.z / len } };
    }
    return null;
  }

  private combine(op: 'union' | 'subtract' | 'intersect', a: readonly Placed[], b: readonly Placed[]): Shape {
    const [first, second] = [a, b].map((l) => l.map((p) => this.uncrooked(this.placed(p)))) as [TopoDS_Shape[], TopoDS_Shape[]];
    const apply = (kind: Boolean3D, args: readonly TopoDS_Shape[], tools: readonly TopoDS_Shape[]) => this.combined(kind, args, tools, 'Nie udało się połączyć tych brył. Przesuń jedną z nich odrobinę i spróbuj ponownie');
    const all = [...first, ...second];
    if (all.length < 2 || !first.length) throw new KernelError('Potrzebne są co najmniej dwie bryły');
    if (op === 'subtract' && !second.length) throw new KernelError('Wskaż bryły do odjęcia');
    let out: TopoDS_Shape;
    if (op === 'subtract') out = apply('Cut', first, second);
    else if (op === 'union') out = apply('Fuse', [all[0]!], all.slice(1));
    else out = all.slice(1).reduce((x, y) => apply('Common', [x], [y]), all[0]!);
    if (!this.each(out, 'SOLID').next().value) throw new KernelError(op === 'subtract' ? 'Po odjęciu nic nie zostało' : 'Bryły nie mają części wspólnej');
    const shape = this.unified(out);
    // Odejmowana bryła zabiera materiał, ale swoich otworów nie zostawia.
    const features = joinFeatures((op === 'subtract' ? a : [...a, ...b]).map((p) => (p.features ?? []).map((f) => moveFeature(f, p.m))));
    return this.holes.finish(shape, features);
  }

  /** Bez zbędnych krawędzi: ściany leżące na tej samej powierzchni stają się jedną. */
  unified(shape: TopoDS_Shape): TopoDS_Shape { return this.uncrooked(this.simplified(shape)); }
  private simplified(shape: TopoDS_Shape): TopoDS_Shape {
    const unify = this.s.use(new this.oc.ShapeUpgrade_UnifySameDomain(shape, true, true, false));
    unify.Build();
    return this.s.use(unify.Shape());
  }
  /** Osobna kopia bryły. Nieudane scalanie ścian zmienia bryłę, którą dostało. */
  copied(shape: TopoDS_Shape): TopoDS_Shape { return this.s.use(this.s.use(new this.oc.BRepBuilderAPI_Transform(shape, this.s.use(new this.oc.gp_Trsf()), true, false)).Shape()); }
  /** Skorupa razem z grubością najcieńszego naroża, gdy wyszło cieńsze niż ścianka. */
  private thin(a: Placed, make: () => Shape): JobResult {
    this.shells.thinnest = null;
    const shape = make();
    const least = this.shells.thinnest as number | null;
    return { shapes: [shape], ...(least !== null && { least: least * Math.hypot(a.m[0], a.m[1], a.m[2]) }) };
  }

  /** Środek ciężkości powierzchni. */
  centre(shape: TopoDS_Shape): Vec3 {
    const g = this.s.use(new this.oc.GProp_GProps());
    this.oc.BRepGProp.SurfaceProperties(shape, g, false, false);
    const p = this.s.use(g.CentreOfMass());
    return { x: p.X(), y: p.Y(), z: p.Z() };
  }
  surface(shape: TopoDS_Shape): number {
    const g = this.s.use(new this.oc.GProp_GProps());
    this.oc.BRepGProp.SurfaceProperties(shape, g, false, false);
    return g.Mass();
  }
  volume(shape: TopoDS_Shape): number {
    const g = this.s.use(new this.oc.GProp_GProps());
    this.oc.BRepGProp.VolumeProperties(shape, g, false, false, false);
    return Math.abs(g.Mass());
  }
  compound(shapes: readonly TopoDS_Shape[]): TopoDS_Shape {
    const [build, out] = [this.s.use(new this.oc.TopoDS_Builder()), this.s.use(new this.oc.TopoDS_Compound())];
    build.MakeCompound(out);
    for (const x of shapes) build.Add(out, x);
    return out;
  }
  private surveyed(a: Placed): Feature[] { const shape = this.load(a.brep); return this.holes.survey(shape, a.features ?? [], a.mesh ?? this.triangles(shape)); }

  private placed(p: Placed): TopoDS_Shape { return this.moved(this.load(p.brep), p.m); }

  moved(shape: TopoDS_Shape, m: Mat3D): TopoDS_Shape {
    if (m.every((x, i) => x === (i < 9 && i % 4 === 0 ? 1 : 0))) return shape;
    if (!isSimilarity3(m)) throw new KernelError('Ta bryła jest rozciągnięta nierówno i nie nadaje się do tej operacji');
    const t = this.s.use(new this.oc.gp_Trsf());
    t.SetValues(m[0], m[3], m[6], m[9], m[1], m[4], m[7], m[10], m[2], m[5], m[8], m[11]);
    return this.s.use(this.s.use(new this.oc.BRepBuilderAPI_Transform(shape, t, true, false)).Shape());
  }

  // ── Zapis kształtu ────────────────────────────────────────────────────────

  load(brep: string): TopoDS_Shape {
    const { oc, s } = this;
    const shape = s.use(new oc.TopoDS_Shape());
    try {
      oc.FS.writeFile('/in.bin', fromBase64(brep));
      if (!oc.BinTools.Read(shape, '/in.bin', this.progress()) || shape.IsNull()) throw new Error('pusty');
    } catch { throw new KernelError('Zapisany kształt bryły jest uszkodzony'); }
    return shape;
  }

  /** Sam dokładny kształt, bez siatki. */
  packed(shape: TopoDS_Shape): string { this.oc.BinTools.Write(shape, '/out.bin', this.progress()); return toBase64(this.oc.FS.readFile('/out.bin')); }
  solid(shape: TopoDS_Shape): Shape {
    const { oc } = this;
    if (shape.IsNull() || !this.isValid(shape)) throw new KernelError('Wyszła niepoprawna bryła. Sprawdź, czy obrys się nie przecina');
    // Zapis przed siatką: plik rysunku nie potrzebuje jej drugi raz.
    const brep = this.packed(shape);
    const [v, a] = [this.s.use(new oc.GProp_GProps()), this.s.use(new oc.GProp_GProps())];
    oc.BRepGProp.VolumeProperties(shape, v, false, false, false);
    oc.BRepGProp.SurfaceProperties(shape, a, false, false);
    return { brep, ...this.mesh(shape), volume: Math.abs(v.Mass()), area: a.Mass() };
  }

  private mesh(shape: TopoDS_Shape): Omit<Shape, 'brep'> { return { ...this.triangles(shape), edges: this.edgesOf(shape).map((e) => e.line) }; }

  /** fine: ile razy dokładniej niż do rysowania, np. 0.2. partial pomija ściany, których silnik nie umie zamienić na siatkę. */
  triangles(shape: TopoDS_Shape, fine = 1, partial = false): Pick<Shape, 'pos' | 'idx'> {
    const { oc, s } = this;
    const { sag, turn } = this.detail(shape);
    if (fine < 1) oc.BRepTools.Clean(shape, false);
    s.use(new oc.BRepMesh_IncrementalMesh(shape, sag * fine, false, turn * Math.sqrt(fine), false));

    const pos: number[] = [];
    const idx: number[] = [];
    for (const f of this.each(shape, 'FACE')) {
      const face = s.use(oc.TopoDS.Face(f));
      const loc = s.use(new oc.TopLoc_Location());
      const tri = s.use(oc.BRep_Tool.Triangulation(face, loc, 0));
      if (!tri && partial) continue;
      if (!tri) throw new KernelError('Nie udało się przygotować bryły do wyświetlenia');
      const move = loc.IsIdentity() ? null : s.use(loc.Transformation());
      const base = pos.length / 3 - 1;
      for (let i = 1; i <= tri.NbNodes(); i++) {
        const p = tri.Node(i);
        if (move) p.Transform(move);
        pos.push(p.X(), p.Y(), p.Z());
        p.delete();
      }
      const flip = face.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED;
      for (let i = 1; i <= tri.NbTriangles(); i++) {
        const t = tri.Triangle(i);
        const [a, b, c] = [t.Value(1), t.Value(2), t.Value(3)];
        idx.push(base + a, base + (flip ? c : b), base + (flip ? b : c));
        t.delete();
      }
    }
    return { pos: short(pos), idx };
  }

  /** Dokładność siatki i krawędzi dobrana do wielkości kształtu. */
  detail(shape: TopoDS_Shape): { size: number; sag: number; turn: number } {
    const { oc, s } = this;
    const box = s.use(new oc.Bnd_Box());
    oc.BRepBndLib.Add(shape, box, false);
    const [lo, hi] = [s.use(box.CornerMin()), s.use(box.CornerMax())];
    const size = Math.hypot(hi.X() - lo.X(), hi.Y() - lo.Y(), hi.Z() - lo.Z());
    return { size, sag: Math.max(size * 5e-4, 1e-7), turn: 0.15 };
  }

  /** Krawędzie kształtu razem z łamaną, pod którą zna je rysunek. Ten sam kształt daje zawsze ten sam wynik. */
  private edgesOf(shape: TopoDS_Shape): { edge: TopoDS_Edge; line: number[] }[] {
    const { oc, s } = this;
    const { size, sag, turn } = this.detail(shape);
    const cell = Math.max(size * 1e-6, 1e-9);
    const key = (e: readonly number[], i: number) => [e[i]!, e[i + 1]!, e[i + 2]!].map((x) => Math.round(x / cell)).join();
    const seen = new Set<string>();
    const out: { edge: TopoDS_Edge; line: number[] }[] = [];
    for (const f of this.each(shape, 'FACE')) {
      const face = s.use(oc.TopoDS.Face(f));
      for (const x of this.each(face, 'EDGE')) {
        const edge = s.use(oc.TopoDS.Edge(x));
        // Szew walca to krawędź techniczna, a nie kształtu.
        if (oc.BRep_Tool.Degenerated(edge) || oc.BRep_Tool.IsClosed(edge, face)) continue;
        const curve = s.use(new oc.BRepAdaptor_Curve(edge));
        const points = s.use(new oc.GCPnts_TangentialDeflection(curve, turn, sag));
        const line: number[] = [];
        for (let i = 1; i <= points.NbPoints(); i++) { const p = points.Value(i); line.push(p.X(), p.Y(), p.Z()); p.delete(); }
        if (line.length < 6) continue;
        // Każda krawędź należy do dwóch ścian; druga nie zawsze biegnie w tę samą stronę.
        const p = curve.Value((curve.FirstParameter() + curve.LastParameter()) / 2);
        const id = [...[key(line, 0), key(line, line.length - 3)].sort(), key([p.X(), p.Y(), p.Z()], 0)].join('/');
        p.delete();
        if (!seen.has(id)) { seen.add(id); out.push({ edge, line: short(line) }); }
      }
    }
    return out;
  }

  // ── Zaokrąglenia i fazy ───────────────────────────────────────────────────

  private soften(op: 'fillet' | 'chamfer', a: Placed, edges: readonly (readonly number[])[], size: number): Shape {
    const { oc, s } = this;
    if (!(size > 1e-9)) throw new KernelError(op === 'fillet' ? 'Promień musi być większy od zera' : 'Faza musi być większa od zera');
    if (!edges.length) throw new KernelError('Wskaż co najmniej jedną krawędź');
    if (!isSimilarity3(a.m)) throw new KernelError('Ta bryła jest rozciągnięta nierówno i nie nadaje się do tej operacji');
    // Kształt zostaje w swoim układzie, więc wielkość przelicza się przez skalę położenia.
    const local = size / Math.hypot(a.m[0], a.m[1], a.m[2]);
    const shape = this.load(a.brep);
    const known = this.edgesOf(shape);
    const cell = this.detail(shape).size * 1e-6;
    const same = (p: readonly number[], q: readonly number[]) => p.length === q.length && p.every((x, i) => Math.abs(x - q[i]!) <= Math.max(cell, Math.abs(x) * 1e-8));
    const found = edges.map((line) => known.find((k) => same(k.line, line)));
    if (found.some((e) => !e)) throw new KernelError('Nie znaleziono wskazanej krawędzi. Wskaż ją jeszcze raz');
    let out: TopoDS_Shape | null = null;
    try {
      const make = s.use(op === 'fillet' ? new oc.BRepFilletAPI_MakeFillet(shape, oc.ChFi3d_FilletShape.ChFi3d_Rational) : new oc.BRepFilletAPI_MakeChamfer(shape));
      for (const e of found) make.Add(local, e!.edge);
      make.Build(this.progress());
      if (make.IsDone()) out = s.use(make.Shape());
    } catch { /* silnik zgłasza za duży promień wyjątkiem */ }
    if (!out || out.IsNull() || !this.isValid(out) || !this.each(out, 'SOLID').next().value) {
      throw new KernelError(op === 'fillet' ? 'Promień jest za duży dla wskazanych krawędzi. Zmniejsz go albo wskaż mniej krawędzi' : 'Faza jest za duża dla wskazanych krawędzi. Zmniejsz ją albo wskaż mniej krawędzi');
    }
    return this.holes.finish(out, a.features ?? []);
  }

  // ── Rzut z ukrywaniem linii ───────────────────────────────────────────────

  private project(solids: readonly Placed[], frame: Frame, cut?: Vec3): Projection {
    const { oc, s } = this;
    const { back, right } = frame;
    const whole = solids.map((p) => this.placed(p));
    const cuts: { part: number; loops: Path[] }[] = [];
    const borders: Curve[] = [];
    // Śruby przecięte wzdłuż osi zostają całe, a inne części kończą się na nich.
    const how = cut ? solids.map((p) => throughAxis(p, frame, cut)) : [];
    const uncut = whole.filter((_, i) => how[i] === 'whole');
    const shapes = !cut ? whole : whole.flatMap((full, part) => {
      if (how[part] === 'gone') return [];
      if (how[part] === 'whole') return [full];
      const x = this.around(full, uncut);
      const half = this.slice(x, frame, cut);
      const bare = half && this.withoutRibs(solids[part]!, frame, cut);
      if (bare) borders.push(...bare.flat().flatMap((l) => pathCurves({ ...l, closed: true })));
      cuts.push(...(bare ?? half?.faces ?? []).map((loops) => ({ part, loops })));
      return half ? [half.shape] : [];
    });
    const extra = cut ? { cuts } : {};
    if (!shapes.length) return { visible: [], hidden: [], axes: [], ...extra };
    const hlr = s.use(new oc.HLRBRep_Algo());
    // Po łączeniu brył szew walca traci informację, że ściana jest po obu stronach gładka, i wyszedłby jako krawędź.
    for (const x of shapes) { oc.BRepLib.EncodeRegularity(x, 1e-4); hlr.Add(x, 0); }
    const axes = s.use(new oc.gp_Ax2(this.point(0, 0, 0), s.use(new oc.gp_Dir(back.x, back.y, back.z)), s.use(new oc.gp_Dir(right.x, right.y, right.z))));
    hlr.Projector(s.use(new oc.HLRAlgo_Projector(axes)));
    hlr.Update();
    hlr.Hide();
    const out = s.use(new oc.HLRBRep_HLRToShape(hlr));
    const stays = (_: unknown, i: number) => how[i] !== 'gone';
    const cover = coverOf(this.meshes(solids, whole).map((x, i) => (stays(x, i) ? x : { pos: [], idx: [] })), frame, cut && dot3(cut, back), new Set(how.flatMap((x, i) => (x === 'whole' ? [i] : []))));
    const rounds = whole.filter(stays).flatMap((x) => this.roundsOf(x, frame));
    const axles = whole.filter(stays).map((x) => this.axes(x, frame, cut, false, cover));
    // Ostre krawędzie i zarysy. Linie styczności (przejście ściany w zaokrąglenie) na rysunku technicznym się pomija.
    const sharp = withoutGhosts(this.flat(out.VCompound(), rounds), shapes.flatMap((x) => this.edgesOf(x).map((e) => e.line)), cover, frame, Math.max(...whole.map((x) => this.detail(x).sag)));
    const visible = [...sharp.visible, ...this.flat(out.OutLineVCompound()), ...borders];
    const hidden = [...sharp.hidden, ...[out.HCompound(), out.OutLineHCompound()].flatMap((c) => this.flat(c, rounds))];
    const studs = solids.filter((_, i) => how[i] === 'whole').flatMap((p) => (p.features ?? []).map((f) => moveFeature(f, p.m)));
    const known = solids.filter(stays).flatMap((p) => (p.features ?? []).filter((f) => f.thread).flatMap((f) => { const q = belowScrew(moveFeature(f, p.m), studs); return q ? [q] : []; }));
    const lines = known.length ? threadLines(known, frame, cover, Math.max(...whole.map((x) => this.detail(x).sag)), cut) : null;
    return {
      ...tidy([...visible, ...(lines?.ends.visible ?? [])], [...hidden, ...(lines?.ends.hidden ?? [])]), axes: tidy(axles.flatMap((x) => x.shown)).visible,
      ...(axles.some((x) => x.behind.length) && { behind: tidy(axles.flatMap((x) => x.behind)).visible }), ...(lines && { threads: { visible: lines.visible, hidden: lines.hidden } }), ...extra,
    };
  }

  /** Bryła bez miejsca, które zajmują w niej śruby. */
  private around(shape: TopoDS_Shape, screws: readonly TopoDS_Shape[]): TopoDS_Shape {
    if (!screws.length) return shape;
    try { const out = this.combined('Cut', [shape], screws, ''); return this.isValid(out) && this.each(out, 'SOLID').next().value ? out : shape; } catch { return shape; }
  }

  /**
   * Kład: obrys cięcia bez tego, co jest za płaszczyzną. Wyjątek z normy to otwory okrągłe, których oś leży w płaszczyźnie:
   * ich brzegi rysuje się jak w przekroju, bo inaczej kład rozpadłby się na kawałki.
   */
  private outline(solids: readonly Placed[], frame: Frame, cut: Vec3): Projection {
    const { back } = frame;
    const level = dot3(cut, back);
    const cuts: { part: number; loops: Path[] }[] = [];
    const [lines, axes, threads]: [Curve[], Curve[], Feature[]] = [[], [], []];
    const how = solids.map((p) => throughAxis(p, frame, cut));
    const all = solids.map((p) => this.placed(p));
    const uncut = all.filter((_, i) => how[i] === 'whole');
    const whole = all.map((x, i) => (how[i] === 'whole' ? x : this.around(x, uncut)));
    whole.forEach((shape, part) => {
      if (how[part] === 'gone') return;
      // Płaszczyzna w samej ścianie, na przykład na uskoku wałka, trafia w dwie figury naraz. Liczy się ta tuż za nią.
      const shy = this.flush(shape, back, level) ? -Math.max(this.detail(shape).size * 1e-5, 1e-5) : 0;
      const half = this.slice(shape, frame, shy ? { x: cut.x + back.x * shy, y: cut.y + back.y * shy, z: cut.z + back.z * shy } : cut);
      if (!half?.faces.length) return;
      const bare = this.withoutRibs(solids[part]!, frame, cut);
      if (how[part] !== 'whole') cuts.push(...(bare ?? half.faces).map((loops) => ({ part, loops })));
      lines.push(...[...half.faces, ...(bare ?? [])].flat().flatMap((l) => pathCurves({ ...l, closed: true })), ...this.rims(shape, half.shape, frame, level));
      axes.push(...this.axes(shape, frame, cut, true).shown);
      threads.push(...(solids[part]!.features ?? []).filter((f) => f.thread).map((f) => moveFeature(f, solids[part]!.m)).filter((f) => crosses(f, back, level)));
    });
    const sag = Math.max(0, ...whole.map((x) => this.detail(x).sag));
    const extra = threads.length ? threadLines(threads, frame, coverOf(this.meshes(solids, whole), frame, level), sag, cut) : null;
    return { ...tidy([...lines, ...(extra?.ends.visible ?? [])]), axes: tidy(axes).visible, cuts, ...(extra && { threads: { visible: extra.visible, hidden: [] } }) };
  }

  /**
   * Przecięte ściany bez żeber, przez które płaszczyzna przechodzi wzdłuż. Według normy takiego żebra się nie kreskuje, tylko
   * oddziela linią od reszty. null, gdy żadnego takiego nie ma albo nie da się go oddzielić.
   */
  private withoutRibs(p: Placed, frame: Frame, cut: Vec3): Path[][] | null {
    const list = withIds(p.features ?? []);
    const along = list.filter((g) => {
      if (!g.slot?.rib) return false;
      const f = moveFeature(g, p.m);
      return Math.abs(dot3(acrossOf(f), frame.back)) > 1 - 1e-6 && Math.abs(dot3(f.at, frame.back) - dot3(cut, frame.back)) < (f.d / 2) * (1 - 1e-6);
    });
    if (!along.length) return null;
    const body = this.holes.withoutRibs(this.load(p.brep), list, along);
    return body && (this.slice(this.moved(body, p.m), frame, cut)?.faces ?? []);
  }

  /** Czy bryła ma płaską ścianę dokładnie w tej płaszczyźnie? */
  private flush(shape: TopoDS_Shape, back: Vec3, level: number): boolean {
    const { oc, s } = this;
    const tol = Math.max(this.detail(shape).size * 1e-6, 1e-7) * 3;
    for (const x of this.each(shape, 'FACE')) {
      const surface = s.use(new oc.BRepAdaptor_Surface(s.use(oc.TopoDS.Face(x)), true));
      if (surface.GetType() !== oc.GeomAbs_SurfaceType.GeomAbs_Plane) continue;
      const plane = s.use(surface.Plane());
      const [o, n] = [s.use(plane.Location()), s.use(s.use(plane.Axis()).Direction())];
      if (Math.abs(dot3({ x: n.X(), y: n.Y(), z: n.Z() }, back)) > 1 - 1e-9 && Math.abs(dot3({ x: o.X(), y: o.Y(), z: o.Z() }, back) - level) < tol) return true;
    }
    return false;
  }

  /** Brzegi, uskoki i dna okrągłych otworów, których oś leży w płaszczyźnie cięcia, w części bryły za płaszczyzną. */
  private rims(whole: TopoDS_Shape, rest: TopoDS_Shape, frame: Frame, level: number): Curve[] {
    const { oc, s } = this;
    const { back } = frame;
    const tol = Math.max(this.detail(whole).size * 1e-6, 1e-7);
    const depth = (p: Vec3) => dot3(p, back) - level;
    const bores = this.holes.cylinders(whole, true).filter((c) => c.inner && c.round && Math.abs(depth(c.a)) < tol * 3 && Math.abs(depth(c.b)) < tol * 3);
    if (!bores.length) return [];
    const seen = new Set<string>();
    const out: Curve[] = [];
    for (const x of this.each(rest, 'FACE')) {
      const surface = s.use(new oc.BRepAdaptor_Surface(s.use(oc.TopoDS.Face(x)), true));
      // Tylko ściany otworu: walce i stożki, które mają z nim wspólną oś i materiał na zewnątrz.
      const wall = this.wallOf(x, surface, tol);
      const own = wall && bores.find((c) => wall.r > c.r - tol * 5 && this.offAxis(c, wall.o) < tol * 5 && this.offAxis(c, { x: wall.o.x + wall.d.x * c.r, y: wall.o.y + wall.d.y * c.r, z: wall.o.z + wall.d.z * c.r }) < tol * 5);
      if (!own) continue;
      for (const e of this.each(x, 'EDGE')) {
        const edge = s.use(oc.TopoDS.Edge(e));
        if (oc.BRep_Tool.Degenerated(edge)) continue;
        const line = this.holes.sample(edge);
        // Krawędź w samej płaszczyźnie należy już do obrysu.
        if (line.every((p) => Math.abs(depth(p)) < tol * 3)) continue;
        const [first, mid, end] = [line[0]!, line[line.length >> 1]!, line.at(-1)!];
        const key = [first, end].map((p) => [p.x, p.y, p.z].map((n) => (n / tol / 100).toFixed(0)).join()).sort().join('/') + mid.x.toFixed(4) + mid.y.toFixed(4) + mid.z.toFixed(4);
        if (seen.has(key) || this.straight(own, line)) continue;
        seen.add(key);
        out.push(...this.curveOf(e, (p) => project(frame, p), back, this.roundsOf(whole, frame)));
      }
    }
    return out;
  }
  /** Oś ściany walcowej albo stożkowej, która otacza pustkę; r to jej promień, a na stożku nieskończoność. null = inna ściana. */
  private wallOf(x: TopoDS_Shape, surface: BRepAdaptor_Surface, tol: number): { o: Vec3; d: Vec3; r: number } | null {
    const { oc, s } = this;
    if (surface.GetType() === oc.GeomAbs_SurfaceType.GeomAbs_Cone) {
      // Punkty po przeciwnych stronach tego samego okręgu wyznaczają oś, a kolejność parametrów stronę, po której jest materiał.
      const at = (u: number, v: number): Vec3 => { const q = s.use(surface.Value(u, v)); return { x: q.X(), y: q.Y(), z: q.Z() }; };
      const minus = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
      const [u, v0, v1] = [surface.FirstUParameter(), surface.FirstVParameter(), surface.LastVParameter()];
      const middle = (v: number): Vec3 => { const [a, b] = [at(u, v), at(u + Math.PI, v)]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 }; };
      const [o, e] = [middle(v0), middle(v1)];
      const w = minus(e, o);
      const l = Math.hypot(w.x, w.y, w.z);
      if (!(l > tol)) return null;
      const mid = (v0 + v1) / 2;
      const p = at(u, mid);
      const [du, dv, out] = [minus(at(u + 1e-3, mid), p), minus(at(u, mid + (v1 - v0) * 1e-3), p), minus(p, middle(mid))];
      const n = { x: du.y * dv.z - du.z * dv.y, y: du.z * dv.x - du.x * dv.z, z: du.x * dv.y - du.y * dv.x };
      const flipped = s.use(oc.TopoDS.Face(x)).Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED;
      return (dot3(n, out) > 0) === flipped ? { o, d: { x: w.x / l, y: w.y / l, z: w.z / l }, r: Infinity } : null;
    }
    const c = this.holes.roundOf(x, tol);
    return c?.inner ? c : null;
  }
  /** Ramię od osi walca do punktu. */
  private arm(c: Cylinder, p: Vec3): Vec3 {
    const d = { x: c.b.x - c.a.x, y: c.b.y - c.a.y, z: c.b.z - c.a.z };
    const w = { x: p.x - c.a.x, y: p.y - c.a.y, z: p.z - c.a.z };
    const t = dot3(w, d) / dot3(d, d);
    return { x: w.x - d.x * t, y: w.y - d.y * t, z: w.z - d.z * t };
  }
  private offAxis(c: Cylinder, p: Vec3): number { const w = this.arm(c, p); return Math.hypot(w.x, w.y, w.z); }
  /** Linia, która idzie wzdłuż ściany otworu i go nie okrąża: szew albo krawędź rowka, a nie brzeg. */
  private straight(c: Cylinder, line: readonly Vec3[]): boolean {
    const [first, ...rest] = line.map((p) => this.arm(c, p));
    const l = Math.hypot(first!.x, first!.y, first!.z);
    return rest.every((w) => dot3(w, first!) > l * Math.hypot(w.x, w.y, w.z) * (1 - 1e-9));
  }
  private roundsOf(shape: TopoDS_Shape, frame: Frame): Round[] {
    const tol = this.detail(shape).size * 1e-6;
    return [...this.barrels(shape)].flatMap((b): Round[] => (Math.abs(dot3(b.d, frame.back)) > 1 - 1e-9 ? [{ c: project(frame, b.o), r: b.r, tol }] : []));
  }

  /** Rzut z półprzekrojem i przekrojami cząstkowymi, jeśli je ma. */
  private opened({ a, frame, cut, half, cutouts, only, unfold }: Extract<Job, { op: 'project' }>): Projection {
    if (only && cut) return this.outline(a, frame, cut);
    if (unfold && cut) return joinStrips(unfold.strips.map((x) => this.project(a.map((p) => ({ ...p, m: mul3(x.m, p.m) })), frame, cut)), unfold);
    const base = half ? this.halved(a, frame, half) : this.project(a, frame, cut);
    if (!cutouts?.list.length || !a.length) return base;
    const { back } = frame;
    const ready = new Map<number, Projection>();
    const centre = cutouts.list.some((c) => c.depth === null) ? this.middle(a, frame, { axis: 'x', side: 1 }).depth : 0;
    const cover = coverOf(this.meshes(a, a.map((p) => this.placed(p))), frame);
    const edges: Curve[] = [];
    const out = cutouts.list.reduce((sum, c) => {
      const depth = c.depth ?? centre;
      let inner = ready.get(depth);
      if (!inner) ready.set(depth, inner = this.project(a, frame, { x: back.x * depth, y: back.y * depth, z: back.z * depth }));
      edges.push(...this.within(c.loop, (p) => cover(behind(unproject(frame, p), back))));
      return insertCutout(sum, inner, c.loop);
    }, base);
    return { ...out, cutouts: { key: cutouts.key, edges } };
  }

  /** Kawałki zamkniętej łamanej, na których spełniony jest warunek. */
  private within(loop: readonly Vec[], test: (p: Vec) => boolean): Curve[] {
    const on = loop.map(test);
    return loop.flatMap((p, i): Curve[] => {
      const q = loop[(i + 1) % loop.length]!;
      const [a, b] = [on[i]!, on[(i + 1) % loop.length]!];
      if (a === b) return a ? [seg(p, q)] : [];
      let [t0, t1] = [0, 1];
      const at = (t: number): Vec => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
      for (let k = 0; k < 30; k++) { const m = (t0 + t1) / 2; if (test(at(m)) === a) t0 = m; else t1 = m; }
      return [a ? seg(p, at(t0)) : seg(at(t1), q)];
    });
  }

  private meshes(solids: readonly Placed[], shapes: readonly TopoDS_Shape[]): Pick<Shape, 'pos' | 'idx'>[] { return solids.map((p, i) => (p.mesh ? { idx: p.mesh.idx, pos: carried(p.mesh.pos, p.m) } : this.triangles(shapes[i]!))); }

  /** Półprzekrój: zwykły widok i pełny przekrój złożone na osi. */
  private halved(solids: readonly Placed[], frame: Frame, half: Half): Projection {
    const { back } = frame;
    const line = this.middle(solids, frame, half);
    const through = { x: back.x * line.depth, y: back.y * line.depth, z: back.z * line.depth };
    return joinHalves(this.project(solids, frame), this.project(solids, frame, through), line);
  }

  /** Oś i płaszczyzna półprzekroju: wskazane albo w środku brył. */
  private middle(solids: readonly Placed[], frame: Frame, half: Half): HalfLine {
    const { oc, s } = this;
    const { back } = frame;
    const across = half.axis === 'x' ? frame.right : frame.up;
    const box = s.use(new oc.Bnd_Box());
    const cylinders: { o: Vec3; d: Vec3 }[] = [];
    for (const p of solids.some((x) => !x.screw) ? solids.filter((x) => !x.screw) : solids) {
      const shape = this.placed(p);
      oc.BRepBndLib.Add(shape, box, false);
      for (const b of this.barrels(shape)) if (b.turn > Math.PI - 1e-6) cylinders.push(b);
    }
    const [lo, hi] = [s.use(box.CornerMin()), s.use(box.CornerMax())];
    /** Środek wzdłuż kierunku w. Oś walca jest dokładniejsza niż pudełko, które przy krzywych ścianach bywa za luźne. */
    const centre = (w: Vec3): number => {
      const ends = [lo.X(), hi.X()].flatMap((x) => [lo.Y(), hi.Y()].flatMap((y) => [lo.Z(), hi.Z()].map((z) => dot3({ x, y, z }, w))));
      const [a, b] = [Math.min(...ends), Math.max(...ends)];
      const near = cylinders.filter((c) => Math.abs(dot3(c.d, w)) < 1e-6).map((c) => dot3(c.o, w)).sort((p, q) => Math.abs(p - (a + b) / 2) - Math.abs(q - (a + b) / 2))[0];
      return near !== undefined && Math.abs(near - (a + b) / 2) < (b - a) * 1e-3 ? near : (a + b) / 2;
    };
    const [at, depth] = [half.at ?? centre(across), half.depth ?? centre(back)];
    const tol = 1e-6 * Math.max(1, Math.abs(at), Math.abs(depth));
    const round = cylinders.some((c) => Math.abs(dot3(c.d, back)) < 1e-6 && Math.abs(dot3(c.d, across)) < 1e-6 && Math.abs(dot3(c.o, across) - at) < tol && Math.abs(dot3(c.o, back) - depth) < tol);
    return { axis: half.axis, side: half.side, at, depth, key: JSON.stringify(half), ...(round && { round: true as const }) };
  }

  /** Krawędzie rzutu jako odcinki i łuki. Elipsy i inne krzywe zamieniają się w łamane. */
  private flat(shape: TopoDS_Shape, rounds: readonly Round[] = []): Curve[] {
    const { oc, s } = this;
    if (!shape) return [];
    s.use(shape);
    if (shape.IsNull()) return [];
    oc.BRepLib.BuildCurves3d(shape);
    const curves: Curve[] = [];
    for (const x of this.each(shape, 'EDGE')) curves.push(...this.curveOf(x, (p) => ({ x: p.x, y: p.y }), { x: 0, y: 0, z: 1 }, rounds));
    return curves;
  }

  /** Krawędź na płaszczyźnie o normalnej n: odcinek i łuk zostają dokładne, inne krzywe stają się łamaną. */
  curveOf(edge: TopoDS_Shape, flat: (p: Vec3) => Vec, n: Vec3, rounds: readonly Round[] = []): Curve[] {
    const { oc, s } = this;
    const c = s.use(new oc.BRepAdaptor_Curve(s.use(oc.TopoDS.Edge(edge))));
    const [t0, t1] = [c.FirstParameter(), c.LastParameter()];
    const xyz = (p: { X(): number; Y(): number; Z(): number }): Vec3 => ({ x: p.X(), y: p.Y(), z: p.Z() });
    const at = (t: number): Vec => flat(xyz(s.use(c.Value(t))));
    const type = c.GetType();
    if (type === oc.GeomAbs_CurveType.GeomAbs_Line) return [seg(at(t0), at(t1))];
    if (type === oc.GeomAbs_CurveType.GeomAbs_Circle) {
      const k = s.use(c.Circle());
      const facing = dot3(xyz(s.use(s.use(k.Axis()).Direction())), n);
      if (Math.abs(facing) > 1 - 1e-9) {
        const center = flat(xyz(s.use(k.Location())));
        return [arc(center, k.Radius(), angleOf(sub(at(t0), center)), Math.sign(facing) * (t1 - t0))];
      }
    }
    const points = s.use(new oc.GCPnts_TangentialDeflection(c, 0.06, Math.max(dist(at(t0), at((t0 + t1) / 2)) * 1e-3, 1e-7)));
    const line = Array.from({ length: points.NbPoints() }, (_, i): Vec => flat(xyz(s.use(points.Value(i + 1)))));
    // Brzeg otworu w ścianie walca jest krzywą, ale patrząc wzdłuż otworu widać okrąg.
    const round = line.length > 2 && rounds.find((k) => line.every((p) => Math.abs(dist(p, k.c) - k.r) < k.tol));
    if (round) {
      const angles = line.map((p) => angleOf(sub(p, round.c)));
      const sweep = angles.slice(1).reduce((sum, a, i) => { const d = normAngle(a - angles[i]!); return sum + (d > Math.PI ? d - 2 * Math.PI : d); }, 0);
      return [arc(round.c, round.r, angles[0]!, Math.abs(Math.abs(sweep) - 2 * Math.PI) < 1e-6 ? Math.sign(sweep) * 2 * Math.PI : sweep)];
    }
    return line.slice(1).map((p, i) => seg(line[i]!, p));
  }

  /** Odcina część bryły przed płaszczyzną. null = nic nie zostało; faces to przecięte ściany jako pętle na płaszczyźnie rzutu. */
  private slice(shape: TopoDS_Shape, frame: Frame, cut: Vec3): { shape: TopoDS_Shape; faces: Path[][] } | null {
    const { oc, s } = this;
    const { back, right, up } = frame;
    const box = s.use(new oc.Bnd_Box());
    oc.BRepBndLib.Add(shape, box, false);
    const [lo, hi] = [s.use(box.CornerMin()), s.use(box.CornerMax())];
    const size = Math.hypot(hi.X() - lo.X(), hi.Y() - lo.Y(), hi.Z() - lo.Z());
    const tol = Math.max(size * 1e-6, 1e-7);
    const level = dot3(cut, back);
    const depths = [lo.X(), hi.X()].flatMap((x) => [lo.Y(), hi.Y()].flatMap((y) => [lo.Z(), hi.Z()].map((z) => dot3({ x, y, z }, back) - level)));
    if (Math.min(...depths) > -tol * 2) return null;
    if (Math.max(...depths) < tol * 2) return { shape, faces: [] };
    // Prostopadłościan większy od bryły, oparty na płaszczyźnie przekroju od strony patrzącego.
    const mid = { x: (lo.X() + hi.X()) / 2, y: (lo.Y() + hi.Y()) / 2, z: (lo.Z() + hi.Z()) / 2 };
    const l = size * 2;
    const drop = dot3(mid, back) - level;
    const corner = (k: 'x' | 'y' | 'z') => mid[k] - back[k] * drop - (right[k] + up[k]) * (l / 2);
    const axes = s.use(new oc.gp_Ax2(this.point(corner('x'), corner('y'), corner('z')), s.use(new oc.gp_Dir(back.x, back.y, back.z)), s.use(new oc.gp_Dir(right.x, right.y, right.z))));
    const front = s.use(s.use(new oc.BRepPrimAPI_MakeBox(axes, l, l, l)).Shape());
    const rest = this.combined('Cut', [shape], [front], 'Nie udało się przeciąć bryły. Przesuń odrobinę linię przekroju');
    if (rest.IsNull() || !this.each(rest, 'SOLID').next().value) return null;

    const area = (p: Path) => Math.abs(signedArea(pathCurves({ ...p, closed: true })));
    const faces: Path[][] = [];
    for (const x of this.each(rest, 'FACE')) {
      const face = s.use(oc.TopoDS.Face(x));
      const surface = s.use(new oc.BRepAdaptor_Surface(face, true));
      if (surface.GetType() !== oc.GeomAbs_SurfaceType.GeomAbs_Plane) continue;
      const plane = s.use(surface.Plane());
      const [o, n] = [s.use(plane.Location()), s.use(s.use(plane.Axis()).Direction())];
      if (Math.abs(dot3({ x: n.X(), y: n.Y(), z: n.Z() }, back)) < 1 - 1e-9 || Math.abs(dot3({ x: o.X(), y: o.Y(), z: o.Z() }, back) - level) > tol) continue;
      // Każda pętla ściany osobno: największa jest obrysem, pozostałe otworami.
      const loops = [...this.each(face, 'WIRE')].flatMap((w) => {
        const all = allRegions([...this.each(w, 'EDGE')].flatMap((e) => this.curveOf(e, (p) => project(frame, p), back)));
        return all.length ? [all.map((g) => g.outer).reduce((a, b) => (area(b) > area(a) ? b : a))] : [];
      });
      if (loops.length) faces.push(loops.sort((a, b) => area(b) - area(a)));
    }
    return { shape: rest, faces };
  }

  /** Ściany walcowe: punkt osi, jej kierunek, promień, zakres wzdłuż osi i kąt, który obejmuje ściana. */
  private *barrels(shape: TopoDS_Shape): Generator<{ o: Vec3; d: Vec3; r: number; span: [number, number]; turn: number }> {
    const { oc, s } = this;
    for (const x of this.each(shape, 'FACE')) {
      const f = s.use(new oc.BRepAdaptor_Surface(s.use(oc.TopoDS.Face(x)), true));
      if (f.GetType() !== oc.GeomAbs_SurfaceType.GeomAbs_Cylinder) continue;
      const cyl = s.use(f.Cylinder());
      const axis = s.use(cyl.Axis());
      const [o, d] = [s.use(axis.Location()), s.use(axis.Direction())];
      yield { o: { x: o.X(), y: o.Y(), z: o.Z() }, d: { x: d.X(), y: d.Y(), z: d.Z() }, r: cyl.Radius(), span: [f.FirstVParameter(), f.LastVParameter()], turn: f.LastUParameter() - f.FirstUParameter() };
    }
  }

  /** Osie walców i otworów: krzyż, gdy patrzymy wzdłuż osi, a linia, gdy z boku. Zaokrąglenia krawędzi osi nie mają. */
  private axes(shape: TopoDS_Shape, frame: Frame, cut?: Vec3, only = false, cover?: (p: Vec3) => boolean): { shown: Curve[]; behind: Curve[] } {
    const { back } = frame;
    // Oś części odciętej przekrojem nie ma już czego opisywać.
    const limit = cut ? dot3(cut, back) + 1e-6 : Infinity;
    const [shown, behind]: [Curve[], Curve[]] = [[], []];
    for (const { o, d, r, span, turn } of this.barrels(shape)) {
      if (turn < Math.PI - 1e-6) continue;
      const along = dot3(d, back);
      const on = (t: number): Vec3 => ({ x: o.x + d.x * t, y: o.y + d.y * t, z: o.z + d.z * t });
      const at = (t: number) => project(frame, on(t));
      const [low, high] = [dot3(on(span[0]), back), dot3(on(span[1]), back)].sort((a, b) => a - b) as [number, number];
      if (low > limit) continue;
      const facing = Math.abs(along) > 1 - 1e-6;
      const through = facing ? high > limit - 2e-6 : Math.min(Math.abs(low - limit), Math.abs(high - limit)) <= r;
      // Kład opisuje tylko to, przez co przechodzi płaszczyzna.
      if (only && !through) continue;
      // Na przekroju otwór zasłonięty materiałem za płaszczyzną jest niewidoczny, więc jego oś idzie z liniami niewidocznymi.
      const list = !cut || !cover || through || this.exposed({ on, r, span, d }, frame, facing, cover) ? shown : behind;
      if (facing) {
        const c = at(0);
        list.push(seg({ x: c.x - r, y: c.y }, { x: c.x + r, y: c.y }), seg({ x: c.x, y: c.y - r }, { x: c.x, y: c.y + r }));
      } else if (Math.abs(along) < 1e-6) list.push(seg(at(span[0]), at(span[1])));
    }
    return { shown, behind };
  }

  /** Czy patrzący widzi walec albo wnętrze otworu? Punkty leżą tuż przy ścianie, po obu jej stronach, od strony patrzącego. */
  private exposed({ on, r, span, d }: { on: (t: number) => Vec3; r: number; span: readonly [number, number]; d: Vec3 }, { back }: Frame, facing: boolean, cover: (p: Vec3) => boolean): boolean {
    const shifted = (p: Vec3, u: Vec3, by: number): Vec3 => ({ x: p.x + u.x * by, y: p.y + u.y * by, z: p.z + u.z * by });
    const long = Math.abs(span[1] - span[0]);
    const near = [0.97, 1.03];
    if (facing) {
      const front = shifted(on(dot3(on(span[0]), back) > dot3(on(span[1]), back) ? span[0] : span[1]), back, Math.min(long, r) * 0.01);
      const u = Math.abs(d.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
      const e = cross3(d, u);
      const l = Math.hypot(e.x, e.y, e.z);
      const a = { x: e.x / l, y: e.y / l, z: e.z / l };
      const b = cross3(d, a);
      return near.some((k) => Array.from({ length: 12 }, (_, i) => (i * Math.PI) / 6 + 0.1).some((t) => !cover(shifted(shifted(front, a, r * k * Math.cos(t)), b, r * k * Math.sin(t)))));
    }
    const side = cross3(d, back);
    return [0.05, 0.25, 0.5, 0.75, 0.95].some((k) => [-0.8, -0.4, 0, 0.4, 0.8].some((x) => near.some((q) => !cover(shifted(shifted(on(span[0] + (span[1] - span[0]) * k), side, r * q * x), back, r * q * Math.sqrt(1 - x * x))))));
  }

  // ── STEP ──────────────────────────────────────────────────────────────────

  private stepOut(solids: readonly Placed[], toMm: number): string {
    const { oc, s } = this;
    if (!solids.length) throw new KernelError('Nie ma brył do zapisania');
    const w = s.use(new oc.STEPControl_Writer());
    const scale: Mat3D = [toMm, 0, 0, 0, toMm, 0, 0, 0, toMm, 0, 0, 0];
    for (const p of solids) w.Transfer(this.moved(this.placed(p), scale), oc.STEPControl_StepModelType.STEPControl_AsIs, true, this.progress());
    if (w.Write('/out.step') !== oc.IFSelect_ReturnStatus.IFSelect_RetDone) throw new KernelError('Nie udało się zapisać pliku STEP');
    const text = oc.FS.readFile('/out.step', { encoding: 'utf8' });
    oc.FS.unlink('/out.step');
    return text;
  }

  private stepIn(text: string, fromMm: number): JobResult {
    const { oc, s } = this;
    oc.FS.writeFile('/in.step', text);
    const r = s.use(new oc.STEPControl_Reader());
    const ok = r.ReadFile('/in.step') === oc.IFSelect_ReturnStatus.IFSelect_RetDone;
    oc.FS.unlink('/in.step');
    if (!ok) throw new KernelError('To nie jest poprawny plik STEP');
    r.TransferRoots(this.progress());
    const scale: Mat3D = [1 / fromMm, 0, 0, 0, 1 / fromMm, 0, 0, 0, 1 / fromMm, 0, 0, 0];
    const out: Shape[] = [];
    const places: { shape: number; m: Mat3D }[] = [];
    // Złożenie powtarza te same części w wielu miejscach. Każdą liczymy raz, w jej własnym układzie.
    const parts: { shape: TopoDS_Shape; i: number | null }[] = [];
    let [meshed, skipped] = [0, 0];
    if (r.NbShapes()) for (const x of this.each(s.use(r.OneShape()), 'SOLID')) {
      const own = s.use(x.Located(s.use(new oc.TopLoc_Location()), false));
      let part = parts.find((p) => p.shape.IsEqual(own));
      if (!part) {
        parts.push(part = { shape: own, i: null });
        const made = this.imported(this.moved(own, scale));
        if (made) { part.i = out.length; out.push(made); }
      }
      if (part.i === null) { skipped++; continue; }
      if (!out[part.i]!.brep) meshed++;
      const t = s.use(s.use(x.Location()).Transformation());
      const at = (row: number, col: number) => t.Value(row, col);
      places.push({ shape: part.i, m: [at(1, 1), at(2, 1), at(3, 1), at(1, 2), at(2, 2), at(3, 2), at(1, 3), at(2, 3), at(3, 3), at(1, 4) / fromMm, at(2, 4) / fromMm, at(3, 4) / fromMm] });
    }
    if (!out.length) throw new KernelError('Plik STEP nie zawiera brył');
    return { shapes: out, places, ...((meshed || skipped) && { damaged: { meshed, skipped } }) };
  }

  /** Bryła z pliku razem z otworami. Uszkodzoną widać jako siatkę, żeby nie zabierała całego złożenia; null, gdy nawet to się nie da. */
  private imported(raw: TopoDS_Shape): Shape | null {
    const shape = this.whole(raw);
    if (shape) try {
      const made = this.solid(shape);
      const features = this.holes.recognize(shape, [], made);
      return { ...made, ...(features.length && { features }) };
    } catch { /* niżej wczytujemy ją jako siatkę */ }
    try { const mesh = { ...this.triangles(raw, 1, true), edges: this.edgesOf(raw).map((e) => e.line) }; return mesh.idx.length ? mesh : null; } catch { return null; }
  }

  /** Bryła gotowa do pracy, w razie potrzeby naprawiona; null, gdy się nie da. */
  private whole(shape: TopoDS_Shape): TopoDS_Shape | null {
    const { oc, s } = this;
    if (this.isValid(shape)) return shape;
    try {
      const fix = s.use(new oc.ShapeFix_Solid(s.use(oc.TopoDS.Solid(shape))));
      fix.Perform(this.progress());
      const fixed = s.use(fix.Shape());
      return !fixed.IsNull() && this.isValid(fixed) && [...this.each(fixed, 'SOLID')].length === 1 ? fixed : null;
    } catch { return null; }
  }
}

/** Dziewięć cyfr wystarcza do wyświetlania i skraca plik o połowę; dokładny kształt jest w BRep. */
const short = (list: readonly number[]): number[] => list.map((x) => Number(x.toPrecision(9)));

const carried = (pos: readonly number[], m: Mat3D): number[] => { const out: number[] = []; for (let i = 0; i < pos.length; i += 3) { const p = apply3(m, pos[i]!, pos[i + 1]!, pos[i + 2]!); out.push(p.x, p.y, p.z); } return out; };

function positive(...sizes: number[]): void {
  if (sizes.some((x) => !(x > 1e-9))) throw new KernelError('Wymiar musi być większy od zera');
}

function loopPoints(l: Loop): Vec[] {
  if (!isOval(l)) return pathCurves({ ...l, closed: true }).flatMap((c) => flatten(c, 0.001 * dist(pointAt(c, 0), pointAt(c, 0.5)) + 1e-9));
  return Array.from({ length: 180 }, (_, i) => {
    const [x, y] = [Math.cos((i * Math.PI) / 90), Math.sin((i * Math.PI) / 90) * l.ratio];
    return { x: l.c.x + l.major.x * x - l.major.y * y, y: l.c.y + l.major.y * x + l.major.x * y };
  });
}

/** Oś może dotykać obrysu, ale nie może przez niego przechodzić. */
function checkAxis(p: Profile, a: Vec, b: Vec): void {
  const u = sub(b, a);
  let [lo, hi] = [0, 0];
  for (const q of loopPoints(p.outer)) {
    const d = cross(u, sub(q, a)) / dist(a, b);
    lo = Math.min(lo, d);
    hi = Math.max(hi, d);
  }
  const slack = 1e-7 * Math.max(1, hi - lo);
  if (lo < -slack && hi > slack) throw new KernelError('Oś obrotu przechodzi przez obrys. Przesuń ją na bok albo na jego krawędź');
}
