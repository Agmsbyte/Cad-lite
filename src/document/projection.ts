import { type BBox, emptyBox, inflate, union } from '../geometry/bbox';
import { type Curve, type Seg, arc, curveBox, lengthOf, seg } from '../geometry/curves';
import { clipCurve, clipLoops } from '../geometry/disc';
import { type Mat, apply, compose, inverse, scaling, translation } from '../geometry/mat';
import { type BreakMap, breakMap, tearing, working } from './breaks';
import { insideLoops } from '../geometry/clip';
import { type OpenCutout, resolveCutouts } from './cutout';
import { inCut } from './half';
import { holeMarks } from './holeTable';
import { isSimilarity3 } from '../geometry/mat3d';
import { chains } from '../geometry/tidy';
import { type Vec, add, dot, len, mul, norm, perp, sub, v } from '../geometry/vec';
import type { Drawing } from './document';
import { curveToDraft, transformCurve } from './entity';
import { dot3, frameOf, project } from './looks';
import { lineOf } from './profile';
import { cutLine, reachOf, stripAt, stripsOf } from './steps';
import { box3 } from './solid';
import { textWidth } from './strokeFont';
import { type PlacedSolid, placedSolids } from './space';
import type { Placed } from '../kernel/protocol';
import { crosses, moveFeature, withIds } from './features';
import { type Draft, type EntityId, type HalfLine, type HoleAt, type HoleTableEnt, type Projection, type Shape, UNIT_MM, type ViewBreak, type ViewEnt, type Section } from './types';

/** Linie rzutu na papierze, w milimetrach. */
export interface ViewLines {
  readonly visible: readonly Curve[]; readonly hidden: readonly Curve[]; readonly axes: readonly Curve[];
  /** Linie oznaczeń przekrojów, które prowadzą przez ten rzut. */
  readonly marks: readonly Curve[];
  /** Sam rzut oraz rzut razem z oznaczeniami i podpisem. */
  readonly body: BBox; readonly box: BBox;
  /** Box razem z liniami, które sięgają od rzutu do jego kładów; tylko tam, gdzie takie są. */
  readonly reach?: BBox;
  /** Linie szczegółu przed przycięciem do koła albo widoku przerwanego przed ucięciem, na papierze bez przerwań. */
  readonly whole?: readonly Curve[];
  /** Tylko na widoku przerwanym. */
  readonly torn?: BreakMap;
}

/** Wygląd oznaczenia przekroju w milimetrach papieru, według ISO 128. */
const MARK = { over: 4, thick: 7, shaft: 10, head: 3.5, letter: 5 };

/** Tyle wystaje oś poza kształt. */
const AXIS_OVER = 3;
const KEEP = 300;
const NONE: readonly ViewEnt[] = [];

/**
 * Pamięć gotowych linii rzutów. Kluczem jest to, co widać (kształty, położenia i kierunek), a nie sam rzut,
 * dlatego cofnięcie zmiany bryły od razu trafia w policzone wcześniej linie.
 */
export interface ViewState { readonly e: ViewEnt; readonly from: Projection | null; readonly mm: number; readonly lines: ViewLines; readonly map: ViewMap }

export class Projections {
  private readonly known = new Map<string, Projection>();
  /** Ostatnie pokazane linie; zostają na ekranie, dopóki silnik nie policzy nowych. */
  private readonly shown = new Map<EntityId, Projection>();
  private readonly made = new WeakMap<ViewEnt, { from: Projection | null; mm: number; tag: string; ties: string; cutters: readonly ViewEnt[]; table: HoleTableEnt | null; lines: ViewLines; drafts: Draft[]; map: ViewMap }>();
  private family: Map<EntityId, ViewEnt[]> | null = null;
  private readonly shapes = new WeakMap<Shape, number>();
  private count = 0;
  private solids: PlacedSolid[] | null = null;
  private keys = new WeakMap<ViewEnt, string>();

  constructor(private readonly doc: Drawing) {}

  /** Model się zmienił: bryły trzeba przejrzeć od nowa przy najbliższym pytaniu. */
  touch(): void { this.solids = null; this.keys = new WeakMap(); this.touchSheets(); }
  /** Zmienił się rzut na arkuszu: oznaczenia przekrojów mogły trafić gdzie indziej. */
  touchSheets(): void { this.family = null; this.tables = null; }
  private tables: Map<EntityId, HoleTableEnt> | null = null;
  clear(): void { this.touch(); this.known.clear(); this.shown.clear(); }

