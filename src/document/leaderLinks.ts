import { type BBox, boxOf, emptyBox, union } from '../geometry/bbox';
import { insideLoops } from '../geometry/clip';
import { type Curve, closestPoint, curveBox, distanceTo, endOf, flattenPath, isFull, paramOf, pointAt, startOf, tangentAt } from '../geometry/curves';
import { type Mat, apply, applyDir, compose, inverse } from '../geometry/mat';
import { type Vec, add, angleOf, cross, dist, dot, lerp, normAngle, polar, sub } from '../geometry/vec';
import { dependsOn } from './blockEdit';
import { partsNear } from './blockIndex';
import { RANK, near, pickBest, trace, traceArc, viewShift } from './dimLinks';
import type { Drawing, EntityChange, Transaction } from './document';
import { type Context, boundsOf, curvesOf, ellipsePoints, insertMatrix } from './entity';
import { isMark, normalAt } from './finish';
import { isDatum, isFrame, normalOf, withNormal } from './gtol';
import { boxMap } from './hatch';
import { type HoleMoves, holeMoves } from './holeMoves';
import { holeUnder, holesOf, nextHole } from './holeNotes';
import { LOOKS } from './looks';
import { type SnapHit, fixedPoints, pointsOf } from './points';
import { FLAT, type ViewState } from './projection';
import { type BlockDef, type Entity, type EntityId, type LeaderEnt, MODEL } from './types';

// ── Wiązanie ────────────────────────────────────────────────────────────────

const around = (p: Vec, r: number): BBox => ({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r });

/** Czy punkt leży na kresce obiektu? */
function touches(e: Entity, p: Vec, ctx: Context): boolean {
  const tol = near(p);
  const parts = e.type === 'insert' ? partsNear(e, around(p, tol), ctx) : null;
  return (parts ?? [e]).some((x) => fixedPoints(x, ctx).some((h) => dist(h.p, p) <= tol) || curvesOf(x, ctx, tol).some((c) => distanceTo(c, p) <= tol));
}

/** Czy punkt leży wewnątrz zamkniętego obiektu? */
function contains(e: Entity, p: Vec, ctx: Context): boolean {
  if (e.type === 'circle') return dist(e.c, p) < e.r;
  if (e.type === 'polyline') return e.closed && insideLoops(p, [flattenPath(e, near(p) * 100)]);
  if (e.type === 'hatch') return insideLoops(p, e.loops.map((l) => flattenPath({ ...l, closed: true }, near(p) * 100)));
  if (e.type === 'ellipse') return normAngle(e.t1 - e.t0) < 1e-12 && insideLoops(p, [ellipsePoints(e, near(p) * 100)]);
  if (e.type === 'view') { const b = ctx.views?.lines(e).body; return !!b && p.x > b.minX && p.x < b.maxX && p.y > b.minY && p.y < b.maxY; }
  return e.type === 'solid' || e.type === 'image';
}

const areaOf = (b: BBox): number => (b.maxX - b.minX) * (b.maxY - b.minY);

/** Obiekt wskazany strzałką: ten, na którego kresce stoi punkt, a gdy takiego nie ma, najmniejszy, który go otacza. */
export function anchorAt(doc: Drawing, p: Vec, space = doc.active, keep?: EntityId): { id: EntityId; inside: boolean } | null {
  const ctx = doc.contextOf(space);
  const list = doc.search(around(p, near(p)), space).slice(0, 2000).filter((e) => (RANK[e.type] !== undefined || e.type === 'hatch' || e.type === 'image') && doc.isVisible(e));
  const on = list.filter((e) => RANK[e.type] !== undefined && touches(e, p, ctx));
  if (on.length) return { id: (on.find((e) => e.id === keep) ?? pickBest(on))!.id, inside: false };
  // Kreskowanie i jego obrys zajmują to samo miejsce; wygrywa obrys, bo to on się zmienia.
  const order = (e: Entity) => (e.type === 'hatch' ? 1 : e.type === 'image' ? 2 : 0);
  const around2 = list.filter((e) => contains(e, p, ctx)).map((e) => ({ e, a: areaOf(boundsOf(e, ctx)) })).sort((x, y) => (Math.abs(x.a - y.a) > 1e-6 * x.a ? x.a - y.a : order(x.e) - order(y.e)));
  const best = around2.find(({ e }) => e.id === keep) ?? around2[0];
  return best ? { id: best.e.id, inside: true } : null;
}

