import { boxOf } from '../geometry/bbox';
import { type Arc, type Curve, closestPoint, distanceTo, endOf, isFull, startOf } from '../geometry/curves';
import { IDENTITY, apply } from '../geometry/mat';
import { type Vec, add, angleOf, cross, dist, dot, mul, norm, perp, polar, sub, v } from '../geometry/vec';
import { dependsOn } from './blockEdit';
import type { Drawing, EntityChange, Transaction } from './document';
import { type Context, curvesOf } from './entity';
import { boxMap } from './hatch';
import { openKey } from './half';
import { type HoleMoves, holeMoves } from './holeMoves';
import { holesOf } from './holeNotes';
import { LOOKS, frameOf } from './looks';
import { type SnapHit, fixedPoints, pointsOf } from './points';
import { FLAT, type ViewMap, type ViewState } from './projection';
import { type BlockDef, type DimEnt, type DimLinks, type Entity, type EntityId, MODEL, type ViewEnt } from './types';

type Slot = keyof DimLinks;
type Points = Partial<Record<Slot, Vec>>;

/** Zgodność punktów: zapas na zaokrąglenia, ale o wiele mniej, niż da się narysować. */
export const near = (p: Vec): number => Math.max(1e-6, (Math.abs(p.x) + Math.abs(p.y)) * 1e-9);
const isRound = (d: Pick<DimEnt, 'kind'>): boolean => d.kind === 'radius' || d.kind === 'diameter';
const slotsOf = (d: Pick<DimEnt, 'kind' | 'c'>): Slot[] => (isRound(d) ? ['a'] : d.kind === 'angular' ? ['a', 'b', 'c'] : ['a', 'b']);

/** Przecięcie prostych; null dla równoległych. */
function crossing(a: Vec, b: Vec, c: Vec, d: Vec): Vec | null {
  const [u, w] = [sub(b, a), sub(d, c)];
  const k = cross(u, w);
  return Math.abs(k) < 1e-12 * Math.max(1, dot(u, u), dot(w, w)) ? null : add(a, mul(u, cross(sub(c, a), w) / k));
}

// ── Dokąd przeniósł się punkt ───────────────────────────────────────────────

/** Punkty jednego obiektu ułożone tak, żeby szybko sprawdzić, czy któryś leży w danym miejscu. */
class Points2 {
  private readonly cells = new Map<string, SnapHit[]>();
  constructor(readonly hits: readonly SnapHit[], private readonly tol: number) {
    for (const h of hits) { const k = this.key(h.p, 0, 0); const l = this.cells.get(k); if (l) l.push(h); else this.cells.set(k, [h]); }
  }
  private key(p: Vec, i: number, j: number): string { return `${Math.floor(p.x / (this.tol * 4)) + i}/${Math.floor(p.y / (this.tol * 4)) + j}`; }
  at(p: Vec, kinds?: ReadonlySet<string>): SnapHit | null {
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const h of this.cells.get(this.key(p, i, j)) ?? []) if (dist(h.p, p) <= this.tol && (!kinds || kinds.has(h.kind))) return h;
    return null;
  }
}

/**
 * Odnajduje punkt p starej geometrii w nowej, której budowa mogła się zmienić (rzut, bryła, przycięty obrys).
 * Najpierw miejsca wynikające z przekształcenia całości, a potem najbliższy punkt, którego wcześniej nie było.
 * dir to kierunek pomiaru: ważniejsze, żeby zgadzało się położenie wzdłuż niego.
 */
