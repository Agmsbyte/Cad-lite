import { isFull } from '../geometry/curves';
import { type Vec, add, cross, dist, dot, mul, norm, perp, sub, v } from '../geometry/vec';
import { trace } from './dimLinks';
import type { Drawing } from './document';
import { along, crosses } from './features';
import { heirsOf, lengthOf } from './holeMoves';
import { type Frame, dot3, frameOf, project, sameFrame, sectionFrame, unproject } from './looks';
import { pointsOf } from './points';
import { carried } from './profile';
import { type ViewState, extentOf } from './projection';
import { bentPath, cuttingOf, mainIn, spaced, stripsOf } from './steps';
import type { Feature, Projection, Section, ViewEnt } from './types';

/**
 * Linia cięcia idzie za otworami, przez których środki przechodzi. Otwory nie są w niej zapisane: widać je z położenia sprzed zmiany
 * bryły, więc działa to także w starych rysunkach, a linia przesunięta ręcznie sama wiąże się z tym, przez co teraz przechodzi.
 */

/** Miejsce, przez które przechodzi linia, przed zmianą i po niej; reach to połowa szerokości otworu wzdłuż linii. */
export interface Anchor { readonly was: Vec; readonly now: Vec; readonly reach: number }
/** Otwór, który do linii nie należy; nowy uskok nie powinien go przecinać, bo na przekroju zostałoby pół otworu. */
export interface Obstacle { readonly p: Vec; readonly reach: number }
/** Linia cięcia na płaszczyźnie rzutu: łamana z głównym odcinkiem albo prosta przez q w kierunku d. */
export type CutLine = { readonly pts: readonly Vec[]; readonly main: number } | { readonly q: Vec; readonly d: Vec };

const lift = (p: Vec) => ({ ...p, z: 0 });
/** Odcinek łamanej, na którym leży punkt. Pierwszy i ostatni sięgają poza swoje końce, bo za nimi cięcie idzie dalej. */
export function segmentAt(pts: readonly Vec[], p: Vec, tol: number): number {
  const n = pts.length - 1;
  return cuttingOf(pts.map(lift)).find((i) => {
    const [a, u, l] = [pts[i]!, norm(sub(pts[i + 1]!, pts[i]!)), dist(pts[i]!, pts[i + 1]!)];
    const t = dot(sub(p, a), u);
    return Math.abs(cross(u, sub(p, a))) <= tol && (i === 0 || t >= -tol) && (i === n - 1 || t <= l + tol);
  }) ?? -1;
}

/**
 * Linia przez nowe miejsca. find mówi, dokąd przeszedł wierzchołek, który nie stoi w otworze; whole to przesunięcie całej bryły.
 * Bez zmiany zwraca tę samą linię. null, gdy żadna taka linia nie przejdzie przez wszystkie otwory.
 */
export function followLine(line: CutLine, anchors: readonly Anchor[], find: (p: Vec) => Vec | null, whole: Vec | null, tol: number, others: readonly Obstacle[] = []): CutLine | null {
  if (whole) return shifted(line, whole, tol);
  if (!anchors.length && 'q' in line) return line;
  const next = 'q' in line || parallel(line.pts) ? followSteps(line, anchors, tol, others) : followBent(line, anchors, find, tol);
  return next && still(line, next, tol * 1e-3) ? line : next;
}

const shifted = (l: CutLine, d: Vec, tol: number): CutLine => {
  const next = 'q' in l ? { ...l, q: add(l.q, d) } : { ...l, pts: l.pts.map((p) => add(p, d)) };
  return still(l, next, tol * 1e-3) ? l : next;
};
function still(a: CutLine, b: CutLine, tol: number): boolean {
  if ('q' in a) return 'q' in b && Math.abs(cross(a.d, b.d)) < 1e-9 && Math.abs(cross(a.d, sub(b.q, a.q))) <= tol;
  return 'pts' in b && a.pts.length === b.pts.length && a.pts.every((p, i) => dist(p, b.pts[i]!) <= tol);
}
/** Czy wszystkie płaszczyzny są równoległe, czyli linia składa się z odcinków i uskoków? */
function parallel(pts: readonly Vec[]): boolean {
  const [first, ...rest] = cuttingOf(pts.map(lift)).map((i) => norm(sub(pts[i + 1]!, pts[i]!)));
  return rest.every((d) => dot(d, first!) > 1 - 1e-6);
}