  private all(e: ViewEnt): PlacedSolid[] {
    this.solids ??= placedSolids(this.doc, (x) => this.doc.isVisible(x));
    if (!e.sources) return this.solids;
    const ids = new Set(e.sources);
    return this.solids.filter((s) => ids.has(s.owner));
  }

  /** Bryły, które silnik umie rzutować: z dokładnym kształtem i bez nierównej skali. */
  sources(e: ViewEnt): Placed[] {
    const solids = this.all(e).filter((s) => s.solid.shape.brep && isSimilarity3(s.solid.m));
    const list = solids.map((s): Placed => ({ brep: s.solid.shape.brep!, m: s.solid.m, ...(s.solid.shape.features && { features: s.solid.shape.features }), ...(s.solid.shape.screw && { screw: true as const }) }));
    // To, co zasłania krawędzie i gwinty, silnik sprawdza na siatkach, które rysunek już ma.
    return list.map((p, i) => ({ ...p, mesh: { pos: solids[i]!.solid.shape.pos, idx: solids[i]!.solid.shape.idx } }));
  }
  /** Otwory i gwinty brył widocznych na rzucie, w układzie rysunku. */
  features(e: ViewEnt): HoleAt[] {
    const all = this.all(e).flatMap((s) => withIds(s.solid.shape.features ?? []).map((f) => ({ owner: s.owner, f: moveFeature(f, s.solid.m) })));
    // Na kładzie widać tylko to, przez co przechodzi cięcie.
    const steps = e.section?.path && stripsOf(e.section);
    if (steps) {
      // Przekrój łamany pokazuje otwory tam, gdzie leżą po rozwinięciu płaszczyzn.
      const f = frameOf(e);
      return all.flatMap((h) => { const i = steps.strips.findIndex((x, k) => stripAt(steps, project(f, moveFeature(h.f, x.m).at)[steps.axis]) === k); return i < 0 ? [] : [{ owner: h.owner, f: moveFeature(h.f, steps.strips[i]!.m) }]; });
    }
    const s = e.section?.profile ? e.section : null;
    return s ? all.filter((h) => crosses(h.f, s.back, dot3(s.through, s.back))) : all;
  }
  /** Ile brył trzeba pominąć, bo są samą siatką. */
  skipped(e: ViewEnt): number { return this.all(e).filter((s) => !s.solid.shape.brep || !isSimilarity3(s.solid.m)).length; }

  key(e: ViewEnt): string {
    let key = this.keys.get(e);
    if (key === undefined) {
      const id = (s: Shape) => { let n = this.shapes.get(s); if (!n) this.shapes.set(s, n = ++this.count); return n; };
      key = `${e.section ? JSON.stringify([e.section.right, e.section.up, e.section.back, e.section.through, ...(e.section.profile ? [1] : []), ...(e.section.path ?? [])]) : e.look}${e.half ? JSON.stringify(e.half) : ''}${e.cutouts ? JSON.stringify([e.cutouts, this.cutouts(e).map((c) => [c.depth, c.loop[0]])]) : ''}|${this.all(e).filter((s) => s.solid.shape.brep).map((s) => `${id(s.solid.shape)}:${s.solid.m.join()}`).join('|')}`;
      this.keys.set(e, key);
    }
    return key;
  }

  set(key: string, p: Projection): void {
    this.known.delete(key);
    this.known.set(key, p);
    if (this.known.size > KEEP) this.known.delete(this.known.keys().next().value!);
  }

  current(e: ViewEnt): Projection | null { return this.known.get(this.key(e)) ?? null; }
  /** Rzuty z podanych arkuszy, których linie są nieaktualne. */
  missing(layouts: Iterable<number>): ViewEnt[] {
    return [...layouts].flatMap((id) => [...this.doc.entitiesOf(id).values()].filter((e): e is ViewEnt => e.type === 'view' && !this.current(e)));
  }

