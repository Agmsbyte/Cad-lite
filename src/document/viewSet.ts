import type { Vec3 } from '../geometry/mat3d';
import { type Vec, add, dot, mul, norm, perp, sub, v } from '../geometry/vec';
import type { Drawing, Transaction } from './document';
import { type Rect, addLayout, paperArea, standardScale } from './layout';
import { type Frame, LOOKS, type LookName, dot3, frameOf, project, sectionFrame, unproject } from './looks';
import { turnBreaks } from './breaks';
import { cuttingOf, mainOf, spaced } from './steps';
import { lineOf, revolved, shownName } from './profile';
import type { Box3 } from './solid';
import { type Draft, type EntityId, type Layout, UNIT_MM, type ViewEnt } from './types';

export const boxMiddle = (b: Box3): Vec3 => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2, z: (b.minZ + b.maxZ) / 2 });

/** Szerokość i wysokość bryły widzianej z danej strony, w jednostkach modelu. */
export function viewSize(f: Frame, b: Box3): { w: number; h: number } {
  const pts = [b.minX, b.maxX].flatMap((x) => [b.minY, b.maxY].flatMap((y) => [b.minZ, b.maxZ].map((z) => project(f, { x, y, z }))));
  const span = (k: 'x' | 'y') => Math.max(...pts.map((p) => p[k])) - Math.min(...pts.map((p) => p[k]));
  return { w: span('x'), h: span('y') };
}

/** Izometria służy do oglądania, więc nie dostaje linii niewidocznych ani osi. */
export const viewDraft = (look: LookName, p: Vec, o: Vec3, scale: number, sources: ViewEnt['sources']): Draft & { type: 'view' } =>
  ({ type: 'view', look, p, o, scale, sources, hidden: look !== 'iso', axes: look !== 'iso' });

/**
 * Komplet rzutów w układzie europejskim: z przodu, pod nim z góry, po prawej od lewej strony, a w wolnym rogu izometria.
 * Skala jest największą znormalizowaną, przy której zostaje miejsce na wymiary.
 */
export function viewSet(doc: Drawing, area: Rect, sources: ViewEnt['sources']): (Draft & { type: 'view' })[] {
  const box = doc.views.box(sources);
  if (!box) return [];
  const mm = UNIT_MM[doc.modelSettings.units];
  const [w, d, h] = [box.maxX - box.minX, box.maxY - box.minY, box.maxZ - box.minZ].map((x) => x * mm) as [number, number, number];
  const gap = Math.min(25, area.w * 0.08, area.h * 0.1);
  const scale = standardScale(w + d, h + d, { w: area.w - 3 * gap, h: area.h - 3 * gap });
  const [pw, pd, ph] = [w / scale, d / scale, h / scale];
  const [gx, gy] = [(area.w - pw - pd) / 3, (area.h - ph - pd) / 3];
  const o = boxMiddle(box);
  const [x, y] = [area.x + gx + pw / 2, area.y + area.h - gy - ph / 2];
  const side = area.x + 2 * gx + pw;
  const below = area.y + gy;
  const iso = viewSize(LOOKS.iso, box);
  const room = { w: area.x + area.w - side - 8, h: ph + pd + gy > 0 ? area.y + area.h - gy - ph - gap * 0.6 - area.y - 8 : 1 };
  const isoScale = Math.max(scale, standardScale(iso.w * mm, iso.h * mm, { w: Math.max(room.w, 5), h: Math.max(room.h, 5) }));
  return [
    viewDraft('front', v(x, y), o, scale, sources),
    viewDraft('top', v(x, below + pd / 2), o, scale, sources),
    viewDraft('left', v(side + pd / 2, y), o, scale, sources),
    viewDraft('iso', v(side + room.w / 2, area.y + 4 + room.h / 2), o, isoScale, sources),
  ];
}

/** Nowy arkusz z kompletem rzutów; null, gdy model nie ma brył z dokładnym kształtem. */
export function addViewSheet(doc: Drawing, tx: Transaction, info: Partial<Omit<Layout, 'id' | 'order'>>, sources: readonly EntityId[] | null): Layout | null {
  if (!doc.views.box(sources)) return null;
  const layout = addLayout(doc, tx, info, false);
  for (const d of viewSet(doc, paperArea(layout.width, layout.height, layout.frame), sources)) tx.add(d, layout.id);
  return layout;
}

export const viewsOf = (doc: Drawing, layout: number): ViewEnt[] =>
  [...doc.entitiesOf(layout).values()].filter((e): e is ViewEnt => e.type === 'view').sort((a, b) => a.id - b.id);

/** Rzut, na którym leżą wszystkie podane punkty; przy nakładaniu się wygrywa mniejszy. */
export function viewUnder(doc: Drawing, pts: readonly Vec[], fits: (e: ViewEnt) => boolean = () => true): ViewEnt | null {
  const size = (e: ViewEnt) => { const b = doc.views.lines(e).body; return (b.maxX - b.minX) * (b.maxY - b.minY); };
  return viewsOf(doc, doc.active).filter((e) => {
    const b = doc.views.lines(e).body;
    return fits(e) && doc.isVisible(e) && pts.every((p) => p.x > b.minX - 0.5 && p.x < b.maxX + 0.5 && p.y > b.minY - 0.5 && p.y < b.maxY + 0.5);
  }).sort((a, b) => size(a) - size(b))[0] ?? null;
}

// ── Przekroje ───────────────────────────────────────────────────────────────

