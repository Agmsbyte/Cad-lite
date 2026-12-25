import { type BBox, boxOf, emptyBox, grow, inflate, isEmpty, union } from '../geometry/bbox';
import { type Curve, type Path, arc, arcSteps, circle, curveBox, flatten, flattenPath, pathCurves, seg } from '../geometry/curves';
import { type Mat, apply, applyDir, compose, det, isSimilarity, rotation, scaleOf, scaling, translation } from '../geometry/mat';
import { lift, mul3 } from '../geometry/mat3d';
import { type Vec, TAU, add, angleOf, dist, len, mul, normAngle, perp, v } from '../geometry/vec';
import { textBox } from './strokeFont';
import { dimShape } from './dimension';
import { undocked } from './finish';
import { leaderShape } from './leader';
import { tableShape } from './holeTable';
import { type Projections, viewPlaceholder } from './projection';
import { box3, topCurves } from './solid';
import type { ArcEnt, BlockDef, CircleEnt, Draft, EllipseEnt, Entity, ImageEnt, InsertEnt, Settings, ViewportEnt } from './types';

/** Tyle z rysunku potrzebują funkcje geometryczne obiektów. */
export interface Context {
  readonly blocks: ReadonlyMap<string, BlockDef>; readonly settings: Settings;
  /** Linie rzutów brył; brak = rzuty są puste. */
  readonly views?: Pick<Projections, 'lines' | 'drafts'>;
}

const MAX_NEST = 12;

export const arcCurve = (e: Pick<ArcEnt, 'c' | 'r' | 'a0' | 'a1'>) => arc(e.c, e.r, e.a0, normAngle(e.a1 - e.a0) || TAU);

export function insertMatrix(e: InsertEnt, base: Vec): Mat {
  return compose(translation(e.p), compose(rotation(e.rot), compose(scaling(e.sx, e.sy), translation(mul(base, -1)))));
}

export function ellipsePoint(e: Pick<EllipseEnt, 'c' | 'major' | 'ratio'>, t: number): Vec {
  const minor = mul(perp(e.major), e.ratio);
  return add(e.c, add(mul(e.major, Math.cos(t)), mul(minor, Math.sin(t))));
}

export function ellipsePoints(e: EllipseEnt, tol: number): Vec[] {
  const sweep = normAngle(e.t1 - e.t0) || TAU;
  const n = Math.max(12, arcSteps(len(e.major), sweep, tol));
  return Array.from({ length: n + 1 }, (_, i) => ellipsePoint(e, e.t0 + (sweep * i) / n));
}

/**
 * Obiekt jako odcinki i łuki: wspólny język zaznaczania, przyciągania i przycinania.
 * tol dotyczy tylko kształtów, które trzeba przybliżyć (elipsy, bloki skalowane nierówno).
 */
export function curvesOf(e: Entity, ctx: Context, tol = 0.01, depth = 0): Curve[] {
  switch (e.type) {
    case 'line': return [seg(e.a, e.b)];
    case 'polyline': return pathCurves(e);
    case 'circle': return [circle(e.c, e.r)];
    case 'arc': return [arcCurve(e)];
    case 'ellipse': return chain(ellipsePoints(e, tol));
    case 'hatch': return e.loops.flatMap((l) => pathCurves(l));
    case 'text': {
      const q = textBox(e);
      return chain([...q, q[0]!]);
    }
    case 'dim': {
      const s = dimShape(e, ctx.settings);
      return [...s.curves, ...chain([...s.textQuad, s.textQuad[0]!])];
    }
    case 'leader': {
      const s = leaderShape(e, ctx.settings);
      return [...s.curves, ...(s.quad ? chain([...s.quad, s.quad[0]!]) : [])];
    }
    case 'parts': case 'holes': return tableShape(e, ctx.settings).lines.map((l) => seg(l.a, l.b));
    case 'point': return [];
    case 'viewport': {
      const q = viewportCorners(e);
      return chain([...q, q[0]!]);
    }
    case 'image': { const q = imageCorners(e); return chain([...q, q[0]!]); }
    case 'solid': return topCurves(e);
    case 'view': {
      const l = ctx.views?.lines(e);
      return l && l.visible.length + l.hidden.length ? [...l.visible, ...l.hidden, ...l.axes, ...l.marks] : viewPlaceholder(e.p);
    }
    case 'insert': {
      const def = ctx.blocks.get(e.block);
      if (!def || depth > MAX_NEST) return [];
      const m = insertMatrix(e, def.base);
      return def.entities.flatMap((c) => curvesOf(c, ctx, tol / Math.max(scaleOf(m), 1e-9), depth + 1).flatMap((k) => transformCurve(k, m, tol)));
    }
  }
}