interface Station { readonly s: number; readonly t: number; readonly r: number; /** Numer odcinka, z którego pochodzi. */ readonly of: number }

/** Miejsce między lo i hi poza zajętymi odcinkami, jak najbliżej środka; gdy wszystko jest zajęte, sam środek. */
function clearOf(lo: number, hi: number, taken: readonly (readonly [number, number])[]): number {
  const mid = (lo + hi) / 2;
  if (!taken.some(([a, b]) => mid >= a && mid <= b)) return mid;
  const free: number[] = [];
  let from = lo;
  for (const [a, b] of [...taken, [hi, hi] as const].sort((x, y) => x[0] - y[0])) {
    if (a > from) free.push((from + Math.min(a, hi)) / 2);
    from = Math.max(from, b);
    if (from >= hi) break;
  }
  return free.length ? free.reduce((x, y) => (Math.abs(y - mid) < Math.abs(x - mid) ? y : x)) : mid;
}

/** Każdy otwór dostaje płaszczyznę na swoim poziomie, a sąsiednie poziomy łączy uskok, w miarę możności tam, gdzie był. */
function followSteps(line: CutLine, anchors: readonly Anchor[], tol: number, others: readonly Obstacle[]): CutLine | null {
  const u = 'q' in line ? line.d : norm(sub(line.pts[line.main + 1]!, line.pts[line.main]!));
  const w = perp(u);
  const own = (p: Vec) => v(dot(p, u), dot(p, w));
  const back = (s: number, t: number) => add(mul(u, s), mul(w, t));
  const cuts = 'q' in line ? [] : cuttingOf(line.pts.map(lift));
  const segs = 'q' in line ? [{ a: -Infinity, b: Infinity, t: own(line.q).y }] : cuts.map((i) => ({ a: own(line.pts[i]!).x, b: own(line.pts[i + 1]!).x, t: own(line.pts[i]!).y }));
  const of = (p: Vec) => ('q' in line ? 0 : cuts.indexOf(segmentAt(line.pts, p, tol)));
  const held = anchors.map((a): Station => { const q = own(a.now); return { s: q.x, t: q.y, r: a.reach, of: of(a.was) }; });
  // Odcinek, na którym nie ma otworu, nie ma za czym iść.
  const free = segs.flatMap((g, i): Station[] => ('q' in line || held.some((h) => h.of === i) ? [] : [{ s: (g.a + g.b) / 2, t: g.t, r: 0, of: i }]));
  const move = anchors[0] && sub(anchors[0].now, anchors[0].was);
  if (move && !free.length && anchors.every((a) => dist(sub(a.now, a.was), move) <= tol)) return shifted(line, move, tol);

  const groups: Station[][] = [];
  for (const h of [...held, ...free].sort((a, b) => a.s - b.s)) {
    const last = groups.at(-1);
    if (last && Math.abs(last[0]!.t - h.t) <= tol) last.push(h); else groups.push([h]);
  }
  const [first, last] = [groups[0]![0]!, groups.at(-1)!.at(-1)!];
  if (groups.length === 1) return { q: back(first.s, first.t), d: u };
  const gaps: number[] = [];
  for (let i = 1; i < groups.length; i++) {
    const [p, q] = [groups[i - 1]!.at(-1)!, groups[i]![0]!];
    if (q.s - p.s <= tol) return null;
    const [lo, hi] = [Math.max(...groups[i - 1]!.map((h) => h.s + h.r)), Math.min(...groups[i]!.map((h) => h.s - h.r))];
    const old = q.of === p.of + 1 ? segs[p.of]!.b : NaN;
    // Uskok nie powinien przecinać otworu, więc zostaje albo staje w połowie drogi między brzegami.
    const [low, high] = [Math.min(p.t, q.t), Math.max(p.t, q.t)];
    const taken = others.map((o) => ({ ...own(o.p), r: o.reach })).filter((o) => o.y + o.r > low && o.y - o.r < high).map((o) => [o.x - o.r, o.x + o.r] as const);
    gaps.push(old >= lo && old <= hi ? old : lo < hi ? clearOf(lo, hi, taken) : (p.s + q.s) / 2);
  }
  /** Koniec linii idzie za otworem, w którym stoi, i nigdy nie zostaje przed ostatnim otworem. */
  const end = (p: Vec | undefined) => { const a = p && anchors.find((x) => dist(x.was, p) <= tol); return a ? [own(a.now).x] : p ? [own(p).x] : []; };
  const pts = 'q' in line ? [] : line.pts;
  const ends = [Math.min(first.s, ...end(pts[0])), Math.max(last.s, ...end(pts.at(-1)))];
  const out = groups.flatMap((g, i) => [back(i ? gaps[i - 1]! : ends[0]!, g[0]!.t), back(i < gaps.length ? gaps[i]! : ends[1]!, g[0]!.t)]);
  const main = 'q' in line ? groups.findIndex((g) => Math.abs(g[0]!.t - segs[0]!.t) <= tol) : groups.findIndex((g) => g.some((h) => cuts[h.of] === line.main));
  return { pts: out, main: Math.max(main, 0) * 2 };
}

