import { type Curve, arc, seg } from '../geometry/curves';
import { type Mat, apply, compose, rotation, scaling, translation } from '../geometry/mat';
import { type Vec, TAU, add, angleOf, dist, dot, len, mul, norm, perp, polar, sub, v } from '../geometry/vec';
import { type LeaderShape, leaderSide } from './leader';
import { LINE_SPACING, textWidth } from './strokeFont';
import { type Finish, type LeaderEnt, type Settings, paperUnit } from './types';

/**
 * Znak chropowatości według ISO 1302. Jest odnośnikiem o własnym wyglądzie: stoi ostrzem na krawędzi (at = strzałka)
 * albo na półce na końcu linii ze strzałką. Wymiary znaku podajemy w wysokościach pisma.
 */

const R3 = Math.sqrt(3);
const SHORT = 1.4;
const LONG = 3;
/** Tak daleko od krawędzi, w wysokościach pisma, wskazane miejsce oznacza jeszcze samą stronę krawędzi. */
const REACH = 4;

export const isMark = (e: { type: string }): e is LeaderEnt & { finish: Finish } => e.type === 'leader' && (e as LeaderEnt).look === 'finish';
/** Znak przestawiony ręcznie przestaje trzymać się miejsca nad tabelką. */
export const undocked = (f: Finish): Finish => { const { dock: _, ...rest } = f; return rest; };
/** Czy znak stoi wprost na krawędzi? */
export const stands = (e: LeaderEnt): boolean => dist(e.at, e.tips[0]!) < 1e-6 * (1 + len(e.at));

interface Flat { curves: Curve[]; text: Vec; over: Vec; brackets: [Vec, Vec] | null; left: number; right: number; top: number }

/** Znak postawiony ostrzem w początku układu. */
function flat(kind: Finish['kind'], rows: readonly string[], method: string, all: boolean): Flat {
  const wide = Math.max(textWidth(method), ...rows.map(textWidth));
  const high = Math.max(LONG, 1.3 + LINE_SPACING * (rows.length - 1));
  const [a, b] = [SHORT / R3, high / R3];
  const curves: Curve[] = [seg(v(-a, SHORT), v(0, 0)), seg(v(0, 0), v(b, high))];
  if (kind === 'cut') curves.push(seg(v(-a, SHORT), v(a, SHORT)));
  if (kind === 'keep') curves.push(arc(v(0, (SHORT * 2) / 3), SHORT / 3, 0, TAU));
  const from = b + 0.15;
  let right = b;
  if (wide > 0) { right = from + wide + 0.15; curves.push(seg(v(b, high), v(right, high))); }
  let brackets: [Vec, Vec] | null = null;
  if (all) {
    // W nawiasie znak podstawowy: pozostałe powierzchnie mają oznaczenia na rysunku.
    const paren = textWidth('(') * BRACKET;
    const open = right + 0.4;
    const x = open + paren + a * 0.8;
    curves.push(seg(v(x - a * 0.8, SHORT * 0.8 + 0.2), v(x, 0.2)), seg(v(x, 0.2), v(x + 2 / R3, 2.2)));
    brackets = [v(open, 0.3), v(x + 2 / R3, 0.3)];
    right = x + 2 / R3 + paren;
  }
  return { curves, text: v(from, high - 1.3), over: v(from, high + 0.3), brackets, left: -a, right, top: high + (method ? 1.3 : 0) };
}
const BRACKET = 1.9;

const map = (m: Mat, c: Curve, k: number): Curve => (c.t === 'seg' ? seg(apply(m, c.a), apply(m, c.b)) : arc(apply(m, c.c), c.r * k, c.a0, c.sweep));

/** Znak czyta się od dołu albo z prawej strony arkusza. */
const readable = (n: number): boolean => { const a = Math.atan2(Math.sin(n - Math.PI / 2), Math.cos(n - Math.PI / 2)); return a > -Math.PI / 2 + 1e-6 && a <= Math.PI / 2 + 1e-6; };

