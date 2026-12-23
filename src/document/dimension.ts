import { type Curve, arc, seg } from '../geometry/curves';
import { type Vec, DEG, add, angleOf, cross, dist, dot, len, lerp, mid, mul, norm, normAngle, perp, polar, sub, v } from '../geometry/vec';
import { textBox, textWidth } from './strokeFont';
import { type DimEnt, type Settings, type TextEnt, paperUnit } from './types';

type DimText = Pick<TextEnt, 'type' | 'p' | 'text' | 'h' | 'rot' | 'ha' | 'va'>;

/** Wymiar rozłożony na to, co widać. Z tego korzysta ekran, PDF, DXF i zaznaczanie. */
export interface DimShape { curves: Curve[]; arrows: Vec[][]; text: DimText; textQuad: Vec[]; value: number }

export function formatNumber(n: number, decimals: number): string {
  const s = n.toFixed(decimals);
  return (s.includes('.') ? s.replace(/\.?0+$/, '') : s).replace(/^-0$/, '0');
}

export function dimValue(e: DimEnt): number {
  const k = e.factor ?? 1;
  if (e.kind === 'aligned' || e.kind === 'radius') return k * dist(e.a, e.b);
  if (e.kind === 'diameter') return k * 2 * dist(e.a, e.b);
  if (e.kind === 'linear') return k * Math.abs(dot(sub(e.b, e.a), polar(v(0, 0), e.angle ?? 0, 1)));
  return angularSpan(e).sweep / DEG;
}

export function dimLabel(e: DimEnt, s: Settings): string {
  const n = formatNumber(dimValue(e), s.decimals);
  const auto = { linear: n, aligned: n, radius: `R${n}`, diameter: `Ø${n}`, angular: `${n}°` }[e.kind];
  return e.text ? e.text.replace('<>', auto) : auto;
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

export function dimShape(e: DimEnt, s: Settings): DimShape {
  const u = paperUnit(s) * (e.size ?? 1);
  const h = s.dimText * u;
  const size = s.dimArrow * u;
  // Przy tekście 3,5 mm: odstęp 1 mm, a linie pomocnicze wychodzą 2 mm poza wymiarową.
  const gap = (h * 2) / 7;
  const over = (h * 4) / 7;
  const label = dimLabel(e, s);
  const value = dimValue(e);
  const curves: Curve[] = [];
  const arrows: Vec[][] = [];
  const arrow = (tip: Vec, dir: Vec): void => {
    const back = add(tip, mul(dir, -size));
    const side = mul(perp(dir), size / 6);
    arrows.push([tip, add(back, side), sub(back, side)]);
  };
  const done = (text: DimText): DimShape => ({ curves, arrows, text, textQuad: textBox(text), value });
  const makeText = (p: Vec, rot: number, ha: TextEnt['ha'] = 'center', va: TextEnt['va'] = 'base'): DimText =>
    ({ type: 'text', p, text: label, h, rot, ha, va });

  if (e.kind === 'linear' || e.kind === 'aligned') {
    let dir = e.kind === 'linear' ? polar(v(0, 0), e.angle ?? 0, 1) : norm(sub(e.b, e.a));
    if (dir.x === 0 && dir.y === 0) dir = v(1, 0);
    const n = perp(dir);
    const level = dot(sub(e.at, e.a), n);
    let p = add(e.a, mul(n, level));
    let q = add(e.b, mul(n, dot(sub(e.at, e.b), n)));
    let from = e.a;
    let to = e.b;
    if (dot(sub(q, p), dir) < 0) { [p, q] = [q, p]; [from, to] = [to, from]; }
    // Pomocnicze linie zostawiają odstęp przy obiekcie.
    for (const [o, d] of [[from, p], [to, q]] as const) {
      const w = sub(d, o);
      if (len(w) > gap * 1.5) curves.push(seg(add(o, mul(norm(w), gap)), add(d, mul(norm(w), over))));
    }
    const span = dist(p, q);
    const tw = textWidth(label) * h;
    let rot = angleOf(dir);
    // Tekst czytelny od dołu lub od prawej, zgodnie z rysunkiem technicznym.
    if (rot > Math.PI / 2 + 1e-6 || rot <= -Math.PI / 2 + 1e-6) rot += Math.PI;
    const up = polar(v(0, 0), rot + Math.PI / 2, gap);
    if (span > size * 2.6) {
      curves.push(seg(p, q));
      arrow(p, mul(dir, -1)); arrow(q, dir);
    } else {
      const ext = size * 2;
      curves.push(seg(add(p, mul(dir, -ext)), add(q, mul(dir, ext))));
      arrow(p, dir); arrow(q, mul(dir, -1));
    }
    if (tw + 2 * gap <= span) return done(makeText(add(mid(p, q), up), rot));
    // Za ciasno: tekst idzie za strzałkę na przedłużeniu linii.
    const start = size * 2.4;
    curves.push(seg(q, add(q, mul(dir, start + tw))));
    return done(makeText(add(add(q, mul(dir, start + tw / 2)), up), rot));
  }

  if (e.kind === 'radius' || e.kind === 'diameter') {
    const r = dist(e.a, e.b);
    const d = norm(sub(e.b, e.a));
    const tip = e.b;
    const away = sub(e.at, e.a);
    const tw = textWidth(label) * h;
    // Tekst poza okręgiem albo po drugiej stronie środka (typowe dla zaokrągleń) dostaje odnośnik z półką.
    if (len(away) > r || dot(away, d) < 0) {
      const land = v(e.at.x >= tip.x ? 1 : -1, 0);
      const elbow = e.at;
      const end = add(elbow, mul(land, tw + 2 * gap));
      curves.push(seg(tip, elbow), seg(elbow, end));
      arrow(tip, norm(sub(tip, elbow)));
      return done(makeText(add(mid(elbow, end), v(0, gap)), 0));
    }
    let rot = angleOf(d);
    if (rot > Math.PI / 2 + 1e-6 || rot <= -Math.PI / 2 + 1e-6) rot += Math.PI;
    const start = e.kind === 'radius' ? e.a : add(e.a, mul(d, -r));
    curves.push(seg(start, tip));
    arrow(tip, d);
    if (e.kind === 'diameter') arrow(start, mul(d, -1));
    const at = e.kind === 'radius' ? mid(start, tip) : lerp(start, tip, 0.72);
    return done(makeText(add(at, polar(v(0, 0), rot + Math.PI / 2, gap)), rot));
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
  return done(makeText(polar(c, m, r + (down ? gap + h : gap)), rot));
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