/** Linia pod kątem łączy kolejne miejsca, przez które przechodziła. Wolne końce trzymają kierunek swoich odcinków. */
function followBent(line: Extract<CutLine, { pts: readonly Vec[] }>, anchors: readonly Anchor[], find: (p: Vec) => Vec | null, tol: number): CutLine | null {
  const { pts, main } = line;
  const n = pts.length - 1;
  interface Knot { readonly was: Vec; now: Vec | null; readonly vertex: number }
  const knots: Knot[] = [];
  for (let i = 0; i <= n; i++) {
    const p = pts[i]!;
    const on = anchors.find((a) => dist(a.was, p) <= tol);
    const knot: Knot = { was: p, now: on?.now ?? find(p), vertex: i };
    if (i === n) { knots.push(knot); break; }
    const u = norm(sub(pts[i + 1]!, p));
    const inside = anchors.filter((a) => segmentAt(pts, a.was, tol) === i && pts.every((q) => dist(a.was, q) > tol)).sort((a, b) => dot(sub(a.now, b.now), u));
    const before = inside.filter((a) => dot(sub(a.was, p), u) < 0);
    knots.push(...before.map((a): Knot => ({ ...a, vertex: -1 })), knot, ...inside.filter((a) => !before.includes(a)).map((a): Knot => ({ ...a, vertex: -1 })));
  }
  // Otwór za końcem ostatniego odcinka stoi po jego wierzchołku.
  const beyond = knots.filter((k, i) => k.vertex < 0 && i > knots.findIndex((x) => x.vertex === n - 1) && dot(sub(k.was, pts[n]!), sub(pts[n]!, pts[n - 1]!)) > 0);
  const list = [...knots.filter((k) => !beyond.includes(k)), ...beyond].filter((k, i, l) => k.now || (k.vertex !== 0 && k.vertex !== n) || i === 0 || i === l.length - 1);
  list.forEach((k, i) => { if (!k.now && i && i < list.length - 1) k.now = k.was; });
  for (const [e, a, b] of [[list[0]!, list[1]!, list[2]], [list.at(-1)!, list.at(-2)!, list.at(-3)]] as const) {
    if (e.now) continue;
    const near = a.now ?? a.was;
    e.now = a.vertex < 0 && b ? add(near, mul(norm(sub(near, b.now ?? b.was)), dist(a.was, e.was))) : add(e.was, sub(near, a.was));
  }
  const now = list.map((k) => k.now!).filter((p, i, l) => !i || dist(p, l[i - 1]!) > tol);
  const way = now.slice(1).map((p, i) => norm(sub(p, now[i]!)));
  if (!way.length || way.some((d, i) => i > 0 && dot(d, way[i - 1]!) < -1 + 1e-6)) return null;
  const out = bentPath(now);
  const from = list.findIndex((k) => k.vertex === main);
  const mid = mul(add(list[Math.max(from, 0)]!.now!, list[Math.max(from, 0) + 1]!.now!), 0.5);
  if (out.length < 3) return { q: out[0]!, d: norm(sub(out[1]!, out[0]!)) };
  return { pts: out, main: Math.max(segmentAt(out, mid, tol), 0) };
}