  /** Przekroje poprowadzone przez dany rzut i szczegóły z niego wycięte. */
  cutters(id: EntityId): readonly ViewEnt[] {
    if (!this.family) {
      this.family = new Map();
      for (const l of this.doc.layouts.keys()) for (const e of this.doc.entitiesOf(l).values()) {
        const on = e.type === 'view' ? (e.detail ?? e.section)?.parent : undefined;
        if (on !== undefined) this.family.set(on, [...(this.family.get(on) ?? []), e as ViewEnt]);
      }
    }
    return this.family.get(id) ?? NONE;
  }
  /** Tabela otworów tego rzutu; jest najwyżej jedna. */
  table(id: EntityId): HoleTableEnt | null {
    if (!this.tables) {
      this.tables = new Map();
      for (const l of this.doc.layouts.keys()) for (const e of this.doc.entitiesOf(l).values()) if (e.type === 'holes' && !this.tables.has(e.view)) this.tables.set(e.view, e);
    }
    return this.tables.get(id) ?? null;
  }
  parent(e: ViewEnt): ViewEnt | null {
    const on = (e.detail ?? e.section)?.parent;
    if (on === undefined) return null;
    for (const l of this.doc.layouts.keys()) { const p = this.doc.entitiesOf(l).get(on); if (p?.type === 'view') return p; }
    return null;
  }

  private build(e: ViewEnt) {
    const now = this.current(e);
    if (now) this.shown.set(e.id, now);
    const from = now ?? this.shown.get(e.id) ?? null;
    const mm = UNIT_MM[this.doc.modelSettings.units];
    const cutters = this.cutters(e.id);
    const parent = this.parent(e);
    const joints = cutters.map((c) => (isKlad(c) ? this.joint(e, c, mm, from) : null));
    const d = parent && isKlad(e) ? lineOf(frameOf(parent), e.section!)?.d : null;
    // Kreskowanie stoi pod kątem 45° do osi skośnego wałka, a nie do arkusza.
    const tilt = d ? ((Math.atan2(d.y, d.x) + Math.PI / 4) % (Math.PI / 2)) - Math.PI / 4 : 0;
    const ties = JSON.stringify([joints, tilt]);
    // Skala przy podpisie jest potrzebna tylko wtedy, gdy różni się od rzutu macierzystego.
    const tag = e.detail ? `${e.detail.name} (${scaleText(e.scale)})` : e.section && this.tie(e) === 'letters' ? `${e.section.name}–${e.section.name}${parent && parent.scale !== e.scale ? ` (${scaleText(e.scale)})` : ''}` : '';
    const old = this.made.get(e);
    const table = this.table(e.id);
    if (old && old.from === from && old.mm === mm && old.tag === tag && old.ties === ties && old.table === table && old.cutters.length === cutters.length && old.cutters.every((c, i) => c === cutters[i])) return old;
    const map = viewMap(e, mm, from);
    const made = { from, mm, tag, ties, cutters, table, map, ...assemble(e, from, mm, tag, cutters, map, table, joints, tilt) };
    this.made.set(e, made);
    return made;
  }
  /** Jak kład łączy się ze swoim rzutem: stoi na nim, na przedłużeniu linii cięcia albo osobno, z literami. */
  tie(e: ViewEnt, on = this.parent(e)): 'on' | 'line' | 'letters' {
    const l = on && isKlad(e) && on.scale === e.scale ? lineOf(frameOf(on), e.section!) : null;
    if (!l || !on) return 'letters';
    if (e.section!.profile === 'on') return 'on';
    return Math.abs(dot(sub(e.p, this.mapOf(on).toPaper(project(frameOf(on), e.o))), l.n)) < 0.01 ? 'line' : 'letters';
  }
  /** Przejście na papier bez składania całego rzutu, więc rzut i jego kład mogą pytać o siebie nawzajem. */
  mapOf(e: ViewEnt): ViewMap { return viewMap(e, UNIT_MM[this.doc.modelSettings.units], this.current(e) ?? this.shown.get(e.id) ?? null); }
  /** Oś łącząca rzut z kładem: kierunek i miejsce, w którym się kończy; null = nic nie trzeba dorysować. */
  private joint(on: ViewEnt, c: ViewEnt, mm: number, from: Projection | null): Joint | null {
    const tie = this.tie(c, on);
    if (tie === 'letters') return { letters: true };
    const map = viewMap(on, mm, from);
    const at = project(frameOf(on), c.o);
    if (hiddenOn(map, at)) return null;
    const { d, n } = lineOf(frameOf(on), c.section!)!;
    const q = map.toPaper(at);
    const { axes, body, visible } = this.lines(c);
    // Kład ma na tej linii własną oś, na przykład środek wałka: łącząca dochodzi tylko do niej.
    const own = axes.flatMap((a) => (a.t === 'seg' && [a.a, a.b].every((p) => Math.abs(dot(sub(p, q), n)) < 0.02) ? [dot(sub(a.a, q), d), dot(sub(a.b, q), d)] : []));
    const reach = (b: BBox) => corners(b).map((p) => dot(sub(p, q), d));
    const side = dot(sub(c.p, q), d) < 0 ? -1 : 1;
    if (tie === 'on') { const r = reach(body); return own.length || !visible.length ? null : { d, q, from: Math.min(...r) - AXIS_OVER, to: Math.max(...r) + AXIS_OVER }; }
    const end = own.length ? (side > 0 ? Math.min(...own) : Math.max(...own)) : visible.length ? (side > 0 ? Math.max(...reach(body)) + AXIS_OVER : Math.min(...reach(body)) - AXIS_OVER) : dot(sub(c.p, q), d);
    return { d, q, side, to: end };
  }
  lines(e: ViewEnt): ViewLines { return this.build(e).lines; }
  /** Rzut razem z tym, z czego powstał; pozwala porównać go z poprzednim. */
  state(e: ViewEnt): ViewState { const { from, mm, lines, map } = this.build(e); return { e, from, mm, lines, map }; }
  /** Oś półprzekroju; null na zwykłym rzucie i zanim silnik ją policzy. */
  half(e: ViewEnt): HalfLine | null { return (e.half && this.build(e).from?.half) ?? null; }
  /** Przekroje cząstkowe tam, gdzie mają być teraz; obrys idzie za swoim otworem. */
  cutouts(e: ViewEnt): OpenCutout[] { return resolveCutouts(e, frameOf(e), () => this.features(e)); }
  /** Czy w tym miejscu płaszczyzny rzutu widać wnętrze zamiast powierzchni? */
  opened(e: ViewEnt, q: Vec): boolean { const h = this.half(e); return (!!h && inCut(h, q)) || this.cutouts(e).some((c) => insideLoops(q, [c.loop])); }
  /** Zasięg widocznych linii na płaszczyźnie rzutu; null, gdy silnik jeszcze ich nie policzył. */
  extent(e: ViewEnt): BBox | null { const { from } = this.build(e); return from?.visible.length ? extentOf(from) : null; }
  /** Przejście między płaszczyzną rzutu a papierem, razem z przerwaniami. */
  map(e: ViewEnt): ViewMap { return this.build(e).map; }
  /** Linie z pliku, które przestały być aktualne: widać je do czasu przeliczenia. */
  showOld(id: EntityId, p: Projection): void { this.shown.set(id, p); }
  /** Rzut jako zwykłe obiekty papieru: tak samo na ekranie, w PDF, w DXF i po rozbiciu. */
  drafts(e: ViewEnt): readonly Draft[] { return this.build(e).drafts; }