export const imageCorners = (e: Pick<ImageEnt, 'p' | 'u' | 'v'>): [Vec, Vec, Vec, Vec] => [e.p, add(e.p, e.u), add(add(e.p, e.u), e.v), add(e.p, e.v)];

export const viewportCorners = (e: ViewportEnt): [Vec, Vec, Vec, Vec] =>
  [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => v(e.p.x + (x! * e.w) / 2, e.p.y + (y! * e.h) / 2)) as [Vec, Vec, Vec, Vec];

const chain = (pts: readonly Vec[]): Curve[] => pts.slice(1).map((p, i) => seg(pts[i]!, p));

export function transformCurve(c: Curve, m: Mat, tol: number): Curve[] {
  if (c.t === 'seg') return [seg(apply(m, c.a), apply(m, c.b))];
  if (!isSimilarity(m)) return chain(flatten(c, tol / Math.max(scaleOf(m), 1e-9)).map((p) => apply(m, p)));
  const a0 = angleOf(applyDir(m, v(Math.cos(c.a0), Math.sin(c.a0))));
  return [arc(apply(m, c.c), c.r * scaleOf(m), a0, det(m) < 0 ? -c.sweep : c.sweep)];
}

export function boundsOf(e: Entity, ctx: Context, depth = 0): BBox {
  switch (e.type) {
    case 'line': return boxOf([e.a, e.b]);
    case 'circle': return { minX: e.c.x - e.r, minY: e.c.y - e.r, maxX: e.c.x + e.r, maxY: e.c.y + e.r };
    case 'point': return boxOf([e.p]);
    case 'view': { const l = ctx.views?.lines(e); return l?.reach ?? l?.box ?? boxOf([e.p]); }
    case 'solid': { const { minX, minY, maxX, maxY } = box3(e); return { minX, minY, maxX, maxY }; }
    case 'text': return boxOf(textBox(e));
    case 'ellipse': return boxOf(ellipsePoints(e, len(e.major) * 1e-3));
    case 'insert': {
      const def = ctx.blocks.get(e.block);
      const point = grow(emptyBox(), e.p);
      if (!def || depth > MAX_NEST) return point;
      const m = insertMatrix(e, def.base);
      // Punkt wstawienia bywa daleko od geometrii, więc liczy się tylko przy pustym bloku.
      const all = def.entities.reduce((b, c) => union(b, boundsOf(transform(c, m), ctx, depth + 1)), emptyBox());
      return isEmpty(all) ? point : all;
    }
    default: {
      let b = emptyBox();
      for (const c of curvesOf(e, ctx)) b = union(b, curveBox(c));
      if (isEmpty(b) && e.type === 'polyline') for (const p of e.pts) grow(b, p);
      if (e.type === 'polyline') b = inflate(b, Math.max(0, ...e.pts.map((p) => Math.max(p.wide?.[0] ?? 0, p.wide?.[1] ?? 0))) / 2);
      return isEmpty(b) ? boxOf([v(0, 0)]) : b;
    }
  }
}

const mapPath = (path: Path, m: Mat): Path => ({
  closed: path.closed,
  pts: path.pts.map((p) => {
    const q = apply(m, p);
    const k = scaleOf(m);
    return {
      ...q, ...(p.bulge && { bulge: det(m) < 0 ? -p.bulge : p.bulge }),
      ...(p.wide && { wide: [p.wide[0] * k, p.wide[1] * k] as const }),
    };
  }),
});