const withLinks = (e: LeaderEnt, links: Record<number, EntityId>): LeaderEnt => { const { links: _, ...rest } = e; return Object.keys(links).length ? { ...rest, links } : rest; };

/** Odnośnik z powiązaniami; ten sam obiekt, gdy strzałki nie stoją na niczym. */
export function linkedLeader(doc: Drawing, e: LeaderEnt, space = doc.active): LeaderEnt {
  // Znak zbiorczy niczego nie wskazuje, a zwykły dotyczy krawędzi, nie wnętrza.
  if (isMark(e) || isDatum(e)) { const a = isMark(e) && e.finish.all ? null : anchorAt(doc, e.tips[0]!, space, e.links?.[0]); return a && !a.inside ? withLinks(e, { 0: a.id }) : e; }
  const links = Object.fromEntries(e.tips.flatMap((p, k) => { const a = anchorAt(doc, p, space, e.links?.[k]); return a ? [[k, a.id]] : []; }));
  return Object.keys(links).length ? withLinks(e, links) : e;
}

// ── Dokąd przeniósł się punkt ───────────────────────────────────────────────

/** Przekształcenie, które przeprowadza stare punkty w nowe; null, gdy obiekt zmienił kształt. */
function mapOf(h0: readonly SnapHit[], h1: readonly SnapHit[]): Mat | null {
  if (h0.length < 2 || h0.length !== h1.length || h0.some((h, i) => h.kind !== h1[i]!.kind)) return null;
  const far = (o: Vec, f: (p: Vec) => number) => h0.reduce((n, h, i) => (f(sub(h.p, o)) > f(sub(h0[n]!.p, o)) ? i : n), 0);
  const a = h0[0]!.p;
  const j = far(a, (d) => Math.hypot(d.x, d.y));
  const u = sub(h0[j]!.p, a);
  const size = Math.hypot(u.x, u.y);
  if (!size) return null;
  const k = far(a, (d) => Math.abs(cross(u, d)));
  const w = sub(h0[k]!.p, a);
  const [a1, u1, w1] = [h1[0]!.p, sub(h1[j]!.p, h1[0]!.p), sub(h1[k]!.p, h1[0]!.p)];
  const z = cross(u, w);
  let m: Mat;
  if (Math.abs(z) > 1e-9 * size * size) {
    // Trzy punkty niewspółliniowe wyznaczają dowolne przekształcenie liniowe.
    const [A, C] = [(u1.x * w.y - w1.x * u.y) / z, (w1.x * u.x - u1.x * w.x) / z];
    const [B, D] = [(u1.y * w.y - w1.y * u.y) / z, (w1.y * u.x - u1.y * w.x) / z];
    m = { a: A, b: B, c: C, d: D, e: a1.x - A * a.x - C * a.y, f: a1.y - B * a.x - D * a.y };
  } else {
    const [c, s] = [dot(u, u1) / (size * size), cross(u, u1) / (size * size)];
    m = { a: c, b: s, c: -s, d: c, e: a1.x - c * a.x + s * a.y, f: a1.y - s * a.x - c * a.y };
  }
  const tol = Math.max(size, Math.hypot(u1.x, u1.y)) * 1e-7 + near(a1);
  return h0.every((h, i) => dist(apply(m, h.p), h1[i]!.p) <= tol) ? m : null;
}

/** Obiekt przed zmianą i po niej jako punkty, krzywe i zasięg. */
interface Look { hits: readonly SnapHit[]; curves: readonly Curve[]; box: BBox }