export function trace(before: readonly SnapHit[], after: readonly SnapHit[], p: Vec, dir: Vec | null): Vec | null {
  if (!before.length || !after.length) return null;
  const [was, now] = [boxOf(before.map((h) => h.p)), boxOf(after.map((h) => h.p))];
  const size = Math.max(now.maxX - now.minX, now.maxY - now.minY, was.maxX - was.minX, was.maxY - was.minY, 1e-9);
  const tol = Math.max(size * 1e-6, near(p));
  const kinds = new Set<string>(before.filter((h) => dist(h.p, p) <= tol).map((h) => h.kind));
  if (!kinds.size) return null;
  const target = new Points2(after, tol);
  const sample = before.length > 600 ? before.filter((_, i) => i % Math.ceil(before.length / 600) === 0) : before;
  const maps = [IDENTITY, boxMap(was, now)]
    .map((m, i) => ({ m, i, score: sample.reduce((n, h) => n + (target.at(apply(m, h.p), new Set([h.kind])) ? 1 : 0), 0) }))
    .sort((a, b) => b.score - a.score || a.i - b.i);
  for (const { m } of maps) { const h = target.at(apply(m, p), kinds); if (h) return h.p; }

  const { m } = maps[0]!;
  const old = new Points2(before.map((h) => ({ ...h, p: apply(m, h.p) })), tol);
  const q = apply(m, p);
  let best: Vec | null = null;
  let cost = Infinity;
  for (const h of after) {
    if (!kinds.has(h.kind) || old.at(h.p, new Set([h.kind]))) continue;
    const d = sub(h.p, q);
    const c = dir ? Math.abs(dot(d, dir)) * 10 + Math.abs(dot(d, perp(dir))) : Math.hypot(d.x, d.y);
    if (c < cost && Math.hypot(d.x, d.y) < size) { cost = c; best = h.p; }
  }
  return best;
}

const ring = ({ c, r }: { c: Vec; r: number }): Arc => ({ t: 'arc', c, r, a0: 0, sweep: 2 * Math.PI });
const arcsOf = (list: readonly Curve[]): Arc[] => list.filter((c): c is Arc => c.t === 'arc');

/** Okrąg, do którego należał wymiar promienia: ten sam z kolei przy swoim środku albo o najbliższym promieniu. */
export function traceArc(before: readonly Curve[], after: readonly Curve[], points: [readonly SnapHit[], readonly SnapHit[]], c: Vec, r: number): Arc | null {
  const center = trace(points[0], points[1], c, null);
  if (!center) return null;
  const about = (list: readonly Curve[], o: Vec) => arcsOf(list).filter((a) => dist(a.c, o) <= Math.max(near(o), a.r * 1e-6)).sort((a, b) => a.r - b.r);
  const [old, now] = [about(before, c), about(after, center)];
  const i = old.findIndex((a) => Math.abs(a.r - r) <= Math.max(near(c), r * 1e-6));
  if (i < 0 || !now.length) return null;
  return old.length === now.length ? now[i]! : now.reduce((a, b) => (Math.abs(Math.log(b.r / r)) < Math.abs(Math.log(a.r / r)) ? b : a));
}

// ── Przestawienie wymiaru ───────────────────────────────────────────────────

/** Koniec wymiaru połówkowego: rzut krawędzi na oś półprzekroju, a bez niej to samo miejsce bryły co przedtem. */
function axisEnd(d: DimEnt, a: Vec, old: ViewState, now: ViewState): Vec {
  const line = now.e.half && now.from?.half;
  return now.map.toPaper(line ? { ...now.map.toPlane(a), [line.axis]: line.at } : old.map.toPlane(d.b));
}

/** Schowana długość między punktami wymiaru na widoku przerwanym. Bez niej wymiar pokazywałby odległość na papierze. */
export function skipOf(a: Vec, b: Vec, { torn }: Pick<ViewMap, 'torn'>): Vec | null {
  if (!torn) return null;
  const real = sub(torn.mend(b), torn.mend(a));
  const d = sub(real, sub(b, a));
  return Math.hypot(d.x, d.y) > 1e-9 ? d : null;
}
export function withSkip(d: DimEnt, map: Pick<ViewMap, 'torn'>): DimEnt {
  const skip = d.kind === 'linear' || d.kind === 'aligned' ? skipOf(d.a, d.b, map) : null;
  if (!skip && !d.skip) return d;
  if (skip && d.skip && dist(skip, d.skip) < 1e-9) return d;
  const { skip: _, ...rest } = d;
  return skip ? { ...rest, skip } : rest;
}

