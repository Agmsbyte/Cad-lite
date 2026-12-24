import { type Arc, type Curve, type Path, type Seg, arc, circle, seg } from './curves';
import { type Vec, TAU, add, angleOf, cross, dist, dot, mul, normAngle, sub } from './vec';

type Span = [number, number];
interface Line { t: 'line'; p: Vec; u: Vec; on: Span[]; off: Span[] }
interface Ring { t: 'ring'; c: Vec; r: number; on: Span[]; off: Span[] }

/**
 * Porządkuje linie rzutu: pokrywające się odcinki i łuki łączy w jeden, a z niewidocznych usuwa to, co przykrywają widoczne.
 * Bez tego przerywana linia rysowałaby się na ciągłej, a wymiar łapałby przypadkowy kawałek krawędzi.
 */
export function tidy(visible: readonly Curve[], hidden: readonly Curve[] = []): { visible: Curve[]; hidden: Curve[] } {
  let [lo, hi] = [{ x: Infinity, y: Infinity }, { x: -Infinity, y: -Infinity }];
  for (const c of [...visible, ...hidden]) for (const p of c.t === 'seg' ? [c.a, c.b] : [{ x: c.c.x - c.r, y: c.c.y - c.r }, { x: c.c.x + c.r, y: c.c.y + c.r }]) {
    lo = { x: Math.min(lo.x, p.x), y: Math.min(lo.y, p.y) };
    hi = { x: Math.max(hi.x, p.x), y: Math.max(hi.y, p.y) };
  }
  if (!(lo.x <= hi.x)) return { visible: [], hidden: [] };
  const o = mul(add(lo, hi), 0.5);
  const tol = Math.max(dist(lo, hi) * 1e-6, 1e-9);
  const cells = new Map<string, Line[]>();
  const lines: Line[] = [];
  const rings: Ring[] = [];

  const lineOf = (c: Seg): Line => {
    const l = dist(c.a, c.b);
    let u = mul(sub(c.b, c.a), 1 / l);
    if (u.x < -1e-12 || (Math.abs(u.x) <= 1e-12 && u.y < 0)) u = mul(u, -1);
    const a = sub(c.a, o);
    const [turn, away] = [Math.round(angleOf(u) / 1e-3), Math.round(cross(u, a) / (tol * 100))];
    const half = Math.round(Math.PI / 1e-3);
    // Prawie pionowa linia może trafić na oba końce zakresu kątów, więc zaglądamy też na drugą stronę.
    for (const [t, sign] of [[turn, 1], [turn + half, -1], [turn - half, -1]] as const) for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++)
      for (const k of cells.get(`${t + i}/${sign * away + j}`) ?? []) if (Math.abs(cross(k.u, sub(c.a, k.p))) < tol && Math.abs(cross(k.u, sub(c.b, k.p))) < tol) return k;
    const line: Line = { t: 'line', p: c.a, u, on: [], off: [] };
    const key = `${turn}/${away}`;
    const cell = cells.get(key);
    if (cell) cell.push(line); else cells.set(key, [line]);
    lines.push(line);
    return line;
  };
  const ringOf = (c: Arc): Ring => {
    const known = rings.find((k) => dist(k.c, c.c) < tol && Math.abs(k.r - c.r) < tol);
    if (known) return known;
    const ring: Ring = { t: 'ring', c: c.c, r: c.r, on: [], off: [] };
    rings.push(ring);
    return ring;
  };
  const put = (c: Curve, side: 'on' | 'off') => {
    if (c.t === 'seg') {
      if (dist(c.a, c.b) < tol) return;
      const l = lineOf(c);
      const [s, t] = [dot(l.u, sub(c.a, l.p)), dot(l.u, sub(c.b, l.p))];
      l[side].push([Math.min(s, t), Math.max(s, t)]);
      return;
    }
    const sweep = Math.min(Math.abs(c.sweep), TAU);
    if (sweep * c.r < tol) return;
    const from = normAngle(c.sweep > 0 ? c.a0 : c.a0 + c.sweep);
    const ring = ringOf(c)[side];
    if (from + sweep > TAU) ring.push([from, TAU], [0, from + sweep - TAU]); else ring.push([from, from + sweep]);
  };
  for (const c of visible) put(c, 'on');
  for (const c of hidden) put(c, 'off');

  const out = { visible: [] as Curve[], hidden: [] as Curve[] };
  for (const l of lines) {
    const on = join(l.on, tol);
    const piece = ([s, t]: Span): Curve => seg(add(l.p, mul(l.u, s)), add(l.p, mul(l.u, t)));
    out.visible.push(...on.map(piece));
    out.hidden.push(...minus(join(l.off, tol), on, tol).map(piece));
  }
  for (const k of rings) {
    const slack = tol / k.r;
    const on = join(k.on, slack);
    const pieces = (spans: Span[]): Curve[] => {
      // Łuk przecięty w kącie zero to nadal jeden łuk.
      const [first, last] = [spans[0], spans[spans.length - 1]];
      if (first && last && first !== last && first[0] < slack && last[1] > TAU - slack) spans = [...spans.slice(1, -1), [last[0], TAU + first[1]]];
      return spans.map(([s, t]) => (t - s > TAU - 2 * slack ? circle(k.c, k.r) : arc(k.c, k.r, s, t - s)));
    };
    out.visible.push(...pieces(on));
    out.hidden.push(...pieces(minus(join(k.off, slack), on, slack)));
  }
  return out;
}

