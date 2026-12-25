import type { OpenCascadeInstance as OC, TopoDS_Edge, TopoDS_Face, TopoDS_Shape, TopoDS_Wire } from 'replicad-opencascadejs';
import { type Frame, dot3, project } from '../document/looks';
import { localFeature, moveFeature } from '../document/features';
import type { Feature, Projection, Shape } from '../document/types';
import { type Arc, type Curve, type Path, arc, flatten, isFull, pathCurves, pointAt, reversed, seg, signedArea } from '../geometry/curves';
import { tidy } from '../geometry/tidy';
import { fromBase64, toBase64 } from '../io/base64';
import { type Mat3D, type Vec3, apply3, isSimilarity3 } from '../geometry/mat3d';
import { allRegions } from '../geometry/region';
import { type Vec, TAU, angleOf, cross, dist, sub } from '../geometry/vec';
import { type Mesh, coverOf, materialOf } from './cover';
import { type Cylinder, type HoleSpec, type Job, type JobResult, KernelError, type Loop, type Placed, type Profile, isOval } from './protocol';
import { threadLines } from './threadLines';

/** Obiekty silnika żyją poza pamięcią JavaScriptu i trzeba je zwolnić ręcznie. */
class Scope {
  private readonly list: { delete(): void }[] = [];
  use<T>(x: T): T { if (x && typeof (x as { delete?: unknown }).delete === 'function') this.list.push(x as unknown as { delete(): void }); return x; }
  end(): void { for (const x of this.list.reverse()) { try { x.delete(); } catch { /* zwolniony razem z właścicielem */ } } }
}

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