/**
 * Kąt, którego ramiona się przesunęły. Na widoku przerwanym części zsuwają się o różne odległości, więc ramię skośne przez przerwę
 * zmieniłoby kierunek, a wierzchołek spoza bryły jest w innym miejscu. Kierunek ramion zostaje prawdziwy.
 * edges to krawędzie po zmianie bryły; ramię bierze kierunek tej, na której teraz stoi.
 */
function meeting(d: DimEnt, to: Points, torn: ViewMap['torn'], edges: readonly Curve[] = []): Points {
  if (d.kind !== 'angular' || !d.c || !to.a || !to.b) return to;
  if (to.c) {
    if (!torn) return to;
    const [c, flat] = [to.c, torn.mend(to.c)];
    // Ramię kończy się tam, gdzie jego krawędź znika w przerwaniu.
    const straight = (p: Vec): Vec => {
      const w = sub(torn.mend(p), flat);
      const [len, u] = [Math.hypot(w.x, w.y), norm(w)];
      if (len < 1e-9 || Math.abs(cross(sub(p, c), u)) < 1e-9 * Math.max(1, len)) return p;
      let [t0, t1] = [0, len];
      for (let i = 0; i < 48; i++) { const t = (t0 + t1) / 2; if (dist(torn.mend(add(c, mul(u, t))), add(flat, mul(u, t))) < 1e-7) t0 = t; else t1 = t; }
      return add(c, mul(u, Math.max(t0, 1e-3)));
    };
    return { a: straight(to.a), b: straight(to.b), c };
  }
  const leg = (p: Vec, was: Vec): Vec => {
    const near = edges.filter((c) => c.t === 'seg' && distanceTo(c, p) < 1e-4).map((c) => norm(sub(endOf(c), startOf(c))));
    const best = near.reduce<Vec | null>((m, u) => (m && Math.abs(dot(m, norm(was))) >= Math.abs(dot(u, norm(was))) ? m : u), null);
    return best ? mul(best, Math.sign(dot(best, was)) || 1) : was;
  };
  const [a, b] = [leg(to.a, sub(d.a, d.c)), leg(to.b, sub(d.b, d.c))];
  const c = crossing(to.a, add(to.a, a), to.b, add(to.b, b));
  return c ? { ...to, c } : to;
}
/** Kąt bez powiązań na rzucie, którego punkty przenosi to. */
export const carryAngle = (d: DimEnt, to: (p: Vec) => Vec, torn: ViewMap['torn']): DimEnt => placed(d, meeting(d, { a: to(d.a), b: to(d.b) }, torn));

/** Punkt na krawędzi, która po zmianie bryły ma inne końce: zostaje w tej samej części jej długości. */
function alongEdge(c0: readonly Curve[], h0: readonly SnapHit[], h1: readonly SnapHit[], p: Vec, u: Vec): Vec | null {
  for (const e of c0) {
    if (e.t !== 'seg' || distanceTo(e, p) > near(p) * 10 || Math.abs(cross(norm(sub(e.b, e.a)), norm(u))) > 1e-6) continue;
    const [a, b] = [trace(h0, h1, e.a, null), trace(h0, h1, e.b, null)];
    if (a && b) return add(a, mul(sub(b, a), dist(e.a, p) / dist(e.a, e.b)));
  }
  return null;
}

/** Koniec strzałki wymiaru promienia: na istniejącym fragmencie okręgu, jak najbliżej tekstu. */
export function roundTip(c: Vec, r: number, curve: Arc | null, at: Vec): Vec {
  const u = norm(sub(at, c));
  const direct = add(c, mul(u, r));
  if (!curve || isFull(curve) || distanceTo(curve, direct) < r * 1e-6) return direct;
  const across = add(c, mul(u, -r));
  return distanceTo(curve, across) < r * 1e-6 ? across : closestPoint(curve, at);
}

