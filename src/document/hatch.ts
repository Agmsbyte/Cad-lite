import { type BBox, boxOf, emptyBox, inflate, isEmpty, overlaps, union } from '../geometry/bbox';
import { insideLoops, scanline } from '../geometry/clip';
import { type Curve, type Path, distanceTo, flattenPath, pathCurves, pointAt, signedArea } from '../geometry/curves';
import { type Mat, IDENTITY, apply } from '../geometry/mat';
import { type Region, allRegions, findRegion } from '../geometry/region';
import { type Vec, v } from '../geometry/vec';
import { dependsOn } from './blockEdit';
import type { Drawing, EntityChange, Transaction } from './document';
import { type Context, boundsOf, curvesOf, strip, transform } from './entity';
import type { Entity, EntityId, HatchEnt } from './types';

/** Czy obiekt może ograniczać kreskowanie? */
export const canBound = (e: Entity): boolean => !['text', 'dim', 'leader', 'parts', 'holes', 'hatch', 'point', 'viewport', 'image'].includes(e.type);

interface Outline { loops: Path[]; ids: EntityId[] }

/** Krzywe obiektów razem z informacją, do kogo należą. Dokładność zależy od wielkości obrysu, a nie od powiększenia. */
function outlines(list: readonly Entity[], ctx: Context): { curves: Curve[]; owner: EntityId[] } {
  const box = list.reduce((b, e) => union(b, boundsOf(e, ctx)), emptyBox());
  const tol = Math.max(box.maxX - box.minX, box.maxY - box.minY, 1e-9) * 1e-4;
  const curves: Curve[] = [];
  const owner: EntityId[] = [];
  for (const e of list) for (const c of curvesOf(e, ctx, tol)) { curves.push(c); owner.push(e.id); }
  return { curves, owner };
}

const toOutline = (r: Region, owner: readonly EntityId[]): Outline => ({ loops: [r.outer, ...r.holes], ids: [...new Set([...r.sources].map((i) => owner[i]!))].sort((a, b) => a - b) });

/** Obszar wokół punktu i obiekty, które go tworzą. */
export function outlineAt(list: readonly Entity[], ctx: Context, seed: Vec): Outline | null {
  const { curves, owner } = outlines(list, ctx);
  const r = findRegion(curves, seed);
  return r && toOutline(r, owner);
}

// ── Podobieństwo obszarów ───────────────────────────────────────────────────

const ROWS = 24;
const flat = (p: Path): Vec[] => { const b = boxOf(p.pts); return flattenPath({ pts: p.pts, closed: true }, Math.max(b.maxX - b.minX, b.maxY - b.minY, 1e-9) * 1e-3); };
const areaOf = (loops: readonly Path[]): number =>
  loops.reduce((s, l, i) => { const a = Math.abs(signedArea(pathCurves({ pts: l.pts, closed: true }))); return i ? s - a : s + a; }, 0);

/** Punkty wewnątrz obszaru z wagą równą polu, które reprezentują. */
function samples(loops: readonly Path[]): { p: Vec; w: number }[] {
  const polys = loops.map(flat);
  const box = boxOf(polys.flat());
  const step = (box.maxY - box.minY) / ROWS;
  const out: { p: Vec; w: number }[] = [];
  for (let k = 0; k < ROWS; k++) {
    const y = box.minY + (k + 0.5) * step;
    for (const [a, b] of scanline(y, polys)) for (const t of [1 / 6, 1 / 2, 5 / 6]) out.push({ p: v(a + (b - a) * t, y), w: ((b - a) * step) / 3 });
  }
  return out;
}

/** Punkt na pewno leżący wewnątrz: środek najszerszego przekroju. */
export function interiorPoint(loops: readonly Path[]): Vec | null {
  return samples(loops).filter((_, i) => i % 3 === 1).reduce<{ p: Vec; w: number } | null>((a, s) => (a && a.w >= s.w ? a : s), null)?.p ?? null;
}