/**
 * Odnajduje punkt w obiekcie, którego budowa mogła się zmienić; null = nie ma go już gdzie postawić.
 * ordered = kolejność punktów i kresek coś znaczy. Rzuty tego nie obiecują: silnik 3D po każdej zmianie bryły
 * oddaje krawędzie w innej kolejności, więc wtedy liczy się tylko położenie.
 */
function follow(old: Look, now: Look, p: Vec, ordered: boolean): Vec | null {
  const tol = near(p);
  const m = ordered ? mapOf(old.hits, now.hits) : null;
  if (m) return apply(m, p);
  const i = old.curves.findIndex((c) => distanceTo(c, p) <= tol);
  if (ordered && old.curves.length === now.curves.length && i >= 0 && old.curves.every((c, k) => c.t === now.curves[k]!.t)) {
    const [c, d] = [old.curves[i]!, now.curves[i]!];
    if (c.t === 'arc' && d.t === 'arc' && isFull(c)) return polar(d.c, angleOf(sub(p, c.c)), d.r);
    return pointAt(d, Math.min(1, Math.max(0, paramOf(c, p))));
  }
  const fixed = trace(old.hits, now.hits, p, null);
  if (fixed) return fixed;
  const whole = boxMap(old.box, now.box);
  if (i < 0) return areaOf(now.box) > 0 ? apply(whole, p) : null;

  const c = old.curves[i]!;
  let guess: Vec | null = null;
  if (c.t === 'arc') {
    const d = traceArc(old.curves, now.curves, [old.hits, now.hits], c.c, c.r);
    // Zniknął cały łuk, np. otwór: strzałka ma zostać na miejscu, a nie przeskoczyć na inną krawędź.
    if (!d) return null;
    guess = polar(d.c, angleOf(sub(p, c.c)), d.r);
  } else {
    const [a, b] = [trace(old.hits, now.hits, startOf(c), null), trace(old.hits, now.hits, endOf(c), null)];
    if (a && b && dist(a, b) > tol) guess = lerp(a, b, paramOf(c, p));
  }
  // Wynik ma leżeć na kresce, więc na koniec przyciągamy go do najbliższej.
  const from = guess ?? apply(whole, p);
  const size = Math.max(now.box.maxX - now.box.minX, now.box.maxY - now.box.minY);
  const best = now.curves.map((k) => closestPoint(k, from)).reduce<Vec | null>((x, y) => (x && dist(x, from) <= dist(y, from) ? x : y), null);
  return best && dist(best, from) <= size * 0.05 ? best : null;
}

/** Przesuwa strzałki. Opis idzie z nimi, gdy wszystkie przesunęły się tak samo; inaczej stoi. */
function placed(e: LeaderEnt, to: ReadonlyMap<number, Vec>): LeaderEnt {
  const tips = e.tips.map((p, k) => to.get(k) ?? p);
  const d = sub(tips[0]!, e.tips[0]!);
  const together = e.tips.every((p, k) => dist(add(p, d), tips[k]!) < 1e-6 * (1 + Math.hypot(d.x, d.y)));
  if (tips.every((p, k) => dist(p, e.tips[k]!) < 1e-9)) return e;
  return { ...e, tips, ...(together && { at: add(e.at, d) }) };
}

/** Kierunek krawędzi, na której leży punkt; null, gdy żadna przez niego nie przechodzi. */
function directionAt(curves: readonly Curve[], p: Vec, tol: number): Vec | null {
  const best = curves.map((c) => ({ c, d: distanceTo(c, p) })).reduce<{ c: Curve; d: number } | null>((a, b) => (a && a.d <= b.d ? a : b), null);
  return best && best.d <= tol ? tangentAt(best.c, Math.min(1, Math.max(0, paramOf(best.c, p)))) : null;
}

