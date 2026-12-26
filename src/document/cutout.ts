import { boxOf } from '../geometry/bbox';
import { insideLoops } from '../geometry/clip';
import type { Curve } from '../geometry/curves';
import { splitByLoop, trimLoops } from '../geometry/loopcut';
import { tidy } from '../geometry/tidy';
import { type Vec, add, dist, mul, norm, perp, sub, v } from '../geometry/vec';
import { along } from './features';
import { type Frame, dot3, project } from './looks';
import type { Cutout, HoleAt, Projection, ViewEnt } from './types';

/**
 * Przekrój cząstkowy, czyli wyrwanie. Tak jak w półprzekroju silnik składa dwa rzuty: w obrysie pokazuje pełny przekrój,
 * a poza nim zwykły widok. Granicą jest cienka linia rysowana jak od ręki.
 */

// ── Granica ─────────────────────────────────────────────────────────────────

/** Gładka zamknięta linia przez podane punkty, jako łamana. */
export function smooth(pts: readonly Vec[]): Vec[] {
  const n = pts.length;
  const at = (i: number) => pts[((i % n) + n) % n]!;
  const round = pts.reduce((s, p, i) => s + dist(p, at(i + 1)), 0);
  return pts.flatMap((p1, i) => {
    const [p0, p2, p3] = [at(i - 1), at(i + 1), at(i + 2)];
    // Styczne skrócone przy krótkich odcinkach, żeby nierówno rozstawione punkty nie robiły pętli.
    const l = dist(p1, p2);
    const way = (a: Vec, b: Vec, c: Vec) => { const [d0, d1] = [dist(a, b), dist(b, c)]; return d0 + d1 > 0 ? mul(sub(c, a), l / (d0 + d1)) : v(0, 0); };
    const [m1, m2] = [way(p0, p1, p2), way(p1, p2, p3)];
    const k = Math.min(24, Math.max(3, Math.ceil(l / (round / 160 || 1))));
    return Array.from({ length: k }, (_, j) => {
      const t = j / k;
      const [t2, t3] = [t * t, t * t * t];
      return add(add(mul(p1, 2 * t3 - 3 * t2 + 1), mul(m1, t3 - 2 * t2 + t)), add(mul(p2, 3 * t2 - 2 * t3), mul(m2, t3 - t2)));
    });
  });
}

/** Falisty owal wpisany w prostokąt o podanych narożnikach; k mówi, ile milimetrów papieru ma jednostka, bo fala ma na arkuszu zawsze podobną wielkość. */
export function ovalWave(a: Vec, b: Vec, k: number): Vec[] {
  const [w, h] = [Math.abs(b.x - a.x) / 2, Math.abs(b.y - a.y) / 2];
  const c = v((a.x + b.x) / 2, (a.y + b.y) / 2);
  const bend = (x: number) => Math.sign(x) * Math.abs(x) ** (2 / 3);
  const base = Array.from({ length: 480 }, (_, i) => { const t = (i / 480) * 2 * Math.PI; return v(c.x + w * bend(Math.cos(t)), c.y + h * bend(Math.sin(t))); });
  const steps = base.map((p, i) => dist(p, base[(i + 1) % base.length]!));
  const round = steps.reduce((x, y) => x + y, 0);
  const n = Math.max(12, Math.round((round * k) / 3));
  const deep = Math.min(1.1 / k, Math.min(w, h) * 0.1);
  // Dwie fale o różnej długości, żeby linia nie wyglądała jak sprężyna; obie zamykają się w całości.
  const [long, short] = [Math.max(2, Math.round((round * k) / 23)), Math.max(3, Math.round((round * k) / 13))];
  const out: Vec[] = [];
  let [i, done] = [0, 0];
  for (let j = 0; j < n; j++) {
    const s = (round * j) / n;
    while (done + steps[i]! < s) { done += steps[i]!; i++; }
    const [p, q] = [base[i]!, base[(i + 1) % base.length]!];
    const u = norm(sub(q, p));
    const wave = 1 + 0.55 * Math.sin((2 * Math.PI * short * j) / n) + 0.45 * Math.sin((2 * Math.PI * long * j) / n + 1.3);
    out.push(add(add(p, mul(u, s - done)), mul(perp(u), deep * wave)));
  }
  return out;
}