/** Część wspólna podzielona przez sumę: 1 dla tych samych obszarów, 0 dla rozłącznych. */
function likeness(old: readonly { p: Vec; w: number }[], loops: readonly Path[], m: Mat): number {
  const polys = loops.map(flat);
  const k = Math.abs(m.a * m.d - m.b * m.c);
  let before = 0;
  let common = 0;
  for (const s of old) { before += s.w * k; if (insideLoops(apply(m, s.p), polys)) common += s.w * k; }
  return common / Math.max(before + areaOf(loops) - common, 1e-300);
}

/** Przekształcenie, które przenosi jeden prostokąt na drugi. */
export function boxMap(a: BBox, b: BBox): Mat {
  const k = (p: number, q: number, r: number, s: number) => (q - p > 1e-9 && s - r > 1e-9 ? (s - r) / (q - p) : 1);
  const [sx, sy] = [k(a.minX, a.maxX, b.minX, b.maxX), k(a.minY, a.maxY, b.minY, b.maxY)];
  return { a: sx, b: 0, c: 0, d: sy, e: (b.minX + b.maxX) / 2 - (sx * (a.minX + a.maxX)) / 2, f: (b.minY + b.maxY) / 2 - (sy * (a.minY + a.maxY)) / 2 };
}

/** Obszar najbardziej podobny do dotychczasowego. maps podaje kolejne przypuszczenia, gdzie się przeniósł. */
function mostAlike(list: readonly Entity[], ctx: Context, old: readonly Path[], maps: readonly Mat[], total: number): Outline | null {
  if (!list.length) return null;
  const { curves, owner } = outlines(list, ctx);
  const all = allRegions(curves).map((r) => toOutline(r, owner));
  const points = samples(old);
  // Obszar zbudowany ze wszystkich dotychczasowych obiektów ma pierwszeństwo przed częściowymi.
  const full = all.filter((o) => o.ids.length >= total);
  for (const group of full.length ? [full, all] : [all]) {
    for (const m of maps) {
      let best: Outline | null = null;
      let score = 0.02;
      for (const o of group) { const s = likeness(points, o.loops, m); if (s > score) { score = s; best = o; } }
      if (best) return best;
    }
    if (group === full && full.length === 1) return full[0]!;
  }
  return null;
}

// ── Aktualizacja po zmianach ────────────────────────────────────────────────

/**
 * Wołane tuż przed zatwierdzeniem transakcji: kreskowania, których obrys się zmienił, liczą się od nowa,
 * więc cofnięcie przywraca je razem z obrysem. Zwraca liczbę kreskowań, które straciły powiązanie.
 */
