import { type BBox, boxOf } from './bbox';
import { type Vec, TAU, add, angleOf, cross, dist, dot, lerp, mid, mul, norm, normAngle, perp, polar, projectT, sub } from './vec';

/**
 * Dwa prymitywy, do których sprowadza się każdy obiekt przy zaznaczaniu,
 * przyciąganiu, przycinaniu i szukaniu konturów.
 */
export interface Seg { readonly t: 'seg'; readonly a: Vec; readonly b: Vec }
export interface Arc {
  readonly t: 'arc'; readonly c: Vec; readonly r: number;
  readonly a0: number;
  /** Kąt ze znakiem: dodatni = przeciwnie do ruchu wskazówek; ±2π = pełny okrąg. */
  readonly sweep: number;
}
export type Curve = Seg | Arc;

/** Wierzchołek polilinii. bulge = tan(kąt/4) łuku do następnego wierzchołka, jak w DXF. */
export interface PVertex {
  readonly x: number; readonly y: number; readonly bulge?: number;
  /** Szerokość boku na początku i na końcu, w jednostkach rysunku; brak = zwykła linia. */
  readonly wide?: readonly [number, number];
}
export interface Path { readonly pts: readonly PVertex[]; readonly closed: boolean }

export const seg = (a: Vec, b: Vec): Seg => ({ t: 'seg', a, b });
export const arc = (c: Vec, r: number, a0: number, sweep: number): Arc => ({ t: 'arc', c, r, a0, sweep });
export const circle = (c: Vec, r: number): Arc => arc(c, r, 0, TAU);
export const isFull = (c: Arc): boolean => Math.abs(c.sweep) >= TAU - 1e-12;

export const pointAt = (c: Curve, t: number): Vec =>
  c.t === 'seg' ? lerp(c.a, c.b, t) : polar(c.c, c.a0 + c.sweep * t, c.r);
export const startOf = (c: Curve): Vec => (c.t === 'seg' ? c.a : pointAt(c, 0));
export const endOf = (c: Curve): Vec => (c.t === 'seg' ? c.b : pointAt(c, 1));
export const lengthOf = (c: Curve): number => (c.t === 'seg' ? dist(c.a, c.b) : Math.abs(c.sweep) * c.r);

/** Jednostkowy kierunek ruchu wzdłuż krzywej. */
export function tangentAt(c: Curve, t: number): Vec {
  if (c.t === 'seg') return norm(sub(c.b, c.a));
  const a = c.a0 + c.sweep * t;
  const s = Math.sign(c.sweep);
  return { x: -Math.sin(a) * s, y: Math.cos(a) * s };
}

export const subCurve = (c: Curve, t0: number, t1: number): Curve =>
  c.t === 'seg'
    ? seg(t0 === 0 ? c.a : pointAt(c, t0), t1 === 1 ? c.b : pointAt(c, t1))
    : arc(c.c, c.r, c.a0 + c.sweep * t0, c.sweep * (t1 - t0));

export const reversed = (c: Curve): Curve =>
  c.t === 'seg' ? seg(c.b, c.a) : arc(c.c, c.r, c.a0 + c.sweep, -c.sweep);

/**
 * Parametr punktu leżącego na krzywej (lub na jej przedłużeniu).
 * Dla łuku wynik mieści się w [0, 2π/|sweep|); wartości > 1 oznaczają przedłużenie za koniec.
 */
export function paramOf(c: Curve, p: Vec): number {
  if (c.t === 'seg') return projectT(p, c.a, c.b);
  const turn = normAngle((angleOf(sub(p, c.c)) - c.a0) * Math.sign(c.sweep));
  // 2π − ε to w praktyce punkt początkowy.
  return (TAU - turn < 1e-10 ? 0 : turn) / Math.abs(c.sweep);
}

export function closestT(c: Curve, p: Vec): number {
  if (c.t === 'seg') return Math.min(1, Math.max(0, projectT(p, c.a, c.b)));
  const t = paramOf(c, p);
  if (t <= 1) return t;
  return dist(p, startOf(c)) <= dist(p, endOf(c)) ? 0 : 1;
}

export const closestPoint = (c: Curve, p: Vec): Vec => pointAt(c, closestT(c, p));
export const distanceTo = (c: Curve, p: Vec): number => dist(closestPoint(c, p), p);

export const bulgeOf = (sweep: number): number => Math.tan(sweep / 4);

export function bulgeCurve(a: Vec, b: Vec, bulge = 0): Curve {
  const chord = dist(a, b);
  if (Math.abs(bulge) < 1e-12 || chord === 0) return seg(a, b);
  const sweep = 4 * Math.atan(bulge);
  const r = (chord * (1 + bulge * bulge)) / (4 * Math.abs(bulge));
  const h = (chord * (1 - bulge * bulge)) / (4 * bulge);
  const c = add(mid(a, b), mul(perp(norm(sub(b, a))), h));
  return arc(c, r, angleOf(sub(a, c)), sweep);
}

export function pathCurves(path: Path): Curve[] {
  const { pts, closed } = path;
  const out: Curve[] = [];
  const n = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < n; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    if (dist(a, b) > 0) out.push(bulgeCurve({ x: a.x, y: a.y }, { x: b.x, y: b.y }, a.bulge));
  }
  return out;
}