/** Łuki polilinii rozbite na odcinki, gdy przekształcenie zrobiłoby z nich łuki eliptyczne. */
const flatPath = (path: Path, m: Mat): Path => {
  const pts = flattenPath(path, 0.01 / Math.max(scaleOf(m), 1e-9)).map((p) => apply(m, p));
  if (path.closed) pts.pop();
  return { closed: path.closed, pts };
};

export function transform<T extends Entity>(entity: T, m: Mat): T;
export function transform(e: Entity, m: Mat): Entity {
  const k = scaleOf(m);
  const similar = isSimilarity(m);
  const flip = det(m) < 0;
  const turn = angleOf(applyDir(m, v(1, 0)));
  const path = (p: Path): Path => (similar || !p.pts.some((q) => q.bulge) ? mapPath(p, m) : flatPath(p, m));
  switch (e.type) {
    case 'line': return { ...e, a: apply(m, e.a), b: apply(m, e.b) };
    case 'point': return { ...e, p: apply(m, e.p) };
    case 'image': return { ...e, p: apply(m, e.p), u: applyDir(m, e.u), v: applyDir(m, e.v) };
    case 'polyline': return { ...e, ...path(e) };
    case 'hatch': return { ...e, loops: e.loops.map(path), scale: e.scale * k, angle: e.angle + (flip ? turn - 2 * e.angle : turn) };
    case 'circle':
      if (similar) return { ...e, c: apply(m, e.c), r: e.r * k };
      return toEllipse(e, m, 0, TAU);
    case 'arc': {
      if (!similar) return toEllipse(e, m, e.a0, e.a1);
      const at = (a: number) => angleOf(applyDir(m, v(Math.cos(a), Math.sin(a))));
      return { ...e, c: apply(m, e.c), r: e.r * k, a0: normAngle(at(flip ? e.a1 : e.a0)), a1: normAngle(at(flip ? e.a0 : e.a1)) };
    }
    case 'ellipse': {
      const minor = mul(perp(e.major), e.ratio);
      return { ...e, ...conjugate(apply(m, e.c), applyDir(m, e.major), applyDir(m, minor), e.t0, e.t1) };
    }
    case 'text': {
      const dir = applyDir(m, v(Math.cos(e.rot), Math.sin(e.rot)));
      // Lustro nie odwraca liter: tekst zostaje czytelny, zmienia się tylko strona wyrównania.
      const rot = normAngle(angleOf(dir));
      const upside = flip && rot > Math.PI / 2 + 1e-9 && rot <= (3 * Math.PI) / 2 + 1e-9;
      const ha = upside ? ({ left: 'right', center: 'center', right: 'left' } as const)[e.ha] : e.ha;
      return { ...e, p: apply(m, e.p), h: e.h * k, rot: upside ? normAngle(rot + Math.PI) : rot, ha };
    }
    case 'dim': return {
      ...e, a: apply(m, e.a), b: apply(m, e.b), at: apply(m, e.at),
      ...(e.c && { c: apply(m, e.c) }), ...(e.skip && { skip: applyDir(m, e.skip) }),
      ...(e.kind === 'linear' && { angle: angleOf(applyDir(m, v(Math.cos(e.angle ?? 0), Math.sin(e.angle ?? 0)))) }),
    };
    // Wykaz zostaje prosty, a przesunięty ręcznie przestaje się trzymać tabelki.
    case 'holes': return { ...e, p: apply(m, e.p), ...(Math.abs(k - 1) > 1e-9 && { size: (e.size ?? 1) * k }) };
    case 'parts': { const { dock: _, ...rest } = e; return { ...rest, p: apply(m, e.p), ...(Math.abs(k - 1) > 1e-9 && { size: (e.size ?? 1) * k }) }; }
    // Opis zostaje poziomy i nie zmienia wielkości, tak jak tekst wymiaru.
    case 'leader': {
      const turn = <T extends { readonly n?: number }>(o: T): T => (o.n === undefined ? o : { ...o, n: angleOf(applyDir(m, v(Math.cos(o.n), Math.sin(o.n)))) });
      return { ...e, ...(e.finish && { finish: turn(undocked(e.finish)) }), ...(e.frame && { frame: turn(e.frame) }), ...(e.datum && { datum: turn(e.datum) }), tips: e.tips.map((p) => apply(m, p)), at: apply(m, e.at), ...(e.side && applyDir(m, v(1, 0)).x < 0 && { side: e.side === 'left' ? 'right' as const : 'left' as const }) };
    }
    // Okno rzutu pozostaje proste; skala widoku w nim się nie zmienia.
    case 'viewport': return { ...e, p: apply(m, e.p), w: e.w * k, h: e.h * k };
    case 'solid': return { ...e, m: mul3(lift(m), e.m) };
    // Kierunek patrzenia zostaje; skalowanie zmienia skalę rzutu.
    case 'view': return { ...e, p: apply(m, e.p), scale: e.scale / k };
    case 'insert': return {
      ...e, p: apply(m, e.p),
      rot: normAngle(angleOf(applyDir(m, v(Math.cos(e.rot), Math.sin(e.rot))))),
      sx: e.sx * k, sy: e.sy * k * (flip ? -1 : 1),
    };
  }
}