// ── Przekrój ────────────────────────────────────────────────────────────────

/** Środek otworu na płaszczyźnie rzutu i połowa jego szerokości wzdłuż linii. Otwór widziany z boku leży wzdłuż niej całą długością. */
function placeOf(f: Feature, frame: Frame): { p: Vec; reach: number; /** Kierunek osi, gdy widać ją jako kreskę. */ way: Vec | null } | null {
  const slope = Math.abs(dot3(f.dir, frame.back));
  if (slope > 1 - 1e-6) return { p: project(frame, f.at), reach: Math.max(f.d, f.slot?.length ?? 0, f.head?.d ?? 0, f.thread?.d ?? 0) / 2, way: null };
  return slope < 1e-6 ? { p: project(frame, along(f, lengthOf(f) / 2)), reach: lengthOf(f) / 2, way: norm(project(frame, f.dir)) } : null;
}
/** Przesunięcie, o które różnią się oba rysunki, gdy cała bryła zmieniła miejsce; null, gdy zmieniło się coś więcej. */
function moved(old: Projection, now: Projection, tol: number): Vec | null {
  if (!old.visible.length || old.visible.length !== now.visible.length) return null;
  const [a, b] = [extentOf(old), extentOf(now)];
  const d = v(b.minX - a.minX, b.minY - a.minY);
  return Math.hypot(d.x, d.y) > tol && Math.abs(b.maxX - a.maxX - d.x) < tol && Math.abs(b.maxY - a.maxY - d.y) < tol ? d : null;
}

/**
 * Przekrój, którego rzut macierzysty wygląda inaczej niż przedtem. Linia dalej przechodzi przez te same otwory; bez zmiany zwraca
 * ten sam obiekt. note to wiadomość dla użytkownika, gdy linia zmieniła budowę albo nie dało się jej poprowadzić.
 */