  /** Rozmiar i środek tego, co obejmie rzut; null, gdy model nie ma brył. */
  box(sources: readonly EntityId[] | null) {
    const list = this.all({ sources } as ViewEnt).filter((s) => s.solid.shape.brep && isSimilarity3(s.solid.m)).map((s) => box3(s.solid));
    return list.length ? list.reduce((a, b) => ({
      minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), minZ: Math.min(a.minZ, b.minZ),
      maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY), maxZ: Math.max(a.maxZ, b.maxZ),
    })) : null;
  }
}

/** Ile milimetrów papieru ma jednostka modelu. */
export const viewFactor = (e: Pick<ViewEnt, 'scale'>, mm: number): number => mm / e.scale;

const scaleText = (s: number): string => { const n = (x: number) => String(Number(x.toPrecision(5))).replace('.', ','); return s >= 1 ? `1:${n(s)}` : `${n(1 / s)}:1`; };

/** Z płaszczyzny rzutu na papier. */
export function viewMatrix(e: ViewEnt, mm: number): Mat {
  const k = viewFactor(e, mm);
  return compose(translation(sub(e.p, mul(project(frameOf(e), e.o), k))), scaling(k));
}

/** Przejście między płaszczyzną rzutu (jednostki modelu) a papierem (mm). */
export interface ViewMap { readonly k: number; toPaper(q: Vec): Vec; toPlane(p: Vec): Vec; /** Przerwania, które mają teraz sens; null na zwykłym rzucie. */ readonly torn: BreakMap | null; readonly breaks: readonly ViewBreak[] }
/** Model widziany z góry: żadnego przejścia. */
export const FLAT: ViewMap = { k: 1, toPaper: (q) => q, toPlane: (p) => p, torn: null, breaks: [] };