function toEllipse(e: CircleEnt | ArcEnt, m: Mat, t0: number, t1: number): EllipseEnt {
  const { id, layer, color, linetype, weight } = e;
  return {
    id, layer, color, linetype, weight, type: 'ellipse',
    ...conjugate(apply(m, e.c), applyDir(m, v(e.r, 0)), applyDir(m, v(0, e.r)), t0, t1),
  };
}

/** Elipsa zadana półśrednicami sprzężonymi u, w → osie główne. */
function conjugate(c: Vec, u: Vec, w: Vec, t0: number, t1: number): Pick<EllipseEnt, 'c' | 'major' | 'ratio' | 't0' | 't1'> {
  const shift = 0.5 * Math.atan2(2 * (u.x * w.x + u.y * w.y), u.x * u.x + u.y * u.y - w.x * w.x - w.y * w.y);
  const at = (t: number): Vec => add(mul(u, Math.cos(t)), mul(w, Math.sin(t)));
  let major = at(shift);
  let minor = at(shift + Math.PI / 2);
  let base = shift;
  if (len(minor) > len(major)) { [major, minor] = [minor, mul(major, -1)]; base += Math.PI / 2; }
  const ccw = major.x * minor.y - major.y * minor.x > 0;
  const full = Math.abs(normAngle(t1 - t0)) < 1e-12;
  const ratio = Math.max(1e-6, len(minor) / Math.max(len(major), 1e-300));
  if (full) return { c, major, ratio, t0: 0, t1: TAU };
  return ccw
    ? { c, major, ratio, t0: normAngle(t0 - base), t1: normAngle(t1 - base) }
    : { c, major, ratio, t0: normAngle(base - t1), t1: normAngle(base - t0) };
}

