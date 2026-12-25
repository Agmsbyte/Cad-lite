import { type Curve, arc, seg } from '../geometry/curves';
import { type Vec, DEG, add, angleOf, cross, dist, dot, len, lerp, mid, mul, norm, normAngle, perp, polar, sub, v } from '../geometry/vec';
import { textBox, textWidth } from './strokeFont';
import { type Run, limits, local, tolRuns } from './tolerance';
import { type DimEnt, type Settings, type TextEnt, paperUnit } from './types';

type DimText = Pick<TextEnt, 'type' | 'p' | 'text' | 'h' | 'rot' | 'ha' | 'va'>;

/** Wymiar rozłożony na to, co widać. Z tego korzysta ekran, PDF, DXF i zaznaczanie. */
export interface DimShape { curves: Curve[]; arrows: Vec[][]; /** Napis w kawałkach; więcej niż jeden tylko wtedy, gdy odchyłki stoją jedna nad drugą. */ texts: DimText[]; /** Środek napisu na jego linii bazowej. */ at: Vec; textQuad: Vec[]; value: number }

export function formatNumber(n: number, decimals: number): string {
  const s = n.toFixed(decimals);
  return (s.includes('.') ? s.replace(/\.?0+$/, '') : s).replace(/^-0$/, '0');
}

export function dimValue(e: DimEnt): number {
  // Wymiar połówkowy kończy się na osi, a pokazuje całość.
  const k = (e.factor ?? 1) * (e.half ? 2 : 1);
  // Na widoku przerwanym liczy się też to, co schowane.
  const b = e.skip ? add(e.b, e.skip) : e.b;
  if (e.kind === 'aligned') return k * dist(e.a, b);
  if (e.kind === 'radius') return k * dist(e.a, e.b);
  if (e.kind === 'diameter') return k * 2 * dist(e.a, e.b);
  if (e.kind === 'linear') return k * Math.abs(dot(sub(b, e.a), polar(v(0, 0), e.angle ?? 0, 1)));
  return angularSpan(e).sweep / DEG;
}

/** Wymiar nominalny do pasowania: ten, który widać na rysunku. 0 dla promienia i kąta, bo norma ich nie obejmuje. */
export const nominal = (e: DimEnt, s: Settings): number => (e.kind === 'radius' || e.kind === 'angular' ? 0 : Number(dimValue(e).toFixed(s.decimals)));

/** Opis wymiaru w kawałkach, z tolerancją i dopiskami użytkownika. */
export function dimRuns(e: DimEnt, s: Settings): Run[] {
  const value = dimValue(e);
  const n = local(formatNumber(value, s.decimals), s);
  const [lead, unit] = [{ linear: '', aligned: '', radius: 'R', diameter: 'Ø', angular: '' }[e.kind], e.kind === 'angular' ? '°' : ''];
  const own: Run[] = !e.tol ? [lead + n + unit]
    : e.tol.t === 'lim' ? [lead, limits(Number(value.toFixed(s.decimals)), e.tol.up, e.tol.low, s, unit)]
      : [lead + n + unit, ...tolRuns(e.tol, nominal(e, s), s, unit)];
  const text = e.text || '<>';
  const k = text.indexOf('<>');
  const all: Run[] = k < 0 ? [text] : [text.slice(0, k), ...own, text.slice(k + 2)];
  return all.reduce<Run[]>((out, r) => {
    const last = out[out.length - 1];
    if (typeof r === 'string' && typeof last === 'string') out[out.length - 1] = last + r; else out.push(r);
    return out;
  }, []).filter((r) => r !== '');
}

export const dimLabel = (e: DimEnt, s: Settings): string => dimRuns(e, s).map((r) => (typeof r === 'string' ? r : `${r.up} ${r.low}`)).join(' ');

/** Pismo odchyłek względem wymiaru i wysokość górnej odchyłki nad dolną, w wysokościach wymiaru. */
export const STACK = { size: 0.7, up: 0.98 };
/** Zero staje pod cyframi, a nie pod znakiem sąsiedniej odchyłki. */
const indent = (own: string, other: string): number => (/^[+-]/.test(own) || !/^[+-]/.test(other) ? 0 : textWidth('+'));