/** Wymiar z nowymi punktami. Linia wymiarowa trzyma ten sam odstęp od obiektu. */
function placed(d: DimEnt, to: Points): DimEnt {
  const [a, b] = [to.a ?? d.a, to.b ?? d.b];
  if (d.kind === 'angular') {
    const c = to.c ?? d.c ?? a;
    const old = d.c ?? d.a;
    const half = (p: Vec, q: Vec, o: Vec) => add(norm(sub(p, o)), norm(sub(q, o)));
    const [m0, m1] = [half(d.a, d.b, old), half(a, b, c)];
    const w = sub(d.at, old);
    const turn = Math.hypot(m0.x, m0.y) > 1e-6 && Math.hypot(m1.x, m1.y) > 1e-6 ? angleOf(m1) - angleOf(m0) : 0;
    return { ...d, a, b, ...(d.c && { c }), at: add(c, polar(v(0, 0), angleOf(w) + turn, Math.hypot(w.x, w.y))) };
  }
  const fixed = d.kind === 'linear' ? polar(v(0, 0), d.angle ?? 0, 1) : null;
  const [u0, u1] = [fixed ?? norm(sub(d.b, d.a)), fixed ?? norm(sub(b, a))];
  const [n0, n1] = [perp(u0), perp(u1)];
  const [la, lb] = [dot(sub(d.at, d.a), n0), dot(sub(d.at, d.b), n0)];
  const [from, level] = Math.abs(la) <= Math.abs(lb) ? [a, la] : [b, lb];
  const span = dot(sub(d.b, d.a), u0);
  const along = Math.abs(span) > 1e-12 ? (dot(sub(d.at, d.a), u0) / span) * dot(sub(b, a), u1) : dot(sub(d.at, d.a), u0);
  const at = add(a, mul(u1, along));
  return { ...d, a, b, at: add(at, mul(n1, dot(sub(from, at), n1) + level)) };
}

function placedRound(d: DimEnt, arc: Arc): DimEnt {
  const r = dist(d.a, d.b);
  const w = sub(d.at, d.a);
  const far = Math.hypot(w.x, w.y);
  const u = far > 1e-12 ? mul(w, 1 / far) : norm(sub(d.b, d.a));
  const at = add(arc.c, mul(u, far > r ? arc.r + far - r : (far * arc.r) / (r || 1)));
  return { ...d, a: arc.c, b: roundTip(arc.c, arc.r, arc, at), at };
}

const direction = (d: DimEnt): Vec | null => (d.kind === 'linear' ? polar(v(0, 0), d.angle ?? 0, 1) : null);
const unlinked = (d: DimEnt): DimEnt => { const { links: _, ...rest } = d; return rest; };
const withLinks = (d: DimEnt, links: DimLinks): DimEnt => (Object.keys(links).length ? { ...d, links } : unlinked(d));

// ── Wiązanie ────────────────────────────────────────────────────────────────

export const RANK: Partial<Record<Entity['type'], number>> = { line: 0, polyline: 0, circle: 0, arc: 0, view: 0, ellipse: 1, point: 1, solid: 2, insert: 3 };

/** Obiekty, które mają w punkcie p swój punkt charakterystyczny. */
function holders(doc: Drawing, space: number, p: Vec, reach: number): Entity[] {
  const ctx = doc.contextOf(space);
  const tol = near(p);
  const paper = space !== MODEL;
  return doc.search({ minX: p.x - reach, minY: p.y - reach, maxX: p.x + reach, maxY: p.y + reach }, space).slice(0, 2000)
    .filter((e) => RANK[e.type] !== undefined && (e.type === 'view') === paper && doc.isVisible(e) && fixedPoints(e, ctx).some((h) => dist(h.p, p) <= tol));
}