/** Rozbicie obiektu na prostsze składniki; null, gdy nie ma czego rozbijać. */
export function explode(e: Entity, ctx: Context): Draft[] | null {
  const { layer, color, linetype, weight } = e;
  const common = { layer, color, linetype, weight };
  const fromCurve = (c: Curve): Draft => ({ ...curveToDraft(c), ...common });
  if (e.type === 'polyline') return pathCurves(e).map(fromCurve);
  if (e.type === 'insert') {
    const def = ctx.blocks.get(e.block);
    if (!def) return null;
    const m = insertMatrix(e, def.base);
    const uneven = Math.abs(Math.abs(e.sx) - Math.abs(e.sy)) > 1e-9 * Math.abs(e.sx);
    return def.entities.flatMap((c): Draft[] => {
      const own = { layer: c.layer === '0' ? layer : c.layer };
      // Zagnieżdżony blok w nierównej skali nie da się zapisać jednym wstawieniem.
      if (uneven && c.type === 'insert') return (explode(c, ctx) ?? []).map((d) => strip({ ...transform({ ...d, id: 0 } as Entity, m), ...own }));
      return [strip({ ...transform(c, m), ...own })];
    });
  }
  if (e.type === 'view') return ctx.views?.lines(e).visible.length ? ctx.views.drafts(e).map((d) => ({ ...common, ...d })) : null;
  if (e.type === 'parts' || e.type === 'holes') {
    const s = tableShape(e, ctx.settings);
    return [...s.lines.map((l): Draft => ({ type: 'line', a: l.a, b: l.b, ...common, weight: l.weight })), ...s.texts.map((t): Draft => ({ ...t, ...common, weight: 0.25 }))];
  }
  if (e.type === 'leader') {
    const s = leaderShape(e, ctx.settings);
    return [
      ...s.curves.map(fromCurve),
      ...s.fills.map((pts): Draft => ({ type: 'hatch', loops: [{ pts, closed: true }], pattern: 'SOLID', scale: 1, angle: 0, ...common })),
      ...(s.text ? [{ ...s.text, ...common }] : []),
      ...(s.extra ?? []).map((t): Draft => ({ ...t, ...common })),
    ];
  }
  if (e.type === 'dim') {
    const s = dimShape(e, ctx.settings);
    return [
      ...s.curves.map(fromCurve),
      ...s.arrows.map((t): Draft => ({ type: 'hatch', loops: [{ pts: t, closed: true }], pattern: 'SOLID', scale: 1, angle: 0, ...common })),
      ...s.texts.map((t): Draft => ({ ...t, ...common })),
    ];
  }
  return null;
}

export function strip(e: Entity): Draft {
  const { id: _, ...rest } = e;
  return rest as Draft;
}

export function curveToDraft(c: Curve): Draft {
  if (c.t === 'seg') return { type: 'line', a: c.a, b: c.b };
  if (Math.abs(c.sweep) >= TAU - 1e-12) return { type: 'circle', c: c.c, r: c.r };
  const a = c.sweep > 0 ? c.a0 : c.a0 + c.sweep;
  return { type: 'arc', c: c.c, r: c.r, a0: normAngle(a), a1: normAngle(a + Math.abs(c.sweep)) };
}

/** Długość i pole do zapytań; null, gdy obiekt ich nie ma. */
export function measure(e: Entity, ctx: Context): { length: number; area: number | null } | null {
  if (e.type === 'text' || e.type === 'dim' || e.type === 'point' || e.type === 'insert' || e.type === 'viewport' || e.type === 'solid' || e.type === 'view' || e.type === 'image' || e.type === 'leader' || e.type === 'parts' || e.type === 'holes') return null;
  const curves = curvesOf(e, ctx, 1e-3);
  const length = curves.reduce((s, c) => s + (c.t === 'seg' ? dist(c.a, c.b) : Math.abs(c.sweep) * c.r), 0);
  return { length, area: areaOf(e) };
}

function areaOf(e: Entity): number | null {
  if (e.type === 'circle') return Math.PI * e.r * e.r;
  if (e.type === 'ellipse' && !(normAngle(e.t1 - e.t0) > 1e-12)) return Math.PI * len(e.major) ** 2 * e.ratio;
  const loop = (p: Path) => Math.abs(areaOfPath(p));
  if (e.type === 'polyline') return e.closed ? loop(e) : null;
  if (e.type === 'hatch') return e.loops.reduce((s, l, i) => s + (i ? -loop(l) : loop(l)), 0);
  return null;
}

function areaOfPath(p: Path): number {
  let s = 0;
  const o = p.pts[0]!;
  for (const c of pathCurves({ ...p, closed: true })) {
    const a = c.t === 'seg' ? c.a : v(c.c.x + c.r * Math.cos(c.a0), c.c.y + c.r * Math.sin(c.a0));
    const b = c.t === 'seg' ? c.b : v(c.c.x + c.r * Math.cos(c.a0 + c.sweep), c.c.y + c.r * Math.sin(c.a0 + c.sweep));
    s += ((a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)) / 2;
    if (c.t === 'arc') s += ((c.r * c.r) / 2) * (c.sweep - Math.sin(c.sweep));
  }
  return s;
}
