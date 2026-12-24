import { type Curve, type Seg, lengthOf, seg } from '../geometry/curves';
import { compose, scaling, translation } from '../geometry/mat';
import { type Mat3D, isSimilarity3 } from '../geometry/mat3d';
import { chains } from '../geometry/tidy';
import { type Vec, add, mul, norm, sub } from '../geometry/vec';
import type { Drawing } from './document';
import { curveToDraft, transformCurve } from './entity';
import { project } from './looks';
import { box3 } from './solid';
import { type PlacedSolid, placedSolids } from './space';
import { type Draft, type EntityId, type Projection, type Shape, UNIT_MM, type ViewEnt } from './types';

/** Linie rzutu na papierze, w milimetrach. */
export interface ViewLines { readonly visible: readonly Curve[]; readonly hidden: readonly Curve[]; readonly axes: readonly Curve[] }

/** Tyle wystaje oś poza kształt. */
const AXIS_OVER = 3;
const KEEP = 300;

/**
 * Pamięć gotowych linii rzutów. Kluczem jest to, co widać (kształty, położenia i kierunek), a nie sam rzut,
 * dlatego cofnięcie zmiany bryły od razu trafia w policzone wcześniej linie.
 */
export class Projections {
  private readonly known = new Map<string, Projection>();
  /** Ostatnie pokazane linie; zostają na ekranie, dopóki silnik nie policzy nowych. */
  private readonly shown = new Map<EntityId, Projection>();
  private readonly made = new WeakMap<ViewEnt, { from: Projection | null; mm: number; lines: ViewLines; drafts: Draft[] }>();
  private readonly shapes = new WeakMap<Shape, number>();
  private count = 0;
  private solids: PlacedSolid[] | null = null;
  private keys = new WeakMap<ViewEnt, string>();

  constructor(private readonly doc: Drawing) {}

  /** Model się zmienił: bryły trzeba przejrzeć od nowa przy najbliższym pytaniu. */
  touch(): void { this.solids = null; this.keys = new WeakMap(); }
  clear(): void { this.touch(); this.known.clear(); this.shown.clear(); }

  private all(e: ViewEnt): PlacedSolid[] {
    this.solids ??= placedSolids(this.doc, (x) => this.doc.isVisible(x));
    if (!e.sources) return this.solids;
    const ids = new Set(e.sources);
    return this.solids.filter((s) => ids.has(s.owner));
  }

  /** Bryły, które silnik umie rzutować: z dokładnym kształtem i bez nierównej skali. */
  sources(e: ViewEnt): { brep: string; m: Mat3D }[] {
    return this.all(e).filter((s) => s.solid.shape.brep && isSimilarity3(s.solid.m)).map((s) => ({ brep: s.solid.shape.brep!, m: s.solid.m }));
  }
  /** Ile brył trzeba pominąć, bo są samą siatką. */
  skipped(e: ViewEnt): number { return this.all(e).length - this.sources(e).length; }

  key(e: ViewEnt): string {
    let key = this.keys.get(e);
    if (key === undefined) {
      const id = (s: Shape) => { let n = this.shapes.get(s); if (!n) this.shapes.set(s, n = ++this.count); return n; };
      key = `${e.look}|${this.all(e).filter((s) => s.solid.shape.brep).map((s) => `${id(s.solid.shape)}:${s.solid.m.join()}`).join('|')}`;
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

  private build(e: ViewEnt) {
    const now = this.current(e);
    if (now) this.shown.set(e.id, now);
    const from = now ?? this.shown.get(e.id) ?? null;
    const mm = UNIT_MM[this.doc.modelSettings.units];
    const old = this.made.get(e);
    if (old && old.from === from && old.mm === mm) return old;
    const lines = from ? placeLines(e, from, mm) : { visible: [], hidden: [], axes: [] };
    const made = { from, mm, lines, drafts: draftsOf(e, lines, from ? 'Brak brył w rzucie' : 'Rzut w przygotowaniu') };
    this.made.set(e, made);
    return made;
  }
  lines(e: ViewEnt): ViewLines { return this.build(e).lines; }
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

function placeLines(e: ViewEnt, from: Projection, mm: number): ViewLines {
  const k = viewFactor(e, mm);
  const o = project(e.look, e.o);
  const m = compose(translation(sub(e.p, mul(o, k))), scaling(k));
  const move = (list: readonly Curve[]) => list.flatMap((c) => transformCurve(c, m, 0.01));
  const longer = (c: Curve): Curve => {
    if (c.t !== 'seg' || !(lengthOf(c) > 0)) return c;
    const u = mul(norm(sub(c.b, c.a)), AXIS_OVER);
    return seg(sub(c.a, u), add(c.b, u));
  };
  return { visible: move(from.visible), hidden: e.hidden ? move(from.hidden) : [], axes: e.axes ? move(from.axes).map(longer) : [] };
}

/** Grubości według rysunku technicznego: zarys z warstwy, a krawędzie niewidoczne i osie cienkie. */
function draftsOf(e: ViewEnt, l: ViewLines, empty: string): Draft[] {
  if (!l.visible.length && !l.hidden.length) return [{ type: 'text', p: e.p, text: empty, h: 3.5, rot: 0, ha: 'center', va: 'middle' }];
  const joined = (list: readonly Curve[]): Draft[] => [
    ...list.filter((c) => c.t === 'arc').map(curveToDraft),
    // Setna milimetra na papierze: mniej, niż widać, a więcej niż błąd zaokrąglenia.
    ...chains(list.filter((c): c is Seg => c.t === 'seg'), 0.01).map((p): Draft => (p.pts.length === 2 ? { type: 'line', a: p.pts[0]!, b: p.pts[1]! } : { type: 'polyline', ...p })),
  ];
  return [
    ...l.axes.map((c): Draft => ({ ...curveToDraft(c), linetype: 'CENTER', weight: 0.18 })),
    ...joined(l.hidden).map((d): Draft => ({ ...d, linetype: 'HIDDEN', weight: 0.25 })),
    ...joined(l.visible),
  ];
}

/** Widoczny prostokąt rzutu, gdy linii jeszcze nie ma. */
export const viewPlaceholder = (p: Vec): Curve[] => {
  const q = [[-24, -4], [24, -4], [24, 4], [-24, 4]].map(([x, y]) => ({ x: p.x + x!, y: p.y + y! }));
  return q.map((a, i) => seg(a, q[(i + 1) % 4]!));
};