export const pickBest = (list: readonly Entity[]): Entity | undefined => list.reduce<Entity | undefined>((a, e) => (a && (RANK[a.type]! < RANK[e.type]! || (RANK[a.type] === RANK[e.type] && a.id > e.id)) ? a : e), undefined);

/** Szuka obiektów, na których stoją punkty wymiaru. Pusty wynik = wymiar zostaje sam. */
export function linksFor(doc: Drawing, d: Pick<DimEnt, 'kind' | 'a' | 'b' | 'c' | 'half'>, space = doc.active): DimLinks {
  if (isRound(d)) {
    const r = dist(d.a, d.b);
    const ctx = doc.contextOf(space);
    const paper = space !== MODEL;
    const fits = doc.search({ minX: d.a.x - r, minY: d.a.y - r, maxX: d.a.x + r, maxY: d.a.y + r }, space).slice(0, 2000)
      .filter((e) => RANK[e.type] !== undefined && (e.type === 'view') === paper && doc.isVisible(e) && arcsOf(curvesOf(e, ctx)).some((c) => dist(c.c, d.a) <= near(d.a) && Math.abs(c.r - r) <= Math.max(near(d.a), r * 1e-6)));
    const e = pickBest(fits);
    return e ? { a: e.id } : {};
  }
  const reach = (p: Vec) => { const l = holders(doc, space, p, near(p)); return l.length ? l : holders(doc, space, p, dist(d.a, d.b)); };
  const found = slotsOf(d).flatMap((k) => { const p = d[k]; return p ? [{ k, list: reach(p) }] : []; });
  // Obiekt wspólny dla kilku punktów jest lepszy niż dwa różne: wymiar boku trzyma się wtedy tego boku.
  const shared = pickBest(found[0]!.list.filter((e) => found.every((f) => f.list.some((o) => o.id === e.id))));
  const links = Object.fromEntries(found.flatMap(({ k, list }) => { const e = shared ?? pickBest(list); return e ? [[k, e.id]] : []; })) as DimLinks;
  // Drugi koniec wymiaru połówkowego leży na osi półprzekroju i liczy się z niej.
  if (d.half && links.a !== undefined && space !== MODEL) return { a: links.a };
  if (d.kind !== 'angular') return links;
  if (space !== MODEL) {
    // Ramię kąta na rzucie może się kończyć w środku krawędzi, na przykład tam, gdzie ucina ją przerwanie.
    const on = (p: Vec) => doc.search({ minX: p.x - near(p), minY: p.y - near(p), maxX: p.x + near(p), maxY: p.y + near(p) }, space)
      .filter((e): e is ViewEnt => e.type === 'view' && doc.isVisible(e) && [...doc.views.lines(e).visible, ...doc.views.lines(e).hidden].some((c) => c.t === 'seg' && distanceTo(c, p) <= near(p) * 10));
    const second = new Set(on(d.b).map((e) => e.id));
    const view = pickBest(on(d.a).filter((e) => second.has(e.id)));
    if (view) return { a: view.id, b: view.id, ...(links.c === view.id && { c: view.id }) };
  }
  // Kąt między dwiema liniami nie potrzebuje wierzchołka, bo wynika z ich przecięcia.
  const lines = [links.a, links.b].every((id) => id !== undefined && doc.entitiesOf(space).get(id)?.type === 'line') && links.a !== links.b;
  return lines ? { a: links.a!, b: links.b! } : links.a !== undefined && links.b !== undefined && links.c !== undefined ? links : {};
}

export const linked = <T extends Pick<DimEnt, 'kind' | 'a' | 'b' | 'c' | 'half'>>(doc: Drawing, d: T, space = doc.active): T => {
  const links = linksFor(doc, d, space);
  return Object.keys(links).length ? { ...d, links } : d;
};

