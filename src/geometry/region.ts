import { type Curve, type Path, curvesToPath, endOf, flatten, lengthOf, pointAt, reversed, signedArea, startOf, subCurve, tangentAt } from './curves';
import { insideLoops } from './clip';
import { simplify, splitIndexed } from './offset';
import { type Vec, angleOf, dist, normAngle, tolFor, TAU } from './vec';

export interface Region {
  outer: Path; holes: Path[];
  /** Numery krzywych wejściowych, z których powstał obrys razem z wyspami. */
  sources: ReadonlySet<number>;
}

interface Half { curve: Curve; from: number; to: number; twin: number; angle: number; bend: number; next: number; sources: readonly number[] }
interface Face { curves: Curve[]; area: number; loop: Vec[]; comp: number; sources: Set<number> }

/** Najmniejszy zamknięty obszar wokół punktu seed, złożony z dowolnych przecinających się krzywych. */
export function findRegion(curves: readonly Curve[], seed: Vec): Region | null {
  const { faces, region, tol } = arrangement(curves);
  let outer: Face | null = null;
  for (const f of faces) if (f.area > tol * tol && insideLoops(seed, [f.loop]) && (!outer || f.area < outer.area)) outer = f;
  return outer && region(outer);
}

/** Wszystkie zamknięte obszary, na które krzywe dzielą płaszczyznę. */
export function allRegions(curves: readonly Curve[]): Region[] {
  const { faces, region, tol } = arrangement(curves);
  return faces.filter((f) => f.area > tol * tol).map(region);
}

/** Krzywe → podział w przecięciach → graf planarny → ściany; region() dokłada do ściany leżące w niej wyspy. */
function arrangement(curves: readonly Curve[]): { faces: Face[]; region: (face: Face) => Region; tol: number } {
  const pieces: { c: Curve; source: number }[] = [];
  for (const { curve: c, source } of splitIndexed(curves)) {
    // Długi łuk dzielimy, żeby każda krawędź miała dwa różne końce.
    if (c.t === 'arc' && Math.abs(c.sweep) > Math.PI) pieces.push({ c: subCurve(c, 0, 0.5), source }, { c: subCurve(c, 0.5, 1), source });
    else pieces.push({ c, source });
  }

  let size = 1;
  for (const { c } of pieces) size = Math.max(size, Math.abs(startOf(c).x), Math.abs(startOf(c).y));
  const tol = Math.max(1e-7, tolFor(size) * 1000);
  const nodeAt = nodeTable(tol);

  // Pokrywające się krawędzie zostają raz, ale pamiętają wszystkie swoje źródła.
  const unique = new Map<string, { c: Curve; a: number; b: number; sources: number[] }>();
  for (const { c, source } of pieces) {
    const [a, b] = [nodeAt(startOf(c)), nodeAt(endOf(c))];
    if (!(lengthOf(c) > tol) || a === b) continue;
    const key = `${Math.min(a, b)}/${Math.max(a, b)}/${nodeAt(pointAt(c, 0.5))}`;
    const old = unique.get(key);
    if (old) old.sources.push(source); else unique.set(key, { c, a, b, sources: [source] });
  }
  let edges = [...unique.values()];

  // Ślepe końce nie ograniczają żadnego obszaru.
  for (;;) {
    const deg = new Map<number, number>();
    for (const e of edges) for (const n of [e.a, e.b]) deg.set(n, (deg.get(n) ?? 0) + 1);
    const kept = edges.filter((e) => deg.get(e.a)! > 1 && deg.get(e.b)! > 1);
    if (kept.length === edges.length) break;
    edges = kept;
  }

  const half: Half[] = [];
  const outgoing = new Map<number, number[]>();
  for (const e of edges) {
    const i = half.length;
    half.push(makeHalf(e.c, e.a, e.b, i + 1, e.sources), makeHalf(reversed(e.c), e.b, e.a, i, e.sources));
    for (const [n, h] of [[e.a, i], [e.b, i + 1]] as const) {
      const list = outgoing.get(n);
      if (list) list.push(h); else outgoing.set(n, [h]);
    }
  }
  for (const list of outgoing.values()) {
    list.sort((i, j) => {
      const p = half[i]!;
      const q = half[j]!;
      const d = p.angle - q.angle;
      return Math.abs(d) > 1e-7 ? d : p.bend - q.bend;
    });
    // Ściana po lewej: po dojściu do węzła skręcamy w pierwszą krawędź zgodnie z ruchem wskazówek.
    list.forEach((h, k) => { half[half[h]!.twin]!.next = list[(k + list.length - 1) % list.length]!; });
  }

  const comp = components(edges);
  const done = new Uint8Array(half.length);
  const faces: Face[] = [];
  for (let i = 0; i < half.length; i++) {
    if (done[i]) continue;
    const loop: Curve[] = [];
    const sources = new Set<number>();
    for (let h = i; !done[h]; h = half[h]!.next) { done[h] = 1; loop.push(half[h]!.curve); half[h]!.sources.forEach((s) => sources.add(s)); }
    const pts: Vec[] = [];
    for (const c of loop) pts.push(...flatten(c, Math.max(tol, lengthOf(c) * 1e-4), true));
    faces.push({ curves: loop, area: signedArea(loop), loop: pts, comp: comp(half[i]!.from), sources });
  }

  const toPath = (c: Curve[]): Path => curvesToPath(simplify(c, true), true);
  const region = (face: Face): Region => {
    const inner = faces.filter((f) => f.area < -tol * tol && f.comp !== face.comp && insideLoops(f.loop[0]!, [face.loop]));
    const holes = inner.filter((f) => !inner.some((g) => g !== f && Math.abs(g.area) > Math.abs(f.area) && insideLoops(f.loop[0]!, [g.loop])));
    return { outer: toPath(face.curves), holes: holes.map((h) => toPath(h.curves)), sources: new Set([face, ...holes].flatMap((f) => [...f.sources])) };
  };
  return { faces, region, tol };
}

function makeHalf(curve: Curve, from: number, to: number, twin: number, sources: readonly number[]): Half {
  const a = normAngle(angleOf(tangentAt(curve, 0)));
  return {
    curve, from, to, twin, sources, next: -1,
    angle: TAU - a < 1e-7 ? 0 : a,
    bend: curve.t === 'arc' ? Math.sign(curve.sweep) / curve.r : 0,
  };
}

function nodeTable(tol: number): (p: Vec) => number {
  const cells = new Map<string, { p: Vec; id: number }[]>();
  const cell = tol * 4;
  let count = 0;
  return (p) => {
    const cx = Math.floor(p.x / cell);
    const cy = Math.floor(p.y / cell);
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++)
        for (const n of cells.get(`${cx + i},${cy + j}`) ?? []) if (dist(n.p, p) <= tol) return n.id;
    const key = `${cx},${cy}`;
    const list = cells.get(key);
    const node = { p, id: count++ };
    if (list) list.push(node); else cells.set(key, [node]);
    return node.id;
  };
}

function components(edges: readonly { a: number; b: number }[]): (n: number) => number {
  const parent = new Map<number, number>();
  const find = (n: number): number => {
    let r = n;
    while (parent.get(r) !== undefined && parent.get(r) !== r) r = parent.get(r)!;
    parent.set(n, r);
    return r;
  };
  for (const e of edges) parent.set(find(e.a), find(e.b));
  return find;
}