export function refreshHatches(doc: Drawing, tx: Transaction, changes: readonly EntityChange[], blocks: readonly string[]): number {
  let lost = 0;
  const drop = (h: HatchEnt): void => { const { assoc: _, ...rest } = h; tx.replace(rest as HatchEnt); lost++; };
  for (const space of new Set([...changes.map((c) => c.space), ...(blocks.length ? doc.spaces : [])])) {
    const mine = new Map(changes.filter((c) => c.space === space).map((c) => [c.key, c]));
    const entities = doc.entitiesOf(space);
    const ctx = doc.contextOf(space);
    const redefined = new Set<EntityId>();
    if (blocks.length) for (const id of doc.boundaries(space)) { const e = entities.get(id); if (e?.type === 'insert' && blocks.some((b) => dependsOn(doc.blocks, e.block, b))) redefined.add(id); }

    const affected = new Set<EntityId>();
    for (const id of [...mine.keys(), ...redefined]) for (const h of doc.dependantsOf(space, id)) affected.add(h);
    for (const c of mine.values()) if (c.after?.type === 'hatch' && c.after.assoc) affected.add(c.key);
    if (!affected.size) continue;
    const added = [...mine.values()].filter((c) => !c.before && c.after && canBound(c.after)).map((c) => c.after!);

    for (const id of affected) {
      const h = entities.get(id);
      if (h?.type !== 'hatch' || !h.assoc) continue;
      const own = mine.get(id);
      const present = h.assoc.map((k) => entities.get(k)).filter((e): e is Entity => !!e);
      const erased = present.length < h.assoc.length;
      // Nowe albo właśnie powiązane kreskowanie ma już aktualny obrys.
      if (own && (own.before?.type !== 'hatch' || own.before.assoc !== h.assoc)) { if (erased) drop(h); continue; }
      const changed = h.assoc.filter((k) => mine.has(k) || redefined.has(k));
      const moved = own?.before?.type === 'hatch' && own.before.loops !== h.loops;
      if (!changed.length) {
        // Przesunięto samo kreskowanie, bez obrysu: powiązanie nie ma już sensu.
        if (moved) drop(h);
        continue;
      }

      const was = h.assoc.reduce((b, k) => { const e = mine.get(k)?.before ?? entities.get(k); return e ? union(b, boundsOf(e, ctx)) : b; }, emptyBox());
      const now = present.reduce((b, e) => union(b, boundsOf(e, ctx)), emptyBox());
      const map = isEmpty(was) || isEmpty(now) ? IDENTITY : boxMap(was, now);
      // Gdy ruszył się cały obrys, obszar poszedł za nim; gdy tylko część, raczej został na miejscu.
      const whole = changed.length === h.assoc.length && !redefined.size;
      // Po usunięciu części obrysu szukamy wyłącznie w starym miejscu, żeby nie przeskoczyć np. do wyspy.
      const maps = moved || erased ? [IDENTITY] : whole ? [map, IDENTITY] : [IDENTITY, map];
      const near = inflate(union(boxOf(h.loops.flatMap((l) => l.pts)), isEmpty(now) ? was : now), 1e-6);
      const fresh = added.filter((e) => !h.assoc!.includes(e.id) && overlaps(boundsOf(e, ctx), near)).slice(0, 500);

      const plain = () => { const o = mostAlike(present, ctx, h.loops, maps, h.assoc!.length); return o && { loops: o.loops, ids: present.map((e) => e.id) }; };
      const wider = () => {
        if (!fresh.length) return null;
        const o = mostAlike([...present, ...fresh], ctx, h.loops, maps, Infinity);
        return o && { loops: o.loops, ids: [...present.map((e) => e.id), ...o.ids.filter((k) => !h.assoc!.includes(k))] };
      };
      // Po usunięciu części obrysu jej następcą bywa nowy obiekt z tej samej komendy (utnij, połącz, rozbij).
      const next = erased ? (wider() ?? plain()) : (plain() ?? wider());
      if (next) tx.replace({ ...h, loops: next.loops, assoc: next.ids });
      // Obrys chwilowo otwarty: kreskowanie czeka w starym kształcie, aż się zamknie.
      else if (erased) drop(h);
    }
  }
  return lost;
}

/** Przepina powiązania w nowych obiektach na ich nowe otoczenie; niepełne odpadają. */
export function relink(tx: Transaction, made: readonly Entity[], ids: ReadonlyMap<EntityId, EntityId>): Entity[] {
  return made.map((e) => {
    // Skopiowany przekrój i szczegół trzymają się skopiowanego rzutu, a bez niego starego.
    if (e.type === 'view' && (e.section || e.detail)) {
      const [a, b] = [e.section && ids.get(e.section.parent), e.detail && ids.get(e.detail.parent)];
      if (a === undefined && b === undefined) return e;
      const next = { ...e, ...(a !== undefined && { section: { ...e.section!, parent: a } }), ...(b !== undefined && { detail: { ...e.detail!, parent: b } }) };
      tx.replace(next);
      return next;
    }
    // Skopiowana para trzyma się razem, a sama kopia pokrywy jest już zwykłą bryłą.
    if (e.type === 'solid' && e.covers !== undefined) {
      const { covers, ...rest } = e;
      const next: Entity = ids.has(covers) ? { ...rest, covers: ids.get(covers)! } : rest;
      tx.replace(next);
      return next;
    }
    if (e.type === 'solid' && e.fastens) {
      const { fastens, ...rest } = e;
      const next: Entity = ids.has(fastens.part) ? { ...rest, fastens: { ...fastens, part: ids.get(fastens.part)! } } : rest;
      tx.replace(next);
      return next;
    }
    if (e.type === 'holes' && ids.has(e.view)) { const next = { ...e, view: ids.get(e.view)! }; tx.replace(next); return next; }
    if ((e.type === 'dim' || e.type === 'leader') && e.links) {
      const links = Object.fromEntries(Object.entries(e.links).flatMap(([k, id]) => (ids.has(id) ? [[k, ids.get(id)!]] : [])));
      const { links: _, ...rest } = e;
      const next = (Object.keys(links).length ? { ...rest, links } : rest) as Entity;
      tx.replace(next);
      return next;
    }
    if (e.type !== 'hatch' || !e.assoc) return e;
    const { assoc, ...rest } = e;
    const next = assoc.map((id) => ids.get(id));
    const out: HatchEnt = next.every((id) => id !== undefined) ? { ...e, assoc: next as EntityId[] } : rest;
    tx.replace(out);
    return out;
  });
}