export function finishShape(e: LeaderEnt & { finish: Finish }, s: Settings): LeaderShape {
  const u = paperUnit(s) * (e.size ?? 1);
  const h = s.dimText * u;
  const size = s.dimArrow * u;
  const { kind, method = '', all = false, n = Math.PI / 2 } = e.finish;
  const rows = e.text.trim() ? e.text.split('\n') : [];
  const f = flat(kind, rows, method, all);
  const tip = e.tips[0]!;
  const curves: Curve[] = [];
  const fills: Vec[][] = [];

  let origin = tip;
  let rot = 0;
  if (stands(e) && (all || readable(n))) rot = all ? 0 : n - Math.PI / 2;
  else {
    // Z pozostałych stron znak stałby do góry nogami, więc wyprowadza go strzałka.
    const d = polar(v(0, 0), n, 1);
    const at = stands(e) ? add(tip, mul(d, (d.y < -0.5 ? (f.top + 1) / -d.y : 2.5) * h)) : e.at;
    const side = leaderSide({ ...e, at });
    origin = v(at.x + (side > 0 ? -f.left + 0.2 : -f.right - 0.1) * h, at.y);
    curves.push(seg(tip, at), seg(at, v(origin.x - side * (f.left - 0.2) * h, at.y)));
    const back = norm(sub(tip, at));
    if (e.end !== 'none' && dist(tip, at) > size * 0.8) {
      const base = add(tip, mul(back, -size));
      const wing = mul(perp(back), size / 6);
      fills.push(e.end === 'dot' ? Array.from({ length: 16 }, (_, i) => polar(tip, (i * TAU) / 16, size / 4)) : [tip, add(base, wing), sub(base, wing)]);
    }
  }
  const m = compose(translation(origin), compose(rotation(rot), scaling(h)));
  curves.push(...f.curves.map((c) => map(m, c, h)));
  const write = (text: string, p: Vec, k = 1) => ({ type: 'text' as const, p: apply(m, p), text, h: h * k, rot, ha: 'left' as const, va: 'base' as const });
  const extra = [...(method ? [write(method, f.over)] : []), ...(f.brackets ? [write('(', f.brackets[0], BRACKET), write(')', f.brackets[1], BRACKET)] : [])];
  return { curves, fills, text: rows.length ? write(rows.join('\n'), f.text) : null, extra, quad: [v(f.left, 0), v(f.right, 0), v(f.right, f.top), v(f.left, f.top)].map((p) => apply(m, p)) };
}

/** Prostopadła do krawędzi po stronie wskazanej wektorem; gdy nie rozstrzyga, strona, z której znak da się czytać. */
export function normalAt(edge: Vec, side: Vec): number {
  const n = norm(perp(edge));
  const k = dot(n, side);
  if (Math.abs(k) > 1e-6 * (1 + len(side))) return angleOf(mul(n, Math.sign(k)));
  return angleOf(readable(angleOf(n)) ? n : mul(n, -1));
}

/** Ustawia znak według wskazanego miejsca: blisko krawędzi stoi na niej po tej stronie, a dalej dostaje strzałkę. */
export function settle<T extends Pick<LeaderEnt, 'tips' | 'at' | 'size' | 'finish'>>(e: T, to: Vec, edge: Vec | null, s: Settings): T {
  const tip = e.tips[0]!;
  const d = sub(to, tip);
  const n = edge ? normalAt(edge, d) : Math.PI / 2;
  const near = len(d) < REACH * s.dimText * paperUnit(s) * (e.size ?? 1);
  return { ...e, at: near ? tip : to, finish: { ...e.finish!, n } };
}

/** Zapisuje chropowatość tak jak na rysunku: sama liczba oznacza Ra. */
export function finishText(input: string, s: Settings): string {
  const t = input.replace(/\\P/g, '\n').trim();
  if (t === '-') return '';
  return t.split('\n').map((r) => r.trim()).map((r) => (/^\d+([.,]\d+)?$/.test(r) ? `Ra ${r}` : r)).map((r) => (s.comma ? r.replace(/(\d)\.(\d)/g, '$1,$2') : r)).join('\n');
}
