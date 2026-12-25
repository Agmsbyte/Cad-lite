import { insideLoops } from './clip';
import { type Curve, type Path, arc, curvesToPath, endOf, flattenPath, isFull, pathCurves, pointAt, reversed, startOf, subCurve } from './curves';
import { intersect } from './intersect';
import { type Vec, TAU, angleOf, dist, normAngle, sub } from './vec';

/** Przycinanie do koła: krzywe i obszary kreskowania, z zachowaniem prawdziwych łuków. */

const cuts = (c: Curve, disc: Curve): number[] => {
  const t = intersect(c, disc).map((h) => h.t1).sort((a, b) => a - b);
  return t.filter((x, i) => i === 0 || x - t[i - 1]! > 1e-9);
};

/** Kawałki krzywej leżące wewnątrz koła. */
export function clipCurve(c: Curve, o: Vec, r: number): Curve[] {
  const eps = r * 1e-9;
  const inside = (k: Curve) => dist(pointAt(k, 0.5), o) <= r + eps;
  const t = cuts(c, arc(o, r, 0, TAU));
  const full = c.t === 'arc' && isFull(c);
  if (!t.length || (full && t.length < 2)) return inside(c) && dist(startOf(c), o) <= r + eps ? [c] : [];
  return pieces(c, t, inside);
}

/** Kawałki krzywej podzielonej w parametrach t, które spełniają warunek. */
export function pieces(c: Curve, t: readonly number[], inside: (k: Curve) => boolean): Curve[] {
  // Pełny okrąg nie ma początku, więc dzielimy go tylko w miejscach przecięcia.
  if (t.length && c.t === 'arc' && isFull(c)) return t.map((a, i) => arc(c.c, c.r, c.a0 + c.sweep * a, c.sweep * ((t[i + 1] ?? t[0]! + 1) - a))).filter(inside);
  const at = [0, ...t, 1];
  return at.slice(1).flatMap((b, i) => { const a = at[i]!; if (b - a < 1e-9) return []; const k = a === 0 && b === 1 ? c : subCurve(c, a, b); return inside(k) ? [k] : []; });
}

/** Część wspólna obszaru (pętle z otworami, reguła parzystości) i koła. */
export function clipLoops(loops: readonly Path[], o: Vec, r: number): Path[] {
  const whole: Path[] = [];
  const pieces: Curve[] = [];
  const angles: number[] = [];
  const disc = arc(o, r, 0, TAU);
  for (const l of loops) {
    const curves = pathCurves({ ...l, closed: true });
    const hits = curves.flatMap((c) => intersect(c, disc).map((h) => h.p));
    const parts = curves.flatMap((c) => clipCurve(c, o, r));
    // Pętla, która okręgu nie przecina, jest cała w środku albo cała poza nim.
    if (!hits.length) { if (parts.length) whole.push({ ...l, closed: true }); continue; }
    pieces.push(...parts);
    angles.push(...hits.map((p) => normAngle(angleOf(sub(p, o)))));
  }
  const flat = loops.map((l) => flattenPath({ ...l, closed: true }, r * 1e-4));
  const covered = (a: number) => insideLoops({ x: o.x + r * Math.cos(a), y: o.y + r * Math.sin(a) }, flat);
  const at = angles.sort((a, b) => a - b).filter((a, i, l) => i === 0 || a - l[i - 1]! > 1e-7);
  if (at.length > 1 && at[0]! + TAU - at[at.length - 1]! < 1e-7) at.pop();
  // Brzegiem wyniku są też te fragmenty okręgu, które leżą w obszarze.
  if (!at.length) { if (covered(0.7)) whole.push(curvesToPath([disc], true)); return whole; }
  at.forEach((a, i) => { const sweep = (at[i + 1] ?? at[0]! + TAU) - a; if (covered(a + sweep / 2)) pieces.push(arc(o, r, a, sweep)); });
  return [...whole, ...rings(pieces, r * 1e-5)];
}

/** Składa kawałki brzegu w zamknięte pętle; kierunek kawałków nie ma znaczenia. */
export function rings(pieces: readonly Curve[], tol: number): Path[] {
  const left = pieces.filter((c) => dist(startOf(c), endOf(c)) > tol || dist(pointAt(c, 0.5), startOf(c)) > tol);
  const out: Path[] = [];
  while (left.length) {
    const chain = [left.pop()!];
    const start = startOf(chain[0]!);
    for (;;) {
      const end = endOf(chain[chain.length - 1]!);
      if (dist(end, start) <= tol) { out.push(curvesToPath(chain, true)); break; }
      let best = -1;
      let near = tol;
      left.forEach((c, i) => { const d = Math.min(dist(startOf(c), end), dist(endOf(c), end)); if (d <= near) { near = d; best = i; } });
      if (best < 0) break;
      const [next] = left.splice(best, 1) as [Curve];
      chain.push(dist(startOf(next), end) <= dist(endOf(next), end) ? next : reversed(next));
    }
  }
  return out;
}