// ── Na rzucie ───────────────────────────────────────────────────────────────

/** Wyrwanie takie, jakie ma być teraz: obrys przesunięty razem z otworem i głębokość płaszczyzny; null = środek bryły. */
export interface OpenCutout { readonly loop: readonly Vec[]; readonly depth: number | null }

export function resolveCutouts(e: Pick<ViewEnt, 'cutouts'>, frame: Frame, holes: () => readonly HoleAt[]): OpenCutout[] {
  if (!e.cutouts?.length) return [];
  const list = e.cutouts.some((c) => c.hole) ? holes() : [];
  return e.cutouts.map((c) => {
    const f = c.hole && list.find((h) => h.owner === c.hole![0] && h.f.id === c.hole![1])?.f;
    const d = f && c.from ? sub(project(frame, f.at), c.from) : v(0, 0);
    return { loop: smooth(c.pts).map((p) => add(p, d)), depth: c.depth ?? (f ? dot3(f.at, frame.back) : null) };
  });
}

/** Otwór, przez którego oś powinna przejść płaszczyzna: widziany z boku, w obrysie, najbliżej patrzącego. */
export function holeIn(loop: readonly Vec[], frame: Frame, holes: readonly HoleAt[]): HoleAt | null {
  const b = boxOf(loop);
  const c = v((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2);
  const found = holes.flatMap((h) => {
    if (h.f.kind === 'stud' || h.f.kind === 'boss' || Math.abs(dot3(h.f.dir, frame.back)) > 1e-6) return [];
    const long = h.f.depth ?? Math.max(h.f.reach ?? 0, ...(h.f.walls ?? []).map((w) => w[1]));
    const pts = Array.from({ length: 13 }, (_, i) => project(frame, along(h.f, (long * i) / 12))).filter((p) => insideLoops(p, [loop]));
    return pts.length ? [{ h, level: dot3(h.f.at, frame.back), away: Math.min(...pts.map((p) => dist(p, c))) }] : [];
  });
  const size = Math.max(b.maxX - b.minX, b.maxY - b.minY);
  return found.sort((x, y) => (Math.abs(x.level - y.level) > size * 1e-6 ? y.level - x.level : x.away - y.away))[0]?.h ?? null;
}

export function setCutouts(e: ViewEnt, list: readonly Cutout[]): ViewEnt {
  const { cutouts: _, ...rest } = e;
  return list.length ? { ...rest, cutouts: list } : rest;
}

// ── W silniku ───────────────────────────────────────────────────────────────

/** Wstawia pełny przekrój w obrys. Krawędzi niewidocznych w przekroju się nie rysuje. */
export function insertCutout(base: Projection, cut: Projection, loop: readonly Vec[]): Projection {
  const both = (a: readonly Curve[] = [], b: readonly Curve[] = []) => [...splitByLoop(a, loop).outside, ...splitByLoop(b, loop).inside];
  const threads = base.threads || cut.threads ? tidy(both(base.threads?.visible, cut.threads?.visible), both(base.threads?.hidden)) : undefined;
  const { cuts: _, threads: _t, ...rest } = base;
  return {
    ...rest,
    // Kreski przechodzące przez granicę łączą się z powrotem, żeby wymiar trafiał w prawdziwe końce.
    ...tidy(both(base.visible, cut.visible), both(base.hidden)),
    axes: tidy(both(base.axes, cut.axes)).visible,
    cuts: [...(base.cuts ?? []).map((c) => ({ part: c.part, loops: trimLoops(c.loops, loop, false) })), ...(cut.cuts ?? []).map((c) => ({ part: c.part, loops: trimLoops(c.loops, loop, true) }))].filter((c) => c.loops.length),
    ...(threads && { threads }),
  };
}