const extents = new WeakMap<Projection, BBox>();
export const extentOf = (from: Projection): BBox => { let b = extents.get(from); if (!b) extents.set(from, b = from.visible.reduce((x, c) => union(x, curveBox(c)), emptyBox())); return b; };

export function viewMap(e: ViewEnt, mm: number, from: Projection | null): ViewMap {
  const m = viewMatrix(e, mm);
  const back = inverse(m);
  const k = viewFactor(e, mm);
  const breaks = e.breaks && from && !e.detail ? working(e.breaks, extentOf(from), k) : [];
  if (!breaks.length) return { k, toPaper: (q) => apply(m, q), toPlane: (p) => apply(back, p), torn: null, breaks };
  const at = (axis: 'x' | 'y', s: number) => apply(m, { x: s, y: s })[axis];
  const torn = breakMap(breaks.map((z) => ({ axis: z.axis, a: at(z.axis, z.a), b: at(z.axis, z.b) })));
  return { k, toPaper: (q) => torn.tear(apply(m, q)), toPlane: (p) => apply(back, torn.mend(p)), torn, breaks };
}

function assemble(e: ViewEnt, from: Projection | null, mm: number, tag: string, cutters: readonly ViewEnt[], map: ViewMap, table: HoleTableEnt | null, joints: readonly (Joint | null)[] = [], tilt = 0): { lines: ViewLines; drafts: Draft[] } {
  const text = (p: Vec, s: string, h: number, va: 'base' | 'middle' = 'middle'): Draft => ({ type: 'text', p, text: s, h, rot: 0, ha: 'center', va });
  if (!from || (!from.visible.length && !from.hidden.length)) {
    const box = viewPlaceholder(e.p).reduce((b, c) => union(b, curveBox(c)), emptyBox());
    return { lines: { visible: [], hidden: [], axes: [], marks: [], body: box, box }, drafts: [text(e.p, from ? 'Brak brył w rzucie' : 'Rzut w przygotowaniu', 3.5)] };
  }
  const m = viewMatrix(e, mm);
  const R = e.detail ? e.detail.r * viewFactor(e, mm) : 0;
  const move = (list: readonly Curve[]) => list.flatMap((c) => transformCurve(c, m, 0.01));
  const longer = (c: Curve): Curve => {
    if (c.t !== 'seg' || !(lengthOf(c) > 0)) return c;
    const u = mul(norm(sub(c.b, c.a)), AXIS_OVER);
    return seg(sub(c.a, u), add(c.b, u));
  };
  const [all, dashed] = [move(from.visible), e.hidden ? move(from.hidden) : []];
  const { torn } = map;
  const tear = torn && tearing(torn, all, e.tear ?? 'wave');
  const cut = (list: readonly Curve[]) => (R ? list.flatMap((c) => clipCurve(c, e.p, R)) : tear ? tear.curves(list) : list);
  const [visible, hidden] = [cut(all), cut(dashed)];
  // Gwint jest cienki, ale przyciąga i wymiaruje się jak każda krawędź.
  const [thin, buried] = [cut(move(from.threads?.visible ?? [])), e.hidden ? cut(move(from.threads?.hidden ?? [])) : []];
  // Oś wzdłuż przerwania przechodzi przez nie bez przerywania, tak jak każe norma.
  const along = (c: Curve): boolean => !!torn && c.t === 'seg' && ((Math.abs(c.a.y - c.b.y) < 1e-6 && torn.zones.x.length > 0 && !torn.zones.y.some((z) => c.a.y > z.a && c.a.y < z.b)) || (Math.abs(c.a.x - c.b.x) < 1e-6 && torn.zones.y.length > 0 && !torn.zones.x.some((z) => c.a.x > z.a && c.a.x < z.b)));
  // Granicą półprzekroju jest oś: rysuje się zawsze, w miejsce osi walców, które na niej leżą.
  const line = e.half && from.half;
  const ends = line && extentOf(from);
  const limit = !line || !ends ? [] : [line.axis === 'x' ? seg(v(line.at, ends.minY), v(line.at, ends.maxY)) : seg(v(ends.minX, line.at), v(ends.maxX, line.at))];
  const centers = [...(e.axes ? move([...from.axes, ...(e.hidden ? from.behind ?? [] : [])]) : []), ...move(limit)].map(longer);
  const axes = [...cut(centers.filter((c) => !along(c))), ...centers.filter(along).map((c) => (c.t === 'seg' ? seg(torn!.tear(c.a), torn!.tear(c.b)) : c))];
  // Granice przekrojów cząstkowych.
  const rips = e.cutouts && from.cutouts ? cut(move(from.cutouts.edges)) : [];
  const rim = R ? arc(e.p, R, 0, 2 * Math.PI) : null;
  const boxed = (b: BBox, list: readonly Curve[]) => list.reduce((x, c) => union(x, curveBox(c)), b);
  const body = rim ? curveBox(rim) : boxed(emptyBox(), visible);

  const joined = (list: readonly Curve[]): Draft[] => [
    ...list.filter((c) => c.t === 'arc').map(curveToDraft),
    // Setna milimetra na papierze: mniej, niż widać, a więcej niż błąd zaokrąglenia.
    ...chains(list.filter((c): c is Seg => c.t === 'seg'), 0.01).map((p): Draft => (p.pts.length === 2 ? { type: 'line', a: p.pts[0]!, b: p.pts[1]! } : { type: 'polyline', ...p })),
  ];
  // Grubości według rysunku technicznego: zarys z warstwy, a kreskowanie, krawędzie niewidoczne i osie cienkie.
  const drafts: Draft[] = [
    ...(from.cuts ?? []).flatMap((c): Draft[] => {
      const loops = c.loops.map((l) => ({ closed: true, pts: l.pts.map((p) => ({ ...apply(m, p), ...(p.bulge && { bulge: p.bulge }) })) }));
      const seen = R ? clipLoops(loops, e.p, R) : tear ? tear.loops(loops) : loops;
      return seen.length ? [{ type: 'hatch', pattern: 'ANSI31', scale: 1, angle: (c.part % 2 ? Math.PI / 2 : 0) + tilt, weight: 0.18, loops: seen }] : [];
    }),
    ...axes.map((c): Draft => ({ ...curveToDraft(c), linetype: 'CENTER', weight: 0.18 })),
    ...joined([...hidden, ...buried]).map((d): Draft => ({ ...d, linetype: 'HIDDEN', weight: 0.25 })),
    ...joined(thin).map((d): Draft => ({ ...d, weight: 0.18 })),
    // Obrys kładu na widoku jest cienki, żeby nie mylił się z krawędziami.
    ...(isKlad(e) && e.section!.profile === 'on' ? joined(visible).map((d): Draft => ({ ...d, weight: 0.25 })) : joined(visible)),
    ...(rim ? [{ ...curveToDraft(rim), weight: 0.25 }] : []),
    ...chains(rips.filter((c): c is Seg => c.t === 'seg'), 0.01).map((p): Draft => ({ type: 'polyline', ...p, weight: 0.18 })),
    ...(tear?.edges ?? []).flatMap((l) => chains(l, 0.01)).map((p): Draft => ({ type: 'polyline', ...p, weight: 0.18 })),
  ];

  let box = boxed(boxed(body, hidden), axes);
  const marks: Curve[] = [...(rim ? [rim] : []), ...rips, ...(tear?.edges.flat() ?? [])];
  let far: BBox | null = null;
  for (const [i, c] of cutters.entries()) {
    const joint = joints[i];
    if (joint === null && isKlad(c)) continue;
    if (joint && !('letters' in joint)) {
      const { d, q, side, to } = joint;
      const reach = corners(body).map((p) => dot(sub(p, q), d));
      const [a, b] = side ? [side > 0 ? Math.min(...reach) - MARK.over : Math.max(...reach) + MARK.over, to] : [joint.from!, to];
      const line = seg(add(q, mul(d, a)), add(q, mul(d, b)));
      drafts.push({ type: 'line', a: line.a, b: line.b, linetype: 'CENTER', weight: 0.18 });
      far = union(far ?? emptyBox(), curveBox(line));
      // Do samego rzutu należy tylko kawałek na nim; reszta biegnie przez pusty papier i niczemu nie przeszkadza.
      if (side) { const near = seg(line.a, add(q, mul(d, side > 0 ? Math.max(...reach) : Math.min(...reach)))); marks.push(near); box = union(box, curveBox(near)); }
      continue;
    }
    const mark = c.detail ? detailMark(e, c, map, body) : sectionMark(e, c, map, body, visible);
    if (!mark) continue;
    marks.push(...mark.curves);
    drafts.push(...mark.drafts);
    box = union(box, inflate(boxed(emptyBox(), mark.curves), MARK.letter * 1.6));
  }
  if (table) {
    const own = holeMarks(table, map, [...visible, ...hidden, ...thin, ...axes, ...marks]);
    marks.push(...own.curves);
    drafts.push(...own.drafts);
    if (own.box) box = union(box, own.box);
  }
  if (tag) {
    const at = v((body.minX + body.maxX) / 2, box.maxY + 4);
    drafts.push({ ...text(at, tag, MARK.letter, 'base'), weight: 0.5 });
    const w = (textWidth(tag) * MARK.letter) / 2;
    box = union(box, { minX: at.x - w, maxX: at.x + w, minY: at.y, maxY: at.y + MARK.letter * 1.2 });
  }
  return { lines: { visible: [...visible, ...thin], hidden: [...hidden, ...buried], axes, marks, body, box, ...(far && { reach: union(box, far) }), ...((rim || torn) && { whole: [...all, ...dashed, ...move(from.threads?.visible ?? [])] }), ...(torn && { torn }) }, drafts };
}