/** Kierunek krawędzi wskazanego obiektu w danym punkcie. */
export function edgeAt(doc: Drawing, id: EntityId, p: Vec, space = doc.active): Vec | null {
  const ctx = doc.contextOf(space);
  const e = doc.entitiesOf(space).get(id);
  if (!e) return null;
  const parts = e.type === 'insert' ? partsNear(e, around(p, near(p)), ctx) : null;
  return directionAt((parts ?? [e]).flatMap((x) => curvesOf(x, ctx, near(p))), p, near(p) * 10);
}

/** Znak chropowatości, baza i strzałka ramki obracają się razem z krawędzią i zostają po tej samej jej stronie. */
function turned(e: LeaderEnt, edge: Vec | null, m: Mat | null): LeaderEnt {
  const was = normalOf(e);
  if (was === undefined) return e;
  const old = polar({ x: 0, y: 0 }, was, 1);
  const side = m ? applyDir(m, old) : old;
  const n = edge ? normalAt(edge, side) : angleOf(side);
  return Math.abs(Math.sin((n - was) / 2)) < 1e-9 ? e : withNormal(e, n);
}

export type NoteKind = 'leader' | 'finish' | 'frame' | 'datum';
export const noteKind = (e: LeaderEnt): NoteKind => (isMark(e) ? 'finish' : isFrame(e) ? 'frame' : isDatum(e) ? 'datum' : 'leader');

// ── Zmiany w transakcji ─────────────────────────────────────────────────────

/** Tak jak refreshDims: odnośniki idą za obiektami w tym samym kroku cofania. Zwraca te, które straciły powiązanie. */
export function refreshLeaders(doc: Drawing, tx: Transaction, changes: readonly EntityChange[], blocks: readonly { name: string; before: BlockDef }[]): NoteKind[] {
  const lost: NoteKind[] = [];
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
    for (const c of mine.values()) if (c.before && c.after?.type === 'leader' && c.after.links) affected.add(c.key);
    const added = [...mine.values()].flatMap((c) => (!c.before && c.after && RANK[c.after.type] !== undefined && entities.has(c.key) ? [c.after] : []));

    for (const id of affected) {
      const e = entities.get(id);
      if (e?.type !== 'leader' || !e.links) continue;
      const own = mine.get(id);
      const links: Record<number, EntityId> = {};
      const to = new Map<number, Vec>();
      let gone = false;
      let heir0: Vec | null = null;
      let edge: Vec | null = null;
      let map: Mat | null = null;
      const turns = normalOf(e) !== undefined;
      for (const [key, host] of Object.entries(e.links)) {
        const k = Number(key);
        const p = e.tips[k];
        if (!p) continue;
        const now = entities.get(host);
        if (own && !own.before) { if (now) links[k] = host; continue; }
        const was = own?.before?.type === 'leader' && own.before.tips.length === e.tips.length ? own.before.tips[k] : undefined;
        if (was && dist(was, p) > 0) { const a = anchorAt(doc, p, space, host); if (a && !(a.inside && (isMark(e) || isDatum(e)))) { links[k] = a.id; if (k === 0) edge = edgeAt(doc, a.id, p, space); } continue; }
        links[k] = host;
        const change = mine.get(host);
        if (!change && !redefined.has(host)) continue;
        const old = change?.before ?? now;
        if (!old) continue;
        if (!now) {
          const heir = added.find((x) => touches(x, p, ctx));
          if (heir) links[k] = heir.id; else { delete links[k]; gone = true; }
          continue;
        }
        let q: Vec | null;
        const shift = old.type === 'view' && now.type === 'view' ? viewShift(doc.views.state(old), doc.views.state(now)) : null;
        const same = old.type === 'insert' && now.type === 'insert' && old.block === now.block ? ctx.blocks.get(now.block) : undefined;
        if (shift) q = shift.to(p);
        else if (old.type === 'insert' && now.type === 'insert' && same && oldBlocks.get(old.block) === same && old.sx && old.sy) { const m = compose(insertMatrix(now, same.base), inverse(insertMatrix(old, same.base))); if (k === 0) map = m; q = apply(m, p); }
        else {
          const look = (x: Entity, c: Context): Look => ({ hits: fixedPoints(x, c), curves: curvesOf(x, c), box: boundsOf(x, c) });
          const [a, b] = [look(old, before), look(now, ctx)];
          const ordered = now.type !== 'view';
          const hole = old.type === 'solid' && now.type === 'solid' && old.shape !== now.shape ? holeMoves(holesOf(old), holesOf(now), LOOKS.top, FLAT, FLAT)?.point(p) : undefined;
          q = hole !== undefined ? hole : follow(a, b, p, ordered);
          // Opis usuniętego otworu przechodzi na najbliższy taki sam.
          if (hole === null && e.hole) { const h = nextHole(doc, e, null); if (h) { heir0 = h; q = p; } }
          if (k === 0 && turns && ordered) map = mapOf(a.hits, b.hits);
        }
        if (q && k === 0 && turns) edge = edgeAt(doc, now.id, q, space);
        if (q) to.set(k, q); else { delete links[k]; gone = true; }
      }
      if (gone) lost.push(noteKind(e));
      const at = heir0 ? { ...e, tips: [heir0] } : turns && (to.size || edge) ? turned(placed(e, to), edge, map) : to.size ? placed(e, to) : e;
      // Opis otworu w modelu; na arkuszu pilnuje go rzut.
      const text = at.hole && !gone && space === MODEL ? holeUnder(doc, at.tips[0]!, null, near(at.tips[0]!) * 1e3)?.text : undefined;
      const next = text !== undefined && text !== at.text ? { ...at, text } : at;
      const sameLinks = JSON.stringify(links) === JSON.stringify(e.links);
      if (next !== e || !sameLinks) tx.replace(sameLinks ? next : withLinks(next, links));
    }
  }
  return lost;
}