class Runner {
  constructor(private readonly oc: OC, private readonly s: Scope) {}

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
      case 'fillet': case 'chamfer': return { shapes: [this.soften(job.op, job.a, job.edges, job.size)] };
      case 'hole': return { shapes: [this.drill(job.a, job.spec, job.spots)] };
      case 'survey': return { features: this.surveyed(job.a) };
      case 'cylinders': return { cylinders: this.cylinders(this.load(job.a.brep)) };
      case 'project': return { projection: this.project(job.a, job.frame, job.cut) };
      case 'stepOut': return { text: this.stepOut(job.a, job.toMm) };
      case 'stepIn': return { shapes: this.stepIn(job.text, job.fromMm) };
    }
  }

  private point(x: number, y: number, z: number) { return this.s.use(new this.oc.gp_Pnt(x, y, z)); }
  private progress() { return this.s.use(new this.oc.Message_ProgressRange()); }

  private *each(shape: TopoDS_Shape, kind: 'FACE' | 'WIRE' | 'EDGE' | 'SOLID'): Generator<TopoDS_Shape> {
    const { oc, s } = this;
    const e = s.use(new oc.TopExp_Explorer(shape, oc.TopAbs_ShapeEnum[`TopAbs_${kind}`], oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
    for (; e.More(); e.Next()) yield s.use(e.Current());
  }

  private isValid(shape: TopoDS_Shape): boolean { return this.s.use(new this.oc.BRepCheck_Analyzer(shape, true, false)).IsValid(); }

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

  private face(p: Profile): TopoDS_Face {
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

  private list(shapes: readonly TopoDS_Shape[]) {
    const l = this.s.use(new this.oc.NCollection_List_TopoDS_Shape());
    for (const x of shapes) this.s.use(l.Append(x));
    return l;
  }

  private combine(op: 'union' | 'subtract' | 'intersect', a: readonly Placed[], b: readonly Placed[]): Shape {
    const { oc, s } = this;
    const [first, second] = [a.map((p) => this.placed(p)), b.map((p) => this.placed(p))];
    const apply = (Op: typeof oc.BRepAlgoAPI_Fuse | typeof oc.BRepAlgoAPI_Cut | typeof oc.BRepAlgoAPI_Common, args: TopoDS_Shape[], tools: TopoDS_Shape[]): TopoDS_Shape => {
      const x = s.use(new Op());
      x.SetArguments(this.list(args));
      x.SetTools(this.list(tools));
      x.Build(this.progress());
      if (!x.IsDone()) throw new KernelError('Nie udało się połączyć tych brył. Przesuń jedną z nich odrobinę i spróbuj ponownie');
      return s.use(x.Shape());
    };
    const all = [...first, ...second];
    if (all.length < 2 || !first.length) throw new KernelError('Potrzebne są co najmniej dwie bryły');
    if (op === 'subtract' && !second.length) throw new KernelError('Wskaż bryły do odjęcia');
    let out: TopoDS_Shape;
    if (op === 'subtract') out = apply(oc.BRepAlgoAPI_Cut, first, second);
    else if (op === 'union') out = apply(oc.BRepAlgoAPI_Fuse, [all[0]!], all.slice(1));
    else out = all.slice(1).reduce((x, y) => apply(oc.BRepAlgoAPI_Common, [x], [y]), all[0]!);
    if (!this.each(out, 'SOLID').next().value) throw new KernelError(op === 'subtract' ? 'Po odjęciu nic nie zostało' : 'Bryły nie mają części wspólnej');
    const unify = s.use(new oc.ShapeUpgrade_UnifySameDomain(out, true, true, false));
    unify.Build();
    const shape = s.use(unify.Shape());
    // Odejmowana bryła zabiera materiał, ale swoich otworów nie zostawia.
    const features = (op === 'subtract' ? a : [...a, ...b]).flatMap((p) => (p.features ?? []).map((f) => moveFeature(f, p.m)));
    return this.withFeatures(shape, features);
  }

  private placed(p: Placed): TopoDS_Shape { return this.moved(this.load(p.brep), p.m); }

  private moved(shape: TopoDS_Shape, m: Mat3D): TopoDS_Shape {
    if (m.every((x, i) => x === (i < 9 && i % 4 === 0 ? 1 : 0))) return shape;
    if (!isSimilarity3(m)) throw new KernelError('Ta bryła jest rozciągnięta nierówno i nie nadaje się do tej operacji');
    const t = this.s.use(new this.oc.gp_Trsf());
    t.SetValues(m[0], m[3], m[6], m[9], m[1], m[4], m[7], m[10], m[2], m[5], m[8], m[11]);
    return this.s.use(this.s.use(new this.oc.BRepBuilderAPI_Transform(shape, t, true, false)).Shape());
  }

  // ── Zapis kształtu ────────────────────────────────────────────────────────

  private load(brep: string): TopoDS_Shape {
    const { oc, s } = this;
    const shape = s.use(new oc.TopoDS_Shape());
    try {
      oc.FS.writeFile('/in.bin', fromBase64(brep));
      if (!oc.BinTools.Read(shape, '/in.bin', this.progress()) || shape.IsNull()) throw new Error('pusty');
    } catch { throw new KernelError('Zapisany kształt bryły jest uszkodzony'); }
    return shape;
  }

  private solid(shape: TopoDS_Shape): Shape {
    const { oc } = this;
    if (shape.IsNull() || !this.isValid(shape)) throw new KernelError('Wyszła niepoprawna bryła. Sprawdź, czy obrys się nie przecina');
    // Zapis przed siatką: plik rysunku nie potrzebuje jej drugi raz.
    oc.BinTools.Write(shape, '/out.bin', this.progress());
    const bytes = oc.FS.readFile('/out.bin');
    const [v, a] = [this.s.use(new oc.GProp_GProps()), this.s.use(new oc.GProp_GProps())];
    oc.BRepGProp.VolumeProperties(shape, v, false, false, false);
    oc.BRepGProp.SurfaceProperties(shape, a, false, false);
    return { brep: toBase64(bytes), ...this.mesh(shape), volume: Math.abs(v.Mass()), area: a.Mass() };
  }

  private mesh(shape: TopoDS_Shape): Omit<Shape, 'brep'> { return { ...this.triangles(shape), edges: this.edgesOf(shape).map((e) => e.line) }; }

  private triangles(shape: TopoDS_Shape): Pick<Shape, 'pos' | 'idx'> {
    const { oc, s } = this;
    const { sag, turn } = this.detail(shape);
    s.use(new oc.BRepMesh_IncrementalMesh(shape, sag, false, turn, false));

    const pos: number[] = [];
    const idx: number[] = [];
    for (const f of this.each(shape, 'FACE')) {
      const face = s.use(oc.TopoDS.Face(f));
      const loc = s.use(new oc.TopLoc_Location());
      const tri = s.use(oc.BRep_Tool.Triangulation(face, loc, 0));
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
  private detail(shape: TopoDS_Shape): { size: number; sag: number; turn: number } {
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

  // ── Otwory ────────────────────────────────────────────────────────────────

  /** Walce kształtu. Połówki tego samego walca liczą się razem. */
  private cylinders(shape: TopoDS_Shape): Cylinder[] {
    const { oc, s } = this;
    const out: { o: Vec3; d: Vec3; r: number; inner: boolean; v0: number; v1: number }[] = [];
    const tol = Math.max(this.detail(shape).size * 1e-6, 1e-7);
    for (const x of this.each(shape, 'FACE')) {
      const face = s.use(oc.TopoDS.Face(x));
      const f = s.use(new oc.BRepAdaptor_Surface(face, true));
      if (f.GetType() !== oc.GeomAbs_SurfaceType.GeomAbs_Cylinder) continue;
      const cyl = s.use(f.Cylinder());
      const axis = s.use(cyl.Axis());
      const [p, q] = [s.use(axis.Location()), s.use(axis.Direction())];
      const [o, d] = [{ x: p.X(), y: p.Y(), z: p.Z() }, { x: q.X(), y: q.Y(), z: q.Z() }];
      const inner = (face.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED) === cyl.Direct();
      const [r, v0, v1] = [cyl.Radius(), f.FirstVParameter(), f.LastVParameter()];
      const same = out.find((c) => {
        if (c.inner !== inner || Math.abs(c.r - r) > tol || Math.abs(dot3(c.d, d)) < 1 - 1e-9 || offAxis(c.o, c.d, o) > tol) return false;
        const [t0, t1] = [v0, v1].map((v) => dot3(minus(walk(o, d, v), c.o), c.d)).sort((a, b) => a - b) as [number, number];
        return t0 <= c.v1 + tol && t1 >= c.v0 - tol;
      });
      if (!same) { out.push({ o, d, r, inner, v0: Math.min(v0, v1), v1: Math.max(v0, v1) }); continue; }
      const t = [v0, v1].map((v) => dot3(minus(walk(o, d, v), same.o), same.d));
      same.v0 = Math.min(same.v0, ...t); same.v1 = Math.max(same.v1, ...t);
    }
    return out.map((c) => ({ a: walk(c.o, c.d, c.v0), b: walk(c.o, c.d, c.v1), r: c.r, inner: c.inner }));
  }

  /** Kawałki każdego z odcinków leżące w materiale, jako odległości od jego początku. Jedna operacja na wszystkie. */
  private inside(shape: TopoDS_Shape, lines: readonly { p: Vec3; q: Vec3 }[]): [number, number][][] {
    const { oc, s } = this;
    const out = lines.map((): [number, number][] => []);
    const op = s.use(new oc.BRepAlgoAPI_Common());
    op.SetArguments(this.list(lines.map(({ p, q }) => s.use(s.use(new oc.BRepBuilderAPI_MakeEdge(this.point(p.x, p.y, p.z), this.point(q.x, q.y, q.z))).Edge()))));
    op.SetTools(this.list([shape]));
    op.Build(this.progress());
    if (!op.IsDone()) return out;
    const dirs = lines.map(({ p, q }) => { const d = minus(q, p); const l = Math.hypot(d.x, d.y, d.z); return { x: d.x / l, y: d.y / l, z: d.z / l }; });
    for (const x of this.each(s.use(op.Shape()), 'EDGE')) {
      const c = s.use(new oc.BRepAdaptor_Curve(s.use(oc.TopoDS.Edge(x))));
      const [a, b] = [c.FirstParameter(), c.LastParameter()].map((t) => { const q = s.use(c.Value(t)); return { x: q.X(), y: q.Y(), z: q.Z() }; }) as [Vec3, Vec3];
      let [best, gap] = [0, Infinity];
      lines.forEach(({ p }, i) => { const g = offAxis(p, dirs[i]!, a) + offAxis(p, dirs[i]!, b); if (g < gap) [best, gap] = [i, g]; });
      out[best]!.push([a, b].map((q) => dot3(minus(q, lines[best]!.p), dirs[best]!)).sort((m, n) => m - n) as [number, number]);
    }
    return out.map((l) => l.sort((a, b) => a[0] - b[0]));
  }

  private drill(a: Placed, spec: HoleSpec, spots: readonly { p: Vec3; dir: Vec3 }[]): Shape {
    const { oc, s } = this;
    if (!isSimilarity3(a.m)) throw new KernelError('Ta bryła jest rozciągnięta nierówno i nie nadaje się do tej operacji');
    positive(spec.d, ...(spec.depth === null ? [] : [spec.depth]), ...(spec.head ? [spec.head.d, spec.head.depth] : []));
    if (spec.head && spec.head.d <= spec.d) throw new KernelError('Pogłębienie musi być szersze od otworu');
    if (spec.head && spec.depth !== null && spec.head.depth >= spec.depth) throw new KernelError('Otwór musi być głębszy od pogłębienia');
    const shape = this.load(a.brep);
    const box = s.use(new oc.Bnd_Box());
    oc.BRepBndLib.Add(shape, box, false);
    const [lo, hi] = [s.use(box.CornerMin()), s.use(box.CornerMax())];
    const mid = { x: (lo.X() + hi.X()) / 2, y: (lo.Y() + hi.Y()) / 2, z: (lo.Z() + hi.Z()) / 2 };
    const far = Math.hypot(hi.X() - lo.X(), hi.Y() - lo.Y(), hi.Z() - lo.Z());

    const made: Feature[] = [];
    const tools: TopoDS_Shape[] = [];
    // Kształt zostaje w swoim układzie, więc przeliczamy do niego i miejsca, i wielkości.
    const local = spots.map(({ p, dir }) => { const f = localFeature({ kind: 'hole', at: p, dir, ...spec }, a.m); return { f, start: walk(f.at, f.dir, dot3(minus(mid, f.at), f.dir) - far) }; });
    const walls = this.inside(shape, local.map(({ f, start }) => ({ p: start, q: walk(start, f.dir, far * 2) })));
    for (const [i, { f, start }] of local.entries()) {
      const wall = walls[i]!;
      if (!wall.length) throw new KernelError('W tym miejscu nie ma materiału. Wskaż środek otworu na bryle');
      const at = walk(start, f.dir, wall[0]![0]);
      const [r, end] = [f.d / 2, f.depth ?? wall[wall.length - 1]![1] - wall[0]![0] + far * 0.1 + f.d];
      const { head } = f;
      const top = head ? head.d / 2 : r;
      // Połowa przekroju wiertła: x to promień, y głębokość. Czubek ma 120°, tak jak rysuje się go według normy.
      const pts: Vec[] = [{ x: 0, y: -far }, { x: top, y: -far }];
      if (head?.kind === 'bore') pts.push({ x: top, y: head.depth }, { x: r, y: head.depth });
      if (head?.kind === 'sink') pts.push({ x: top, y: 0 }, { x: r, y: top - r });
      pts.push({ x: r, y: end }, ...(f.depth === null ? [{ x: 0, y: end }] : [{ x: 0, y: end + r / Math.sqrt(3) }]));
      const axis = s.use(new oc.gp_Ax1(this.point(0, 0, 0), s.use(new oc.gp_Dir(0, 1, 0))));
      const tool = s.use(s.use(new oc.BRepPrimAPI_MakeRevol(this.face({ outer: { closed: true, pts }, holes: [] }), axis, TAU, false)).Shape());
      const u = across(f.dir);
      const w = cross3(u, f.dir);
      tools.push(this.moved(tool, [u.x, u.y, u.z, f.dir.x, f.dir.y, f.dir.z, w.x, w.y, w.z, at.x, at.y, at.z]));
      made.push({ ...f, at, ...(head?.kind === 'sink' && { head: { ...head, depth: top - r } }) });
    }
    const op = s.use(new oc.BRepAlgoAPI_Cut());
    op.SetArguments(this.list([shape]));
    op.SetTools(this.list(tools));
    op.Build(this.progress());
    const out = op.IsDone() ? s.use(op.Shape()) : null;
    if (!out || !this.each(out, 'SOLID').next().value) throw new KernelError('Nie udało się wywiercić otworu. Zmień jego miejsce albo wymiary');
    return this.withFeatures(out, [...(a.features ?? []), ...made]);
  }

  private withFeatures(shape: TopoDS_Shape, list: readonly Feature[]): Shape {
    const out = this.solid(shape);
    const features = this.survey(shape, list, out);
    return { ...out, ...(features.length && { features }) };
  }

  private surveyed(a: Placed): Feature[] { const shape = this.load(a.brep); return this.survey(shape, a.features ?? [], a.mesh ?? this.triangles(shape)); }

  /** Punkty krawędzi każdej ściany stożkowej i torusowej, czyli tam, gdzie mogą być fazy i zaokrąglenia przy walcach. */
  private bevels(shape: TopoDS_Shape): { round: boolean; edges: Vec3[][] }[] {
    const { oc, s } = this;
    const kinds = oc.GeomAbs_SurfaceType;
    const out: { round: boolean; edges: Vec3[][] }[] = [];
    for (const x of this.each(shape, 'FACE')) {
      const type = s.use(new oc.BRepAdaptor_Surface(s.use(oc.TopoDS.Face(x)), true)).GetType();
      if (type !== kinds.GeomAbs_Cone && type !== kinds.GeomAbs_Torus) continue;
      out.push({ round: type === kinds.GeomAbs_Torus, edges: [...this.each(x, 'EDGE')].map((y) => {
        const c = s.use(new oc.BRepAdaptor_Curve(s.use(oc.TopoDS.Edge(y))));
        const [a, b] = [c.FirstParameter(), c.LastParameter()];
        return [0, 0.3, 0.6, 1].map((k) => { const q = s.use(c.Value(a + (b - a) * k)); return { x: q.X(), y: q.Y(), z: q.Z() }; });
      }) });
    }
    return out;
  }

  /**
   * Otwory i gwinty, które nadal są w bryle, zmierzone na niej od nowa: każda operacja mogła walec usunąć, skrócić,
   * sfazować albo zasłonić. Głębokość i długość gwintu liczą się od powierzchni, a pod pogłębieniem walcowym gwint od jego dna.
   */
  private survey(shape: TopoDS_Shape, list: readonly Feature[], mesh: Mesh): Feature[] {
    if (!list.length) return [];
    const tol = Math.max(this.detail(shape).size * 1e-6, 1e-7) * 10;
    const all = this.cylinders(shape);
    const bevels = this.bevels(shape);
    const full = materialOf(mesh);
    const solid = (f: Feature, t: number) => full(walk(f.at, f.dir, t));
    const find = (f: Feature, r: number, lo: number, hi: number) => all.flatMap((c, i) => {
      if (c.inner !== (f.kind === 'hole') || Math.abs(c.r - r) > tol || offAxis(f.at, f.dir, c.a) > tol || offAxis(f.at, f.dir, c.b) > tol) return [];
      const [a, b] = [c.a, c.b].map((p) => dot3(minus(p, f.at), f.dir)).sort((x, y) => x - y) as [number, number];
      return b > lo + tol && a < hi - tol ? [{ a, b, i }] : [];
    }).sort((x, y) => x.a - y.a)[0];
    /** Faza albo zaokrąglenie, które zaczyna się na walcu o promieniu r w miejscu t i idzie w stronę way: gdzie się kończy i gdzie ma promień R. */
    const rim = (f: Feature, r: number, t: number, way: 1 | -1, R = r): { end: number; at: number } => {
      for (const face of bevels) {
        const rings = face.edges.flatMap((l) => {
          const at = l.map((p) => dot3(minus(p, f.at), f.dir));
          const far = l.map((p) => offAxis(f.at, f.dir, p));
          return at.every((x) => Math.abs(x - at[0]!) < tol) && far.every((x) => Math.abs(x - far[0]!) < tol) ? [{ t: at[0]!, r: far[0]! }] : [];
        });
        const end = rings.find((c) => (c.t - t) * way > tol);
        if (!end || !rings.some((c) => Math.abs(c.t - t) < tol && Math.abs(c.r - r) < tol)) continue;
        const [deep, k] = [Math.abs(end.t - t), Math.min(1, Math.max(0, (R - r) / (end.r - r) || 0))];
        return { end: end.t, at: t + way * deep * (face.round ? Math.sqrt(1 - (1 - k) ** 2) : k) };
      }
      return { end: t, at: t };
    };
    const used = new Map<number, number>();
    const out: Feature[] = [];
    const one = (f: Feature, turned = false): { f: Feature; i: number } | null => {
      const r = f.d / 2;
      const hole = f.kind === 'hole';
      const core = find(f, r, 0, f.depth ?? f.reach ?? Infinity);
      if (!core) return null;
      const { head, reach: _, lead: _l, thread, ...rest } = f;
      const bore = head?.kind === 'bore' ? find(f, head.d / 2, -tol, head.depth) : undefined;
      const mouth = bore ? rim(f, head!.d / 2, bore.a, -1) : rim(f, r, core.a, -1, (thread?.d ?? f.d) / 2);
      const top = mouth.end;
      // Dalej za końcem walca jest albo powietrze, albo dno z czubkiem wiertła, którego stożek kończy się przed 0,3 średnicy.
      const open = hole && !solid(f, core.b + f.d * 0.32);
      // Wejście zasłonięte, a drugi koniec wolny: to otwór wiercony od drugiej strony.
      if (open && !turned && !head && (!thread || thread.length === null) && solid(f, top - f.d * 0.05)) {
        return one({ ...rest, ...(thread && { thread }), at: walk(f.at, f.dir, core.b), dir: walk({ x: 0, y: 0, z: 0 }, f.dir, -1), depth: core.b - core.a }, true);
      }
      const sunk = head?.kind === 'sink' && core.a - top > tol;
      // Gwint kończy się tam, gdzie się kończył; walec mógł się w tym czasie skrócić albo wydłużyć.
      const base = bore ? bore.b : top;
      const end = !thread ? 0 : thread.length === null ? f.depth ?? f.reach ?? Infinity : (head?.kind === 'bore' ? head.depth : 0) + thread.length;
      const cut = thread && end > core.a + tol ? { ...thread, length: end >= core.b - tol ? null : end - base } : undefined;
      // Cienka linia gwintu zaczyna się na fazie dopiero tam, gdzie faza ma średnicę gwintu.
      const lead = cut && hole && !bore ? mouth.at - top : 0;
      const reach = (cut ? rim(f, r, core.b, 1, cut.d / 2).at : core.b) - top;
      return {
        i: core.i,
        f: {
          ...rest, at: walk(f.at, f.dir, top), depth: open ? null : core.b - top,
          ...(open && { reach }), ...(lead > tol && { lead }), ...(cut && { thread: cut }),
          ...(bore ? { head: { ...head!, depth: bore.b - top } } : sunk ? { head: { ...head, d: f.d + 2 * (core.a - top), depth: core.a - top } } : {}),
        },
      };
    };
    for (const x of list) {
      const found = one(x);
      if (!found) continue;
      // Ten sam walec opisany dwa razy, na przykład po ponownym wierceniu: zostaje opis z gwintem.
      const old = used.get(found.i);
      if (old === undefined) { used.set(found.i, out.length); out.push(found.f); } else if (found.f.thread && !out[old]!.thread) out[old] = found.f;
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
    return this.withFeatures(out, a.features ?? []);
  }

  // ── Rzut z ukrywaniem linii ───────────────────────────────────────────────

  private project(solids: readonly Placed[], frame: Frame, cut?: Vec3): Projection {
    const { oc, s } = this;
    const { back, right } = frame;
    const whole = solids.map((p) => this.placed(p));
    const cuts: { part: number; loops: Path[] }[] = [];
    const shapes = !cut ? whole : whole.flatMap((x, part) => {
      const half = this.slice(x, frame, cut);
      cuts.push(...(half?.faces ?? []).map((loops) => ({ part, loops })));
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
    // Ostre krawędzie i zarysy. Linie styczności (przejście ściany w zaokrąglenie) na rysunku technicznym się pomija.
    const visible = [out.VCompound(), out.OutLineVCompound()].flatMap((c) => this.flat(c));
    const hidden = [out.HCompound(), out.OutLineHCompound()].flatMap((c) => this.flat(c));
    const known = solids.flatMap((p) => (p.features ?? []).filter((f) => f.thread).map((f) => moveFeature(f, p.m)));
    const lines = known.length ? threadLines(known, frame, coverOf(solids.map((p, i) => (p.mesh ? { idx: p.mesh.idx, pos: carried(p.mesh.pos, p.m) } : this.triangles(whole[i]!))), frame, cut && dot3(cut, back)), Math.max(...whole.map((x) => this.detail(x).sag)), cut) : null;
    return {
      ...tidy([...visible, ...(lines?.ends.visible ?? [])], [...hidden, ...(lines?.ends.hidden ?? [])]), axes: tidy(whole.flatMap((x) => this.axes(x, frame, cut))).visible,
      ...(lines && { threads: { visible: lines.visible, hidden: lines.hidden } }), ...extra,
    };
  }

  /** Krawędzie rzutu jako odcinki i łuki. Elipsy i inne krzywe zamieniają się w łamane. */
  private flat(shape: TopoDS_Shape): Curve[] {
    const { oc, s } = this;
    if (!shape) return [];
    s.use(shape);
    if (shape.IsNull()) return [];
    oc.BRepLib.BuildCurves3d(shape);
    const curves: Curve[] = [];
    for (const x of this.each(shape, 'EDGE')) curves.push(...this.curveOf(x, (p) => ({ x: p.x, y: p.y }), { x: 0, y: 0, z: 1 }));
    return curves;
  }

  /** Krawędź na płaszczyźnie o normalnej n: odcinek i łuk zostają dokładne, inne krzywe stają się łamaną. */
  private curveOf(edge: TopoDS_Shape, flat: (p: Vec3) => Vec, n: Vec3): Curve[] {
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
    const op = s.use(new oc.BRepAlgoAPI_Cut(shape, front, this.progress()));
    if (!op.IsDone()) throw new KernelError('Nie udało się przeciąć bryły. Przesuń odrobinę linię przekroju');
    const rest = s.use(op.Shape());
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

  /** Osie walców i otworów: krzyż, gdy patrzymy wzdłuż osi, a linia, gdy z boku. Zaokrąglenia krawędzi osi nie mają. */
  private axes(shape: TopoDS_Shape, frame: Frame, cut?: Vec3): Curve[] {
    const { oc, s } = this;
    const { back } = frame;
    // Oś części odciętej przekrojem nie ma już czego opisywać.
    const limit = cut ? dot3(cut, back) + 1e-6 : Infinity;
    const curves: Curve[] = [];
    for (const x of this.each(shape, 'FACE')) {
      const f = s.use(new oc.BRepAdaptor_Surface(s.use(oc.TopoDS.Face(x)), true));
      if (f.GetType() !== oc.GeomAbs_SurfaceType.GeomAbs_Cylinder || f.LastUParameter() - f.FirstUParameter() < Math.PI - 1e-6) continue;
      const cyl = s.use(f.Cylinder());
      const axis = s.use(cyl.Axis());
      const [o, d] = [s.use(axis.Location()), s.use(axis.Direction())];
      const along = d.X() * back.x + d.Y() * back.y + d.Z() * back.z;
      const on = (t: number): Vec3 => ({ x: o.X() + d.X() * t, y: o.Y() + d.Y() * t, z: o.Z() + d.Z() * t });
      const at = (t: number) => project(frame, on(t));
      if (Math.min(dot3(on(f.FirstVParameter()), back), dot3(on(f.LastVParameter()), back)) > limit) continue;
      if (Math.abs(along) > 1 - 1e-6) {
        const [c, r] = [at(0), cyl.Radius()];
        curves.push(seg({ x: c.x - r, y: c.y }, { x: c.x + r, y: c.y }), seg({ x: c.x, y: c.y - r }, { x: c.x, y: c.y + r }));
      } else if (Math.abs(along) < 1e-6) curves.push(seg(at(f.FirstVParameter()), at(f.LastVParameter())));
    }
    return curves;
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

  private stepIn(text: string, fromMm: number): Shape[] {
    const { oc, s } = this;
    oc.FS.writeFile('/in.step', text);
    const r = s.use(new oc.STEPControl_Reader());
    const ok = r.ReadFile('/in.step') === oc.IFSelect_ReturnStatus.IFSelect_RetDone;
    oc.FS.unlink('/in.step');
    if (!ok) throw new KernelError('To nie jest poprawny plik STEP');
    r.TransferRoots(this.progress());
    const scale: Mat3D = [1 / fromMm, 0, 0, 0, 1 / fromMm, 0, 0, 0, 1 / fromMm, 0, 0, 0];
    const out: Shape[] = [];
    if (r.NbShapes()) for (const x of this.each(s.use(r.OneShape()), 'SOLID')) out.push(this.solid(this.moved(x, scale)));
    if (!out.length) throw new KernelError('Plik STEP nie zawiera brył');
    return out;
  }
}

/** Dziewięć cyfr wystarcza do wyświetlania i skraca plik o połowę; dokładny kształt jest w BRep. */
const short = (list: readonly number[]): number[] => list.map((x) => Number(x.toPrecision(9)));

const carried = (pos: readonly number[], m: Mat3D): number[] => { const out: number[] = []; for (let i = 0; i < pos.length; i += 3) { const p = apply3(m, pos[i]!, pos[i + 1]!, pos[i + 2]!); out.push(p.x, p.y, p.z); } return out; };
const walk = (p: Vec3, d: Vec3, t: number): Vec3 => ({ x: p.x + d.x * t, y: p.y + d.y * t, z: p.z + d.z * t });
const minus = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const cross3 = (a: Vec3, b: Vec3): Vec3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
/** Dowolny kierunek prostopadły do d. */
const across = (d: Vec3): Vec3 => { const c = cross3(d, Math.abs(d.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 }); const l = Math.hypot(c.x, c.y, c.z); return { x: c.x / l, y: c.y / l, z: c.z / l }; };
const offAxis = (o: Vec3, d: Vec3, p: Vec3): number => { const c = cross3(minus(p, o), d); return Math.hypot(c.x, c.y, c.z); };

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