/** Pierwsza wolna litera na arkuszu. */
export function sectionName(doc: Drawing, layout = doc.active): string {
  const used = new Set(viewsOf(doc, layout).map((e) => shownName(doc, e)));
  for (let i = 0; ; i++) { const name = String.fromCharCode(65 + (i % 26)) + (i >= 26 ? String(Math.floor(i / 26)) : ''); if (!used.has(name)) return name; }
}

/**
 * Przekrój wzdłuż linii przechodzącej na papierze przez punkt q, prostopadle do kierunku patrzenia n.
 * Ustawia się w jednej linii z rzutem macierzystym, gdy ich osie są równoległe. null = linia omija bryłę.
 */
export function sectionDraft(doc: Drawing, parent: ViewEnt, q: Vec, n: Vec, at: Vec, name: string, anyway = false): (Draft & { type: 'view' }) | null {
  const f = frameOf(parent);
  const own = sectionFrame(f, n);
  const through = unproject(f, doc.views.map(parent).toPlane(q));
  const box = doc.views.box(parent.sources);
  if (!box) return null;
  const level = dot3(through, own.back);
  const depths = [box.minX, box.maxX].flatMap((x) => [box.minY, box.maxY].flatMap((y) => [box.minZ, box.maxZ].map((z) => dot3({ x, y, z }, own.back) - level)));
  const slack = Math.hypot(box.maxX - box.minX, box.maxY - box.minY, box.maxZ - box.minZ) * 1e-6;
  if (!anyway && !(Math.min(...depths) < -slack && Math.max(...depths) > slack)) return null;
  const along = (a: Vec3, b: Vec3) => Math.abs(dot3(a, b)) > 1 - 1e-6;
  const p = along(own.right, f.right) ? v(parent.p.x, at.y) : along(own.up, f.up) ? v(at.x, parent.p.y) : at;
  // Przekrój wzdłuż przerwanego rzutu przerywa się w tych samych miejscach, więc stoi z nim w jednej linii.
  const breaks = turnBreaks(f, own, parent.breaks ?? []);
  return { ...viewDraft('front', p, parent.o, parent.scale, parent.sources), hidden: false, section: { ...own, name, through, parent: parent.id }, ...(breaks.length && { breaks, ...(parent.tear && { tear: parent.tear }) }) };
}

/**
 * Przekrój łamany wzdłuż linii path na papierze, oglądany od strony, na którą wskazuje side dla jego głównego odcinka.
 * null, gdy żadna z płaszczyzn nie przecina bryły.
 */
export function brokenDraft(doc: Drawing, parent: ViewEnt, path: readonly Vec[], n: Vec, at: Vec, name: string): (Draft & { type: 'view' }) | null {
  const main = mainOf(path);
  const flat = path.map((p) => doc.views.map(parent).toPlane(p));
  const cuts = cuttingOf(flat.map((p) => ({ ...p, z: 0 })));
  const middle = (i: number) => mul(add(path[i]!, path[i + 1]!), 0.5);
  const d = sectionDraft(doc, parent, middle(main), n, at, name) ?? cuts.map((i) => { const w = norm(sub(path[i + 1]!, path[i]!)); return sectionDraft(doc, parent, middle(i), perp(w), at, name) && sectionDraft(doc, parent, middle(main), n, at, name, true); }).find(Boolean);
  if (!d) return null;
  // Przerwania rzutu macierzystego pasują tylko do płaszczyzn równoległych, bo obrócone zmieniają szerokość.
  const straight = cuts.every((i) => Math.abs(dot(norm(sub(flat[i + 1]!, flat[i]!)), n)) < 1e-6);
  const { breaks, tear, ...rest } = d;
  const pts = spaced(frameOf(parent), flat);
  return { ...rest, ...(straight && breaks && { breaks, ...(tear && { tear }) }), section: { ...d.section!, through: pts[main]!, path: pts } };
}

/** Ten sam przekrój oglądany z drugiej strony. */
export function flipSection(doc: Drawing, e: ViewEnt): ViewEnt | null {
  const parent = doc.views.parent(e);
  if (!parent || !e.section) return null;
  const n = project(frameOf(parent), e.section.back);
  const l = e.section.profile && lineOf(frameOf(parent), e.section);
  const own = l ? revolved(frameOf(parent), l.d, n) : sectionFrame(frameOf(parent), n);
  return { ...e, section: { ...e.section, ...own }, ...(e.breaks && { breaks: turnBreaks(e.section, own, e.breaks) }) };
}

/** Po której stronie linii przez a i b leży punkt: wektor jednostkowy prostopadły do linii, skierowany do niego. */
export function sideOf(a: Vec, b: Vec, p: Vec): Vec {
  const d = sub(b, a);
  const l = Math.hypot(d.x, d.y) || 1;
  const n = v(-d.y / l, d.x / l);
  return dot(sub(p, a), n) < 0 ? mul(n, -1) : n;
}

/** Rzuty ustawione z podanym w jednej linii wzdłuż osi arkusza; mają wspólny punkt odniesienia, bryły i skalę. */
export function inAxis(doc: Drawing, e: ViewEnt, axis: 'x' | 'y'): ViewEnt[] {
  return viewsOf(doc, doc.active).filter((x) => x.id !== e.id && (x.section || x.look !== 'iso') && !x.detail && !x.section?.profile && !e.section?.profile && doc.isEditable(x) && x.scale === e.scale && Math.abs(x.p[axis] - e.p[axis]) < 1e-6 && JSON.stringify([x.sources, x.o]) === JSON.stringify([e.sources, e.o]));
}