/** Rozstawia kawałki w jednym wierszu; wymiary w wysokościach pisma. */
function setLabel(runs: readonly Run[]): { width: number; height: number; parts: { text: string; x: number; y: number; h: number }[] } {
  const parts: { text: string; x: number; y: number; h: number }[] = [];
  let x = 0;
  for (const r of runs) {
    if (typeof r === 'string') { parts.push({ text: r, x, y: 0, h: 1 }); x += textWidth(r); continue; }
    x += x > 0 ? 0.15 : 0;
    const [a, b] = [indent(r.up, r.low), indent(r.low, r.up)];
    parts.push({ text: r.up, x: x + a * STACK.size, y: STACK.up, h: STACK.size }, { text: r.low, x: x + b * STACK.size, y: 0, h: STACK.size });
    x += Math.max(a + textWidth(r.up), b + textWidth(r.low)) * STACK.size;
  }
  return { width: x, height: runs.some((r) => typeof r !== 'string') ? STACK.up + STACK.size : 1, parts };
}

/** Kąt wymiarowany leży po tej stronie ramion, po której wskazano położenie łuku. */
function angularSpan(e: DimEnt): { c: Vec; a0: number; sweep: number; r: number } {
  const c = e.c ?? e.a;
  const a = angleOf(sub(e.a, c));
  const b = angleOf(sub(e.b, c));
  const at = angleOf(sub(e.at, c));
  const span = normAngle(b - a);
  const r = dist(c, e.at);
  return normAngle(at - a) <= span ? { c, a0: a, sweep: span, r } : { c, a0: b, sweep: normAngle(a - b), r };
}

/** Tekst czytelny od dołu lub od prawej, zgodnie z rysunkiem technicznym. */
const upright = (rot: number): number => (rot > Math.PI / 2 + 1e-6 || rot <= -Math.PI / 2 + 1e-6 ? rot + Math.PI : rot);