/** Kład w swojej własnej postaci, a nie szczegół z niego wycięty. */
const isKlad = (e: ViewEnt): boolean => !!e.section?.profile && !e.detail;
const corners = (b: BBox): Vec[] => [v(b.minX, b.minY), v(b.maxX, b.minY), v(b.maxX, b.maxY), v(b.minX, b.maxY)];
/** Linia do kładu od punktu q wzdłuż d; side mówi, po której stronie stoi kład, a bez niego linia biegnie od from do to. */
type Joint = { readonly letters: true } | { readonly d: Vec; readonly q: Vec; readonly side?: number; readonly from?: number; readonly to: number };

/** Czy punkt płaszczyzny rzutu leży w schowanym fragmencie? */
export const hiddenOn = (map: ViewMap, q: Vec): boolean => map.breaks.some((z) => q[z.axis] > z.a && q[z.axis] < z.b);

/** Szczegół na rzucie: cienkie kółko i litera po zewnętrznej stronie. */
function detailMark(on: ViewEnt, cut: ViewEnt, map: ViewMap, body: BBox): { curves: Curve[]; drafts: Draft[] } | null {
  const at = project(frameOf(on), cut.o);
  if (hiddenOn(map, at)) return null;
  const c = map.toPaper(at);
  const r = cut.detail!.r * map.k;
  const away = sub(c, v((body.minX + body.maxX) / 2, (body.minY + body.maxY) / 2));
  // Litera staje po skosie, w ćwiartce oddalonej od środka rzutu, żeby nie zasłaniała sąsiednich krawędzi.
  const u = mul(v(away.x < -0.5 ? -1 : 1, away.y < -0.5 ? -1 : 1), Math.SQRT1_2);
  const ring = arc(c, r, 0, 2 * Math.PI);
  return { curves: [ring], drafts: [{ ...curveToDraft(ring), weight: 0.25 }, { type: 'text', p: add(c, mul(u, r + MARK.letter * 0.85)), text: cut.detail!.name, h: MARK.letter, rot: 0, ha: 'center', va: 'middle', weight: 0.5 }] };
}

