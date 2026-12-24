import type { OpenCascadeInstance as OC, TopoDS_Edge, TopoDS_Face, TopoDS_Shape, TopoDS_Wire } from 'replicad-opencascadejs';
import { LOOKS, type LookName, project } from '../document/looks';
import type { Projection, Shape } from '../document/types';
import { type Arc, type Curve, arc, flatten, isFull, pathCurves, pointAt, reversed, seg, signedArea } from '../geometry/curves';
import { tidy } from '../geometry/tidy';
import { type Mat3D, isSimilarity3 } from '../geometry/mat3d';
import { type Vec, TAU, angleOf, cross, dist, sub } from '../geometry/vec';
import { type Job, type JobResult, KernelError, type Loop, type Placed, type Profile, isOval } from './protocol';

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
      case 'project': return { projection: this.project(job.a, job.look) };
      case 'stepOut': return { text: this.stepOut(job.a, job.toMm) };
      case 'stepIn': return { shapes: this.stepIn(job.text, job.fromMm) };
    }
  }

  private point(x: number, y: number, z: number) { return this.s.use(new this.oc.gp_Pnt(x, y, z)); }
  private progress() { return this.s.use(new this.oc.Message_ProgressRange()); }

  private *each(shape: TopoDS_Shape, kind: 'FACE' | 'EDGE' | 'SOLID'): Generator<TopoDS_Shape> {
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
    return this.solid(s.use(unify.Shape()));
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
      oc.FS.writeFile('/in.bin', Uint8Array.from(atob(brep), (c) => c.charCodeAt(0)));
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
    let text = '';
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    const [v, a] = [this.s.use(new oc.GProp_GProps()), this.s.use(new oc.GProp_GProps())];
    oc.BRepGProp.VolumeProperties(shape, v, false, false, false);
    oc.BRepGProp.SurfaceProperties(shape, a, false, false);
    return { brep: btoa(text), ...this.mesh(shape), volume: Math.abs(v.Mass()), area: a.Mass() };
  }

  private mesh(shape: TopoDS_Shape): Omit<Shape, 'brep'> {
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
    return { pos: short(pos), idx, edges: this.edgesOf(shape).map((e) => e.line) };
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
    return this.solid(out);
  }

  // ── Rzut z ukrywaniem linii ───────────────────────────────────────────────

  private project(solids: readonly Placed[], look: LookName): Projection {
    const { oc, s } = this;
    if (!solids.length) return { visible: [], hidden: [], axes: [] };
    const { back, right } = LOOKS[look];
    const shapes = solids.map((p) => this.placed(p));
    const hlr = s.use(new oc.HLRBRep_Algo());
    for (const x of shapes) hlr.Add(x, 0);
    const axes = s.use(new oc.gp_Ax2(this.point(0, 0, 0), s.use(new oc.gp_Dir(back.x, back.y, back.z)), s.use(new oc.gp_Dir(right.x, right.y, right.z))));
    hlr.Projector(s.use(new oc.HLRAlgo_Projector(axes)));
    hlr.Update();
    hlr.Hide();
    const out = s.use(new oc.HLRBRep_HLRToShape(hlr));
    // Ostre krawędzie i zarysy. Linie styczności (przejście ściany w zaokrąglenie) na rysunku technicznym się pomija.
    const visible = [out.VCompound(), out.OutLineVCompound()].flatMap((c) => this.flat(c));
    const hidden = [out.HCompound(), out.OutLineHCompound()].flatMap((c) => this.flat(c));
    return { ...tidy(visible, hidden), axes: tidy(shapes.flatMap((x) => this.axes(x, look))).visible };
  }

  /** Krawędzie rzutu jako odcinki i łuki. Elipsy i inne krzywe zamieniają się w łamane. */
  private flat(shape: TopoDS_Shape): Curve[] {
    const { oc, s } = this;
    if (!shape) return [];
    s.use(shape);
    if (shape.IsNull()) return [];
    oc.BRepLib.BuildCurves3d(shape);
    const curves: Curve[] = [];
    for (const x of this.each(shape, 'EDGE')) {
      const c = s.use(new oc.BRepAdaptor_Curve(s.use(oc.TopoDS.Edge(x))));
      const [t0, t1] = [c.FirstParameter(), c.LastParameter()];
      const at = (t: number): Vec => { const p = s.use(c.Value(t)); return { x: p.X(), y: p.Y() }; };
      const type = c.GetType();
      if (type === oc.GeomAbs_CurveType.GeomAbs_Line) curves.push(seg(at(t0), at(t1)));
      else if (type === oc.GeomAbs_CurveType.GeomAbs_Circle) {
        const k = s.use(c.Circle());
        const o = s.use(k.Location());
        const up = s.use(s.use(k.Axis()).Direction()).Z() > 0 ? 1 : -1;
        const center = { x: o.X(), y: o.Y() };
        curves.push(arc(center, k.Radius(), angleOf(sub(at(t0), center)), up * (t1 - t0)));
      } else {
        const points = s.use(new oc.GCPnts_TangentialDeflection(c, 0.06, Math.max(dist(at(t0), at((t0 + t1) / 2)) * 1e-3, 1e-7)));
        const line = Array.from({ length: points.NbPoints() }, (_, i): Vec => { const p = s.use(points.Value(i + 1)); return { x: p.X(), y: p.Y() }; });
        for (let i = 1; i < line.length; i++) curves.push(seg(line[i - 1]!, line[i]!));
      }
    }
    return curves;
  }

  /** Osie walców i otworów: krzyż, gdy patrzymy wzdłuż osi, a linia, gdy z boku. Zaokrąglenia krawędzi osi nie mają. */
  private axes(shape: TopoDS_Shape, look: LookName): Curve[] {
    const { oc, s } = this;
    const { back } = LOOKS[look];
    const curves: Curve[] = [];
    for (const x of this.each(shape, 'FACE')) {
      const f = s.use(new oc.BRepAdaptor_Surface(s.use(oc.TopoDS.Face(x)), true));
      if (f.GetType() !== oc.GeomAbs_SurfaceType.GeomAbs_Cylinder || f.LastUParameter() - f.FirstUParameter() < Math.PI - 1e-6) continue;
      const cyl = s.use(f.Cylinder());
      const axis = s.use(cyl.Axis());
      const [o, d] = [s.use(axis.Location()), s.use(axis.Direction())];
      const along = d.X() * back.x + d.Y() * back.y + d.Z() * back.z;
      const at = (t: number) => project(look, { x: o.X() + d.X() * t, y: o.Y() + d.Y() * t, z: o.Z() + d.Z() * t });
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