/** Kopiuje obiekty; kreskowanie skopiowane razem z obrysem trzyma się swojej kopii obrysu. */
export function copyEntities(tx: Transaction, list: readonly Entity[], m: Mat | null, space?: number): Entity[] {
  const made = list.map((e) => tx.add(strip(m ? transform(e, m) : e), space));
  return relink(tx, made, new Map(list.map((e, i) => [e.id, made[i]!.id])));
}

/** Szuka obrysu wokół istniejącego kreskowania i wiąże je z nim. */
export function attached(doc: Drawing, h: HatchEnt): HatchEnt | null {
  const seed = interiorPoint(h.loops);
  if (!seed) return null;
  const box = boxOf(h.loops.flatMap((l) => l.pts));
  const near = doc.search(inflate(box, Math.max(box.maxX - box.minX, box.maxY - box.minY) * 0.01)).filter((e) => doc.isVisible(e) && canBound(e));
  const o = near.length > 3000 ? null : outlineAt(near, doc.contextOf(doc.active), seed);
  return o && likeness(samples(h.loops), o.loops, IDENTITY) > 0.5 ? { ...h, loops: o.loops, assoc: o.ids } : null;
}

/** Które obiekty tworzą poszczególne pętle; DXF zapisuje je osobno przy każdej. */
export function loopSources(h: HatchEnt, entities: ReadonlyMap<EntityId, Entity>, ctx: Context): EntityId[][] {
  const list = (h.assoc ?? []).map((id) => entities.get(id)).filter((e): e is Entity => !!e);
  const { curves, owner } = outlines(list, ctx);
  const box = boxOf(h.loops.flatMap((l) => l.pts));
  const tol = Math.max(box.maxX - box.minX, box.maxY - box.minY, 1e-9) * 1e-3;
  const used = new Set<EntityId>();
  const out = h.loops.map((l) => {
    const ids = new Set<EntityId>();
    for (const c of pathCurves({ pts: l.pts, closed: true })) {
      const p = pointAt(c, 0.5);
      curves.forEach((k, i) => { if (!ids.has(owner[i]!) && distanceTo(k, p) < tol) { ids.add(owner[i]!); used.add(owner[i]!); } });
    }
    return [...ids];
  });
  // Obiekt chwilowo poza obrysem (np. wysunięta wyspa) też należy do powiązania.
  if (out[0]) out[0].push(...list.map((e) => e.id).filter((id) => !used.has(id)));
  return out;
}

/** Czy podane obiekty naprawdę odtwarzają kreskowanie? Sprawdza powiązania wczytane z obcego pliku. */
export function confirmed(h: HatchEnt, list: readonly Entity[], ctx: Context): boolean {
  if (!list.length || list.length > 500) return false;
  const o = mostAlike(list, ctx, h.loops, [IDENTITY], list.length);
  return !!o && likeness(samples(h.loops), o.loops, IDENTITY) > 0.99;
}