// ── Zmiany rzutu ────────────────────────────────────────────────────────────

/** Odnośnik po przeliczeniu rzutu; lost = wskazanego miejsca już nie ma i strzałka stoi tam, gdzie stała. */
export function followLeader(e: LeaderEnt, view: EntityId, old: ViewState, now: ViewState, holes: HoleMoves | null = null, heir: () => Vec | null = () => null): { dim: LeaderEnt; lost: boolean } {
  const shift = viewShift(old, now);
  // Na widoku przerwanym szukamy w rzucie bez przerwań i dopiero wynik zsuwamy.
  const look = ({ lines }: ViewState): Look => { const curves = lines.whole ?? [...lines.visible, ...lines.hidden]; return { hits: pointsOf(curves), curves, box: lines.torn ? curves.reduce((b, c) => union(b, curveBox(c)), emptyBox()) : lines.body ?? boxOf([]) }; };
  const [mend, tear] = [(p: Vec) => old.map.torn?.mend(p) ?? p, (p: Vec) => now.map.torn?.tear(p) ?? p];
  const [a, b] = shift ? [null, null] : [look(old), look(now)];
  const to = new Map<number, Vec>();
  let edge: Vec | null = null;
  let lost = false;
  for (const [key, host] of Object.entries(e.links ?? {})) {
    const p = e.tips[Number(key)];
    if (host !== view || !p) continue;
    const hole = shift ? undefined : holes?.point(p);
    // Opis usuniętego otworu przechodzi na najbliższy taki sam; półka z tekstem zostaje.
    if (hole === null && e.hole) { const tip = heir(); if (tip) return { dim: { ...e, tips: [tip] }, lost: false }; }
    const found = shift || hole !== undefined ? null : follow(a!, b!, mend(p), false);
    const q = shift ? shift.to(p) : hole !== undefined ? hole : found && tear(found);
    if (q) to.set(Number(key), q); else lost = true;
    if (q && b && key === '0' && normalOf(e) !== undefined) edge = directionAt(b.curves, now.map.torn?.mend(q) ?? q, near(q) * 10);
  }
  return { dim: to.size && !lost ? turned(placed(e, to), edge, null) : e, lost };
}