// ── Zmiany w transakcji ─────────────────────────────────────────────────────

/** Rzut przesunięty lub przeskalowany bez zmiany tego, co pokazuje, przenosi punkty dokładnie. */
export function viewShift(old: ViewState, now: ViewState): { to: (p: Vec) => Vec; k: number } | null {
  // Półprzekrój albo wyrwanie odsłania wnętrze, ale bryła jest ta sama, więc punkty stoją tam, gdzie stały.
  const opened = !!old.from && !!now.from && openKey(old.from) !== openKey(now.from) && JSON.stringify(old.e.sources) === JSON.stringify(now.e.sources);
  const same = (old.from === now.from || opened) && JSON.stringify(frameOf(old.e)) === JSON.stringify(frameOf(now.e));
  return same ? { to: (p) => now.map.toPaper(old.map.toPlane(p)), k: now.map.k / old.map.k } : null;
}

/**
 * Wołane przed zatwierdzeniem transakcji, tak jak kreskowania: wymiary idą za zmienionymi obiektami w tym samym kroku cofania.
 * Zwraca liczbę wymiarów, które straciły powiązanie.
 */
export function refreshDims(doc: Drawing, tx: Transaction, changes: readonly EntityChange[], blocks: readonly { name: string; before: BlockDef }[]): number {
  let lost = 0;
  const oldBlocks = blocks.length ? new Map([...doc.blocks, ...blocks.map((b) => [b.name, b.before] as const)]) : doc.blocks;
  for (const space of new Set([...changes.map((c) => c.space), ...(blocks.length ? doc.spaces : [])])) {
    const mine = new Map(changes.filter((c) => c.space === space).map((c) => [c.key, c]));
    const entities = doc.entitiesOf(space);
    const ctx = doc.contextOf(space);
    const before: Context = { ...ctx, blocks: oldBlocks };
    const redefined = new Set<EntityId>();
    if (blocks.length) for (const id of doc.boundaries(space)) { const e = entities.get(id); if (e?.type === 'insert' && blocks.some((b) => dependsOn(doc.blocks, e.block, b.name))) redefined.add(id); }
    const affected = new Set<EntityId>();
    for (const id of [...mine.keys(), ...redefined]) for (const d of doc.dependantsOf(space, id)) affected.add(d);
    for (const c of mine.values()) if (c.before && c.after?.type === 'dim' && c.after.links) affected.add(c.key);
    const added = [...mine.values()].filter((c) => !c.before && c.after && RANK[c.after.type] !== undefined).map((c) => c.after!);
    const cache = new Map<string, SnapHit[]>();
    const hits = (e: Entity, old: boolean): SnapHit[] => {
      const key = `${e.id}/${old}`;
      let l = cache.get(key);
      if (!l) cache.set(key, l = fixedPoints(e, old ? before : ctx));
      return l;
    };
    const holds = (e: Entity | undefined, p: Vec) => !!e && hits(e, false).some((h) => dist(h.p, p) <= near(p));

    for (const id of affected) {
      const d = entities.get(id);
      if (d?.type !== 'dim' || !d.links) continue;
      const own = mine.get(id);
      if (own && !own.before) {
        const kept = Object.fromEntries(Object.entries(d.links).filter(([, k]) => entities.has(k)));
        if (Object.keys(kept).length < Object.keys(d.links).length) tx.replace(withLinks(d, kept));
        continue;
      }
      const links: Partial<Record<Slot, EntityId>> = { ...d.links };
      const to: Points = {};
      let next = d;
      let gone = false;
      for (const k of Object.keys(d.links) as Slot[]) {
        const p = d[k]!;
        const host = d.links[k]!;
        const now = entities.get(host);
        const was = own?.before?.type === 'dim' ? own.before[k] : undefined;
        if (was && dist(was, p) > 0) {
          // Punkt ruszył użytkownik: zostaje przy swoim obiekcie, jeśli nadal na nim stoi, albo szuka nowego.
          if (holds(now, p)) continue;
          const other = pickBest(holders(doc, space, p, near(p)));
          if (other) links[k] = other.id; else delete links[k];
          continue;
        }
        const change = mine.get(host);
        if (!change && !redefined.has(host)) continue;
        const old = change?.before ?? now;
        if (!old) continue;
        if (!now) {
          // Rozbij, utnij i połącz zostawiają w tym samym miejscu nowy obiekt.
          const heir = added.find((e) => entities.has(e.id) && holds(e, p));
          if (heir) links[k] = heir.id; else { delete links[k]; gone = true; }
          continue;
        }
        const shift = old.type === 'view' && now.type === 'view' ? viewShift(doc.views.state(old), doc.views.state(now)) : null;
        if (shift) {
          const q = shift.to(p);
          if (isRound(d)) next = placedRound(d, { t: 'arc', c: q, r: dist(d.a, d.b) * shift.k, a0: 0, sweep: 2 * Math.PI });
          else to[k] = q;
          next = { ...next, factor: (now as ViewEnt).scale / doc.views.state(now as ViewEnt).mm };
          continue;
        }
        const [b0, b1] = [hits(old, true), hits(now, false)];
        // Otwory mają numery, więc nie trzeba szukać ich po położeniu.
        const moves = old.type === 'solid' && now.type === 'solid' && old.shape !== now.shape ? holeMoves(holesOf(old), holesOf(now), LOOKS.top, FLAT, FLAT) : null;
        if (isRound(d)) {
          const [c0, c1] = [curvesOf(old, before), curvesOf(now, ctx)];
          const [a0, a1] = [arcsOf(c0), arcsOf(c1)];
          const r = dist(d.a, d.b);
          // Ta sama liczba łuków w tym samym rodzaju obiektu: łuk ma ten sam numer.
          const i = old.type === now.type && a0.length === a1.length && (old.type !== 'solid' || now.type !== 'solid' || old.shape === now.shape) ? a0.findIndex((a) => dist(a.c, p) <= near(p) && Math.abs(a.r - r) <= Math.max(near(p), r * 1e-6)) : -1;
          const hole = moves?.circle(p, r);
          const arc = hole !== undefined ? hole && ring(hole) : i >= 0 ? a1[i]! : traceArc(c0, c1, [pointsOf(c0), pointsOf(c1)], p, r);
          if (arc) next = placedRound(d, arc); else { delete links[k]; gone = true; }
          continue;
        }
        // Ten sam rodzaj obiektu o tej samej budowie: punkt ma ten sam numer.
        const same = old.type === now.type && b0.length === b1.length && b0.every((h, i) => h.kind === b1[i]!.kind) && (old.type !== 'solid' || now.type !== 'solid' || old.shape === now.shape);
        const i = same ? b0.findIndex((h) => dist(h.p, p) <= near(p)) : -1;
        const hole = moves?.point(p);
        const q = hole !== undefined ? hole : i >= 0 ? b1[i]!.p : trace(b0, b1, p, direction(d));
        if (q) to[k] = q; else { delete links[k]; gone = true; }
      }
      // Kąt na rzucie: ramiona leżą na jego krawędziach, a zmianę bryły obsługuje followView.
      const onView = links.a !== undefined && links.a === links.b && entities.get(links.a)?.type === 'view';
      if (d.kind === 'angular' && !gone && links.c === undefined && !onView) {
        const [p, q] = [entities.get(links.a ?? -1), entities.get(links.b ?? -1)];
        const c = p?.type === 'line' && q?.type === 'line' ? crossing(p.a, p.b, q.a, q.b) : null;
        if (c) to.c = c; else { delete links.a; delete links.b; gone = true; }
      }
      if (gone) lost++;
      const under = [links.a, links.b].map((id) => (id === undefined ? undefined : entities.get(id))).find((e): e is ViewEnt => e?.type === 'view');
      if (d.half && under && to.a && !to.b) { const past = mine.get(under.id)?.before; to.b = axisEnd(d, to.a, doc.views.state(past?.type === 'view' ? past : under), doc.views.state(under)); }
      if (Object.keys(to).length) next = placed(next, meeting(d, to, under ? doc.views.map(under).torn : null));
      if (under) next = withSkip(next, doc.views.map(under));
      const sameLinks = JSON.stringify(links) === JSON.stringify(d.links);
      if (next !== d || !sameLinks) tx.replace(sameLinks ? next : withLinks(next, links));
    }
  }
  return lost;
}