/** Łańcuch krzywych z powrotem na polilinię; pełny okrąg dzieli się na dwa półokręgi. */
export function curvesToPath(curves: readonly Curve[], closed: boolean): Path {
  const pts: PVertex[] = [];
  const push = (p: Vec, bulge: number) => pts.push(bulge ? { x: p.x, y: p.y, bulge } : { x: p.x, y: p.y });
  for (const c of curves) {
    if (c.t === 'seg') push(c.a, 0);
    else if (Math.abs(c.sweep) > Math.PI * 1.5) {
      push(startOf(c), bulgeOf(c.sweep / 2));
      push(pointAt(c, 0.5), bulgeOf(c.sweep / 2));
    } else push(startOf(c), bulgeOf(c.sweep));
  }
  if (!closed && curves.length) push(endOf(curves[curves.length - 1]!), 0);
  return { pts, closed };
}

/** Liczba odcinków, przy której strzałka łuku nie przekracza tol. */
export function arcSteps(r: number, sweep: number, tol: number): number {
  const s = Math.abs(sweep);
  if (!(r > tol)) return Math.max(2, Math.ceil(s / (Math.PI / 2)));
  const step = 2 * Math.acos(Math.max(0, 1 - tol / r));
  return Math.min(2048, Math.max(2, Math.ceil(s / Math.max(step, 1e-4)), Math.ceil(s / (Math.PI / 4))));
}

/** Zamiana krzywej na punkty; bez pierwszego punktu, gdy skipFirst. */
export function flatten(c: Curve, tol: number, skipFirst = false): Vec[] {
  if (c.t === 'seg') return skipFirst ? [c.b] : [c.a, c.b];
  const n = arcSteps(c.r, c.sweep, tol);
  const out: Vec[] = [];
  for (let i = skipFirst ? 1 : 0; i <= n; i++) out.push(pointAt(c, i / n));
  return out;
}

export function flattenPath(path: Path, tol: number): Vec[] {
  const out: Vec[] = [];
  for (const c of pathCurves(path)) out.push(...flatten(c, tol, out.length > 0));
  if (!out.length && path.pts.length) out.push({ x: path.pts[0]!.x, y: path.pts[0]!.y });
  return out;
}

export function curveBox(c: Curve): BBox {
  if (c.t === 'seg') return boxOf([c.a, c.b]);
  const pts = [startOf(c), endOf(c)];
  for (let q = 0; q < 4; q++) {
    const a = (q * Math.PI) / 2;
    if (normAngle((a - c.a0) * Math.sign(c.sweep)) <= Math.abs(c.sweep)) pts.push(polar(c.c, a, c.r));
  }
  return boxOf(pts);
}

/** Pole ze znakiem (dodatnie = obieg przeciwny do ruchu wskazówek), dokładne także dla łuków. */
export function signedArea(curves: readonly Curve[]): number {
  if (!curves.length) return 0;
  // Liczone względem pierwszego punktu, żeby nie tracić cyfr przy dużych współrzędnych.
  const o = startOf(curves[0]!);
  let s = 0;
  for (const c of curves) {
    s += cross(sub(startOf(c), o), sub(endOf(c), o)) / 2;
    if (c.t === 'arc') s += ((c.r * c.r) / 2) * (c.sweep - Math.sin(c.sweep));
  }
  return s;
}

export function circleFrom3(a: Vec, b: Vec, c: Vec): { c: Vec; r: number } | null {
  const u = sub(b, a);
  const w = sub(c, a);
  const d = 2 * cross(u, w);
  if (Math.abs(d) < 1e-12 * Math.max(1, dot(u, u), dot(w, w))) return null;
  const uu = dot(u, u);
  const ww = dot(w, w);
  const o = { x: (w.y * uu - u.y * ww) / d, y: (u.x * ww - w.x * uu) / d };
  return { c: add(a, o), r: Math.hypot(o.x, o.y) };
}

/** Łuk przez trzy punkty, od a przez b do c. */
export function arcFrom3(a: Vec, b: Vec, c: Vec): Arc | null {
  const k = circleFrom3(a, b, c);
  if (!k) return null;
  const a0 = angleOf(sub(a, k.c));
  const ccw = cross(sub(b, a), sub(c, a)) > 0;
  const turn = normAngle((angleOf(sub(c, k.c)) - a0) * (ccw ? 1 : -1));
  return arc(k.c, k.r, a0, ccw ? turn : -turn);
}

/** Łuk styczny w punkcie a do kierunku dir, kończący się w b. Wynik jako bulge. */
export function tangentBulge(a: Vec, dir: Vec, b: Vec): number {
  const chord = sub(b, a);
  const half = Math.atan2(cross(dir, chord), dot(dir, chord));
  return Math.tan(Math.max(-3.1, Math.min(3.1, half)) / 2);
}

export function tangentPoints(p: Vec, c: Vec, r: number): Vec[] {
  const d = dist(p, c);
  if (d <= r) return [];
  const a = angleOf(sub(p, c));
  const h = Math.acos(r / d);
  return [polar(c, a + h, r), polar(c, a - h, r)];
}