export function dimShape(e: DimEnt, s: Settings): DimShape {
  const u = paperUnit(s) * (e.size ?? 1);
  const h = s.dimText * u;
  const size = s.dimArrow * u;
  // Przy tekście 3,5 mm: odstęp 1 mm, a linie pomocnicze wychodzą 2 mm poza wymiarową.
  const gap = (h * 2) / 7;
  const over = (h * 4) / 7;
  const label = setLabel(dimRuns(e, s));
  const tw = label.width * h;
  const value = dimValue(e);
  const curves: Curve[] = [];
  const arrows: Vec[][] = [];
  const arrow = (tip: Vec, dir: Vec): void => {
    const back = add(tip, mul(dir, -size));
    const side = mul(perp(dir), size / 6);
    arrows.push([tip, add(back, side), sub(back, side)]);
  };
  /** Kończy wymiar napisem, którego środek linii bazowej jest w punkcie p. */
  const done = (p: Vec, rot: number): DimShape => {
    const [only] = label.parts;
    const texts: DimText[] = label.parts.length === 1 ? [{ type: 'text', p, text: only!.text, h, rot, ha: 'center', va: 'base' }]
      : label.parts.map((t) => ({ type: 'text', p: add(add(p, polar(v(0, 0), rot, t.x * h - tw / 2)), polar(v(0, 0), rot + Math.PI / 2, t.y * h)), text: t.text, h: h * t.h, rot, ha: 'left', va: 'base' }));
    const across = polar(v(0, 0), rot, tw / 2);
    const high = polar(v(0, 0), rot + Math.PI / 2, label.height * h);
    return { curves, arrows, texts, at: p, textQuad: texts.length === 1 ? textBox(texts[0]!) : [sub(p, across), add(p, across), add(add(p, across), high), add(sub(p, across), high)], value };
  };

  if (e.kind === 'linear' || e.kind === 'aligned') {
    let dir = e.kind === 'linear' ? polar(v(0, 0), e.angle ?? 0, 1) : norm(sub(e.b, e.a));
    if (dir.x === 0 && dir.y === 0) dir = v(1, 0);
    const n = perp(dir);
    const level = dot(sub(e.at, e.a), n);
    let p = add(e.a, mul(n, level));
    let q = add(e.b, mul(n, dot(sub(e.at, e.b), n)));
    let from = e.a;
    let to = e.b;
    if (e.half) {
      const [w, reach] = [dot(sub(q, p), dir) < 0 ? mul(dir, -1) : dir, dist(p, q)];
      const off = sub(p, e.a);
      if (len(off) > gap * 1.5) curves.push(seg(add(e.a, mul(norm(off), gap)), add(p, mul(norm(off), over))));
      // Linia wychodzi za oś, a gdy napis się nie mieści, ciągnie się aż pod nim.
      const fits = tw + 2 * gap <= reach;
      const end = add(q, mul(w, Math.max(size * 1.2, fits ? 0 : tw + 2 * gap - reach)));
      curves.push(seg(p, end));
      arrow(p, mul(w, -1));
      const turn = upright(angleOf(dir));
      return done(add(mid(p, fits ? q : end), polar(v(0, 0), turn + Math.PI / 2, gap)), turn);
    }
    if (dot(sub(q, p), dir) < 0) { [p, q] = [q, p]; [from, to] = [to, from]; }
    // Pomocnicze linie zostawiają odstęp przy obiekcie.
    for (const [o, d] of [[from, p], [to, q]] as const) {
      const w = sub(d, o);
      if (len(w) > gap * 1.5) curves.push(seg(add(o, mul(norm(w), gap)), add(d, mul(norm(w), over))));
    }
    const span = dist(p, q);
    const rot = upright(angleOf(dir));
    const up = polar(v(0, 0), rot + Math.PI / 2, gap);
    if (span > size * 2.6) {
      curves.push(seg(p, q));
      arrow(p, mul(dir, -1)); arrow(q, dir);
    } else {
      const ext = size * 2;
      curves.push(seg(add(p, mul(dir, -ext)), add(q, mul(dir, ext))));
      arrow(p, dir); arrow(q, mul(dir, -1));
    }
    if (tw + 2 * gap <= span) return done(add(mid(p, q), up), rot);
    // Za ciasno: tekst idzie za strzałkę na przedłużeniu linii.
    const start = size * 2.4;
    curves.push(seg(q, add(q, mul(dir, start + tw))));
    return done(add(add(q, mul(dir, start + tw / 2)), up), rot);
  }

  if (e.kind === 'radius' || e.kind === 'diameter') {
    const r = dist(e.a, e.b);
    const d = norm(sub(e.b, e.a));
    const tip = e.b;
    const away = sub(e.at, e.a);
    // Tekst poza okręgiem albo po drugiej stronie środka (typowe dla zaokrągleń) dostaje odnośnik z półką.
    if (len(away) > r || dot(away, d) < 0) {
      const land = v(e.at.x >= tip.x ? 1 : -1, 0);
      const elbow = e.at;
      const end = add(elbow, mul(land, tw + 2 * gap));
      curves.push(seg(tip, elbow), seg(elbow, end));
      arrow(tip, norm(sub(tip, elbow)));
      return done(add(mid(elbow, end), v(0, gap)), 0);
    }
    const rot = upright(angleOf(d));
    const start = e.kind === 'radius' ? e.a : add(e.a, mul(d, -r));
    curves.push(seg(start, tip));
    arrow(tip, d);
    if (e.kind === 'diameter') arrow(start, mul(d, -1));
    const at = e.kind === 'radius' ? mid(start, tip) : lerp(start, tip, 0.72);
    return done(add(at, polar(v(0, 0), rot + Math.PI / 2, gap)), rot);
  }

  const { c, a0, sweep, r } = angularSpan(e);
  curves.push(arc(c, r, a0, sweep));
  const p = polar(c, a0, r);
  const q = polar(c, a0 + sweep, r);
  for (const [o, tip] of [[e.a, p], [e.b, q]] as const) {
    const away = r - dist(c, o);
    const dir = norm(sub(tip, c));
    if (away > gap * 1.5) curves.push(seg(add(o, mul(dir, gap)), add(tip, mul(dir, over))));
  }
  const turn = Math.min(size / Math.max(r, 1e-9) / 2, sweep / 4);
  arrow(p, polar(v(0, 0), a0 - Math.PI / 2 + turn, 1));
  arrow(q, polar(v(0, 0), a0 + sweep + Math.PI / 2 - turn, 1));
  const m = a0 + sweep / 2;
  const down = Math.sin(m) < -1e-9;
  const rot = down ? m + Math.PI / 2 : m - Math.PI / 2;
  return done(polar(c, m, r + (down ? gap + h * label.height : gap)), rot);
}

/** Który z dwóch kierunków (poziomy, pionowy) wynika z położenia kursora. */
export function linearAngle(a: Vec, b: Vec, at: Vec): number {
  const lo = v(Math.min(a.x, b.x), Math.min(a.y, b.y));
  const hi = v(Math.max(a.x, b.x), Math.max(a.y, b.y));
  const dx = Math.max(lo.x - at.x, at.x - hi.x, 0);
  const dy = Math.max(lo.y - at.y, at.y - hi.y, 0);
  if (dx === 0 && dy === 0) return Math.abs(cross(sub(b, a), v(1, 0))) > Math.abs(dot(sub(b, a), v(1, 0))) ? Math.PI / 2 : 0;
  return dx > dy ? Math.PI / 2 : 0;
}