// ── Zmiany rzutu ────────────────────────────────────────────────────────────

/** Wymiar po przeliczeniu rzutu. Gdy punktu już nie ma, wymiar stoi w miejscu i zachowuje powiązanie na wypadek jego powrotu. */
export function followView(d: DimEnt, view: EntityId, old: ViewState, now: ViewState, holes: HoleMoves | null = null): { dim: DimEnt; lost: boolean } {
  const factor = now.e.scale / now.mm;
  const shift = viewShift(old, now);
  // Szukanie po położeniu działa na rzucie bez przerwań, bo ich brzegi nie są krawędziami bryły.
  const flat = (s: ViewState) => s.lines.whole ?? [...s.lines.visible, ...s.lines.hidden];
  const [mend, tear] = [(p: Vec) => old.map.torn?.mend(p) ?? p, (p: Vec) => now.map.torn?.tear(p) ?? p];
  const [c0, c1] = [flat(old), flat(now)];
  const [h0, h1] = [pointsOf(c0), pointsOf(c1)];
  if (isRound(d)) {
    const hole = shift ? undefined : holes?.circle(d.a, dist(d.a, d.b));
    const found = hole !== undefined || shift ? null : traceArc(c0, c1, [h0, h1], mend(d.a), dist(d.a, d.b));
    const arc: Arc | null = hole !== undefined ? hole && ring(hole) : shift ? ring({ c: shift.to(d.a), r: dist(d.a, d.b) * shift.k }) : found && { ...found, c: tear(found.c) };
    return arc ? { dim: tidyDim(d, { ...placedRound(d, arc), factor }), lost: false } : { dim: d, lost: true };
  }
  const to: Points = {};
  let lost = false;
  for (const k of Object.keys(d.links!) as Slot[]) {
    if (d.links![k] !== view) continue;
    const hole = shift ? undefined : holes?.point(d[k]!);
    const found = hole !== undefined || shift ? null : trace(h0, h1, mend(d[k]!), direction(d));
    const slid = found || shift || hole !== undefined || d.kind !== 'angular' || k === 'c' || !d.c ? null : alongEdge(c0, h0, h1, mend(d[k]!), sub(d[k]!, d.c));
    const q = shift ? shift.to(d[k]!) : hole !== undefined ? hole : found ? tear(found) : slid && tear(slid);
    if (q) to[k] = q; else lost = true;
  }
  if (d.half && to.a && !to.b) to.b = axisEnd(d, to.a, old, now);
  return lost || !Object.keys(to).length ? { dim: d, lost } : { dim: tidyDim(d, withSkip({ ...placed(d, meeting(d, to, now.map.torn, shift ? [] : [...now.lines.visible, ...now.lines.hidden])), factor }, now.map)), lost: false };
}

/** Bez zmiany położenia zostaje ten sam obiekt, żeby nic nie odświeżało się na próżno. */
function tidyDim(d: DimEnt, next: DimEnt): DimEnt {
  const still = (['a', 'b', 'c', 'at'] as const).every((k) => { const [p, q] = [d[k], next[k]]; return !p || !q || dist(p, q) < 1e-9; });
  return still && d.factor === next.factor && dist(d.skip ?? v(0, 0), next.skip ?? v(0, 0)) < 1e-9 ? d : next;
}