function join(spans: readonly Span[], tol: number): Span[] {
  const out: Span[] = [];
  for (const [s, t] of [...spans].sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && s <= last[1] + tol) last[1] = Math.max(last[1], t); else out.push([s, t]);
  }
  return out;
}

/** Część a, której nie przykrywa b; oba zbiory są posortowane i rozłączne. */
function minus(a: readonly Span[], b: readonly Span[], tol: number): Span[] {
  const out: Span[] = [];
  for (const [s, t] of a) {
    let from = s;
    for (const [p, q] of b) {
      if (q <= from || p >= t) continue;
      if (p > from) out.push([from, p]);
      from = Math.max(from, q);
    }
    if (from < t) out.push([from, t]);
  }
  return out.filter(([s, t]) => t - s > 2 * tol);
}

/** Największe załamanie, przy którym dwa odcinki to jeszcze jedna krzywa, a nie narożnik. */
const BEND = Math.cos((20 * Math.PI) / 180);

/**
 * Łączy odcinki, na które silnik podzielił elipsę lub inną krzywą, w łamane.
 * Dzięki temu wzór kresek biegnie wzdłuż całej krzywej, a po rozbiciu i w DXF jest to jeden obiekt.
 */
export function chains(list: readonly Seg[], tol: number): Path[] {
  const key = (p: Vec) => `${Math.round(p.x / tol)},${Math.round(p.y / tol)}`;
  const at = new Map<string, number[]>();
  list.forEach((s, i) => { for (const k of [key(s.a), key(s.b)]) { const l = at.get(k); if (l) l.push(i); else at.set(k, [i]); } });
  const used = new Uint8Array(list.length);
  /** Następny odcinek za punktem p, gdy droga jest tylko jedna i prawie prosta. */
  const next = (i: number, from: Vec, p: Vec): { i: number; to: Vec } | null => {
    const l = at.get(key(p))!;
    if (l.length !== 2) return null;
    const j = l[0] === i ? l[1]! : l[0]!;
    if (used[j]) return null;
    const to = key(list[j]!.a) === key(p) ? list[j]!.b : list[j]!.a;
    const [u, w] = [sub(p, from), sub(to, p)];
    return dot(u, w) >= BEND * Math.hypot(u.x, u.y) * Math.hypot(w.x, w.y) ? { i: j, to } : null;
  };
  const out: Path[] = [];
  list.forEach((s, i) => {
    if (used[i]) return;
    used[i] = 1;
    const grow = (from: Vec, p: Vec): Vec[] => {
      const pts: Vec[] = [];
      for (let step = next(i, from, p), k = i; step; step = next(k, from, p)) { used[step.i] = 1; pts.push(step.to); [from, p, k] = [p, step.to, step.i]; }
      return pts;
    };
    const pts = [...grow(s.b, s.a).reverse(), s.a, s.b, ...grow(s.a, s.b)];
    const closed = pts.length > 3 && key(pts[0]!) === key(pts[pts.length - 1]!);
    out.push({ closed, pts: closed ? pts.slice(0, -1) : pts });
  });
  return out;
}