/** Linia przekroju na rzucie: cienka punktowa z grubymi końcami, strzałki w kierunku patrzenia i litery. */
export function sectionMark(on: ViewEnt, cut: Pick<ViewEnt, 'section'>, map: ViewMap, body: BBox, lines: readonly Curve[] = []): { curves: Curve[]; drafts: Draft[] } | null {
  const s = cut.section!;
  if (s.path) return brokenMark(on, s, map, body, lines);
  const f = frameOf(on);
  const toward = project(f, s.back);
  // Po zmianie kierunku rzutu płaszczyzna może nie być już widoczna jako linia.
  if (len(toward) < 0.999) return null;
  const n = mul(toward, -1);
  const d = n.y > 0 || (n.y === 0 && n.x < 0) ? v(n.y, -n.x) : v(-n.y, n.x);
  // Płaszczyzna w schowanym fragmencie nie ma na rzucie swojego miejsca.
  const at = project(f, s.through);
  if (map.breaks.some((z) => (z.axis === 'x' ? Math.abs(n.x) > 0.999 : Math.abs(n.y) > 0.999) && at[z.axis] > z.a && at[z.axis] < z.b)) return null;
  const q = map.toPaper(at);
  const reach = [v(body.minX, body.minY), v(body.maxX, body.minY), v(body.maxX, body.maxY), v(body.minX, body.maxY)].map((p) => dot(sub(p, q), d));
  const ends = [add(q, mul(d, Math.min(...reach) - MARK.over)), add(q, mul(d, Math.max(...reach) + MARK.over))] as const;
  const curves: Curve[] = [seg(ends[0], ends[1])];
  const drafts: Draft[] = [{ type: 'line', a: ends[0], b: ends[1], linetype: 'CENTER', weight: 0.18 }];
  for (const [end, inward] of [[ends[0], 1], [ends[1], -1]] as const) arrow(curves, drafts, end, mul(d, inward), n, s.name);
  return { curves, drafts };
}