export function followSection(doc: Drawing, e: ViewEnt, old: ViewState, now: ViewState): { view: ViewEnt; note?: string } {
  const s = e.section!;
  const f = frameOf(now.e);
  const toward = project(f, s.back);
  if (s.fixed || !old.from || !now.from || !sameFrame(frameOf(old.e), f) || Math.hypot(toward.x, toward.y) < 0.999) return { view: e };
  const box = extentOf(old.from);
  const tol = 1e-6 * (1 + Math.hypot(box.maxX - box.minX, box.maxY - box.minY));
  const n = norm(mul(toward, -1));
  const main = s.path ? mainIn(s) : 0;
  const line: CutLine = s.path ? { pts: s.path.map((p) => project(f, p)), main: Math.max(main, 0) } : { q: project(f, s.through), d: n.y > 1e-9 || (Math.abs(n.y) <= 1e-9 && n.x < 0) ? mul(perp(n), -1) : perp(n) };
  const whole = moved(old.from, now.from, tol);
  const pairs = heirsOf(old.from.holes, now.from.holes);
  /** Kierunek płaszczyzny w miejscu p; null, gdy linia tamtędy nie przechodzi. */
  const planeAt = (p: Vec): Vec | null => {
    if ('q' in line) return Math.abs(cross(line.d, sub(p, line.q))) <= tol ? line.d : null;
    const i = segmentAt(line.pts, p, tol);
    return i < 0 ? null : norm(sub(line.pts[i + 1]!, line.pts[i]!));
  };
  const centres: Vec[] = [];
  const anchors = pairs.flatMap((h): Anchor[] => {
    const a = placeOf(h.f, f);
    if (!a) return [];
    if (!a.way) centres.push(a.p);
    const d = planeAt(a.p);
    const b = h.now && placeOf(h.now, f);
    // Otwór w płaszczyźnie rzutu liczy się tylko wtedy, gdy linia biegnie wzdłuż jego osi.
    const fits = (way: Vec | null) => !way || Math.abs(cross(way, d!)) < 1e-6;
    return d && b && fits(a.way) && !a.way === !b.way && fits(b.way) ? [{ was: a.p, now: b.p, reach: b.reach }] : [];
  });
  const name = `${s.name}–${s.name}`;

  if (s.profile) {
    // Kład rowka stoi gdziekolwiek na jego długości, więc trzyma się też kieszeni i otworów, przez które przechodzi obok środka.
    const level = dot3(s.through, s.back);
    const inside = anchors.length ? [] : pairs.filter((h) => h.now && Math.abs(dot3(h.f.dir, s.back)) < 1e-6 && crosses(h.f, s.back, level));
    const steps = [...anchors.map((a) => dot(sub(a.now, a.was), n)), ...inside.map((h) => dot(sub(project(f, h.now!.at), project(f, h.f.at)), n))];
    const by = whole ?? (steps.length ? mul(n, steps[0]!) : null);
    if (!by || Math.hypot(by.x, by.y) <= tol) return { view: e };
    return whole || steps.every((x) => Math.abs(x - steps[0]!) <= tol) ? { view: carried(doc, e, by) } : { view: e, note: `Kład ${name} został na miejscu, bo otwory, przez które przechodzi, przesunęły się różnie` };
  }

  // Otwór wycięty zwykłym walcem nie ma numeru, więc jego środka szuka się tak jak punktu wymiaru.
  const lines = [[...old.from.visible, ...old.from.hidden], [...now.from.visible, ...now.from.hidden]] as const;
  let points: ReturnType<typeof pointsOf>[] | null = null;
  const find = (p: Vec) => { points ??= lines.map((l) => pointsOf(l)); return trace(points[0]!, points[1]!, p, null); };
  if (!whole) for (const c of lines[0]) {
    if (c.t !== 'arc' || !isFull(c) || centres.some((p) => dist(p, c.c) <= tol) || !planeAt(c.c)) continue;
    centres.push(c.c);
    const at = find(c.c);
    if (at) anchors.push({ was: c.c, now: at, reach: c.r });
  }
  // Okrąg, w którym leży otwór z linii, to obrys bryły albo otworu na nim, a nie przeszkoda.
  const others: Obstacle[] = [
    ...pairs.flatMap((h) => { const b = h.now?.slot && placeOf(h.now, f); return b && !b.way ? [b] : []; }),
    ...lines[1].flatMap((c) => (c.t === 'arc' && isFull(c) ? [{ p: c.c, reach: c.r }] : [])),
  ].filter((o) => anchors.every((a) => dist(a.now, o.p) >= o.reach));
  const next = followLine(line, anchors, find, whole, tol, others);
  if (next === line) return { view: e };
  const section = next && cutThrough(s, f, line, next);
  if (!section) return { view: e, note: `Linia przekroju ${name} została na miejscu, bo nie da się jej poprowadzić przez wszystkie otwory` };
  const [had, has] = [s.path?.length ?? 2, section.path?.length ?? 2];
  const bend = section.path && cuttingOf(section.path).length === has - 1;
  return { view: { ...e, section }, ...(has > had && { note: `Linia przekroju ${name} dostała ${bend ? 'załamanie' : 'uskok'}, bo jej otwory nie leżą już na jednej prostej` }) };
}

/** Ten sam przekrój z nową linią cięcia. Kierunek patrzenia obraca się razem z głównym odcinkiem. */
function cutThrough(s: Section, f: Frame, line: CutLine, next: CutLine): Section | null {
  const way = (l: CutLine) => ('q' in l ? l.d : norm(sub(l.pts[l.main + 1]!, l.pts[l.main]!)));
  const [d0, d1] = [way(line), way(next)];
  const n = mul(project(f, s.back), -1);
  const turned = Math.abs(cross(d0, d1)) > 1e-9 || dot(d0, d1) < 0;
  const frame = turned ? sectionFrame(f, norm(add(mul(d1, dot(n, d0)), mul(perp(d1), dot(n, perp(d0)))))) : { right: s.right, up: s.up, back: s.back };
  const { path: _, ...rest } = s;
  if ('q' in next) {
    // Zwykły przekrój może mieć punkt na innej głębokości rzutu i ma ją zachować.
    const from = 'q' in line ? line.q : project(f, s.through);
    const step = unproject(f, sub(next.q, from));
    return { ...rest, ...frame, through: { x: s.through.x + step.x, y: s.through.y + step.y, z: s.through.z + step.z } };
  }
  const path = spaced(f, next.pts);
  const made = { ...rest, ...frame, through: path[next.main]!, path };
  return stripsOf(made) ? made : null;
}