/** Koniec linii cięcia: gruba kreska wzdłuż linii, strzałka w kierunku patrzenia n i litera. */
function arrow(curves: Curve[], drafts: Draft[], end: Vec, inward: Vec, n: Vec, name: string): void {
  const tail = add(end, mul(n, -MARK.shaft));
  const back = add(end, mul(n, -MARK.head));
  const side = mul(perp(n), MARK.head / 5);
  curves.push(seg(tail, end));
  drafts.push(
    { type: 'line', a: end, b: add(end, mul(inward, MARK.thick)), weight: 0.7 },
    { type: 'line', a: tail, b: back, weight: 0.25 },
    { type: 'hatch', pattern: 'SOLID', scale: 1, angle: 0, weight: 0.18, loops: [{ closed: true, pts: [end, add(back, side), sub(back, side)] }] },
    { type: 'text', p: add(tail, mul(n, -MARK.letter * 0.9)), text: name, h: MARK.letter, rot: 0, ha: 'center', va: 'middle', weight: 0.5 },
  );
}

/** Linia przekroju łamanego: grube są także załamania, a strzałki i litery stoją tylko na końcach. */
function brokenMark(on: ViewEnt, s: Section, map: ViewMap, body: BBox, lines: readonly Curve[]): { curves: Curve[]; drafts: Draft[] } | null {
  const f = frameOf(on);
  const line = cutLine(f, s, (p) => map.toPaper(p));
  if (!line || s.path!.some((p) => hiddenOn(map, project(f, p)))) return null;
  const { pts } = line;
  const way = (a: Vec, b: Vec) => norm(sub(b, a));
  const [u, w] = [way(pts[1]!, pts[0]!), way(pts.at(-2)!, pts.at(-1)!)];
  // Końce wychodzą za rzut niezależnie od tego, gdzie ktoś kliknął pierwszy i ostatni punkt.
  const ends = [add(pts[1]!, mul(u, reachOf(pts[1]!, u, lines, body) + MARK.over)), add(pts.at(-2)!, mul(w, reachOf(pts.at(-2)!, w, lines, body) + MARK.over))] as const;
  const all = [ends[0], ...pts.slice(1, -1), ends[1]];
  const curves: Curve[] = all.slice(1).map((p, i) => seg(all[i]!, p));
  const drafts: Draft[] = [{ type: 'polyline', pts: all, closed: false, linetype: 'CENTER', weight: 0.18 }];
  for (let i = 1; i < all.length - 1; i++) {
    const arm = (q: Vec) => add(all[i]!, mul(way(all[i]!, q), Math.min(MARK.thick / 2, len(sub(q, all[i]!)) / 2)));
    drafts.push({ type: 'polyline', closed: false, pts: [arm(all[i - 1]!), all[i]!, arm(all[i + 1]!)], weight: 0.7 });
  }
  arrow(curves, drafts, ends[0], mul(u, -1), line.first, s.name);
  arrow(curves, drafts, ends[1], mul(w, -1), line.last, s.name);
  return { curves, drafts };
}

/** Widoczny prostokąt rzutu, gdy linii jeszcze nie ma. */
export const viewPlaceholder = (p: Vec): Curve[] => {
  const q = [[-24, -4], [24, -4], [24, 4], [-24, 4]].map(([x, y]) => ({ x: p.x + x!, y: p.y + y! }));
  return q.map((a, i) => seg(a, q[(i + 1) % 4]!));
};
