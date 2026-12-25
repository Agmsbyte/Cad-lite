import { type Mat, compose, inverse, scaling, translation } from '../geometry/mat';
import { type Vec, dist, v } from '../geometry/vec';
import type { Drawing, Transaction } from './document';
import type { Context } from './entity';
import { copyEntities } from './hatch';
import { dockPoint } from './parts';
import { textWidth } from './strokeFont';
import { type Draft, type HAlign, type Layer, type Layout, type Linetype, MODEL, type Settings, UNIT_MM, type ViewEnt, type ViewportEnt, paperMm } from './types';

export const PAPERS: Record<string, readonly [number, number]> = {
  A4: [210, 297], A3: [297, 420], A2: [420, 594], A1: [594, 841], A0: [841, 1189],
};
/** Znormalizowane mianowniki skal (ISO 5455) z dodatkiem 1:25 dla budownictwa. */
export const SCALES: readonly number[] = [0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 25, 50, 100, 200, 500, 1000, 2000, 5000, 10000];

const num = (n: number): string => String(Number(n.toPrecision(5))).replace('.', ',');
export const scaleLabel = (s: number): string => (s >= 1 ? `1:${num(s)}` : `${num(1 / s)}:1`);

export function paperName(width: number, height: number): string {
  const [a, b] = [Math.min(width, height), Math.max(width, height)];
  const found = Object.entries(PAPERS).find(([, [w, h]]) => Math.abs(w - a) < 1 && Math.abs(h - b) < 1);
  return found ? found[0] : `${num(width)}×${num(height)}`;
}

export interface Rect { x: number; y: number; w: number; h: number }

export const TITLE_H = 24;

/** Pole rysunku: przy ramce margines 20 mm z lewej na wpięcie i 10 mm z pozostałych stron, bez tabelki. */
export function paperArea(width: number, height: number, frame: boolean): Rect {
  return frame ? { x: 20, y: 10 + TITLE_H, w: width - 30, h: height - 20 - TITLE_H } : { x: 5, y: 5, w: width - 10, h: height - 10 };
}

/** Najmniejszy znormalizowany mianownik, przy którym obszar w × h (mm w naturze) mieści się w polu. */
export function standardScale(w: number, h: number, field: { w: number; h: number }): number {
  const need = Math.max(w / field.w, h / field.h, 1e-9);
  return SCALES.find((s) => s >= need * 0.9999) ?? Math.ceil(need / 1000) * 1000;
}

/** Skala i środek, przy których rzut pokazuje cały model. */
export function fitModel(doc: Drawing, field: { w: number; h: number }): { scale: number; center: Vec } {
  const b = doc.extents(MODEL);
  if (!b) return { scale: 1, center: v(0, 0) };
  const mm = UNIT_MM[doc.modelSettings.units];
  return { scale: standardScale((b.maxX - b.minX) * mm, (b.maxY - b.minY) * mm, field), center: v((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2) };
}

// ── Rzuty ───────────────────────────────────────────────────────────────────

/** Ile milimetrów papieru ma jednostka modelu w tym rzucie. */
export const viewportFactor = (vp: ViewportEnt, model: Settings): number => UNIT_MM[model.units] / vp.scale;

/** Z układu modelu na papier. */
export function viewportMatrix(vp: ViewportEnt, model: Settings): Mat {
  return compose(translation(vp.p), compose(scaling(viewportFactor(vp, model)), translation(v(-vp.center.x, -vp.center.y))));
}
export const paperToModel = (vp: ViewportEnt, model: Settings): Mat => inverse(viewportMatrix(vp, model));

export const viewportRect = (vp: ViewportEnt) => ({ minX: vp.p.x - vp.w / 2, minY: vp.p.y - vp.h / 2, maxX: vp.p.x + vp.w / 2, maxY: vp.p.y + vp.h / 2 });

/**
 * Model widziany przez rzut. Skalę opisu wyznacza rzut, więc wymiary i wzory linii
 * mają na papierze tę samą wielkość niezależnie od jego skali.
 */
export function viewportContext(doc: Drawing, vp: ViewportEnt): Context & { layers: ReadonlyMap<string, Layer>; linetypes: ReadonlyMap<string, Linetype> } {
  const base = doc.contextOf(MODEL);
  const layers = new Map(base.layers);
  for (const name of vp.hidden) { const l = layers.get(name); if (l) layers.set(name, { ...l, visible: false }); }
  const { ltScale = 1, ltPaper, units } = base.settings;
  const onPaper = ltPaper === false ? ltScale : (ltScale * paperMm(units) * vp.scale) / UNIT_MM[units];
  return { blocks: base.blocks, layers, linetypes: base.linetypes, settings: { ...base.settings, annoScale: vp.scale, ltScale: onPaper } };
}

export const viewportsOf = (doc: Drawing, layout: number): ViewportEnt[] =>
  [...doc.entitiesOf(layout).values()].filter((e): e is ViewportEnt => e.type === 'viewport').sort((a, b) => a.id - b.id);

/** Skala do tabelki: największego rzutu modelu, a bez niego głównego rzutu brył. Izometria skali nie wyznacza. */
export function mainScale(doc: Drawing, layout: number): number | null {
  const list = viewportsOf(doc, layout);
  if (list.length) return list.reduce((a, b) => (b.w * b.h > a.w * a.h ? b : a)).scale;
  const views = [...doc.entitiesOf(layout).values()].filter((e): e is ViewEnt => e.type === 'view').sort((a, b) => a.id - b.id);
  return (views.find((e) => e.look !== 'iso' && !e.detail && !e.section?.profile) ?? views.find((e) => !e.detail) ?? views[0])?.scale ?? null;
}

// ── Arkusze ─────────────────────────────────────────────────────────────────

export function freeName(doc: Drawing, base: string): string {
  const used = new Set([...doc.layouts.values()].map((l) => l.name.toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) if (!used.has(`${base} ${n}`.toLowerCase())) return `${base} ${n}`;
}

export const viewportDraft = (rect: Rect, view: { scale: number; center: Vec }): Draft & { type: 'viewport' } => ({
  type: 'viewport', p: v(rect.x + rect.w / 2, rect.y + rect.h / 2), w: rect.w, h: rect.h, ...view, hidden: [], border: false,
});

/** Nowy arkusz z jednym rzutem na całe pole, dopasowanym do modelu; fill = false zostawia go pustym. */
export function addLayout(doc: Drawing, tx: Transaction, info: Partial<Omit<Layout, 'id' | 'order'>> = {}, fill = true): Layout {
  let n = doc.layouts.size + 1;
  while (freeName(doc, `Arkusz ${n}`) !== `Arkusz ${n}`) n++;
  const layout: Layout = {
    name: `Arkusz ${n}`, width: 420, height: 297, frame: true, title: '', author: '', date: '',
    ...info, id: doc.newId(), order: Math.max(0, ...[...doc.layouts.values()].map((l) => l.order)) + 1,
  };
  tx.setLayout(layout);
  const area = paperArea(layout.width, layout.height, layout.frame);
  if (fill) tx.add(viewportDraft(area, fitModel(doc, area)), layout.id);
  return layout;
}

export function duplicateLayout(doc: Drawing, tx: Transaction, id: number): Layout | null {
  const src = doc.layouts.get(id);
  if (!src) return null;
  const layout: Layout = { ...src, id: doc.newId(), name: freeName(doc, src.name), order: Math.max(...[...doc.layouts.values()].map((l) => l.order)) + 1 };
  tx.setLayout(layout);
  copyEntities(tx, [...doc.entitiesOf(id).values()].sort((a, b) => a.id - b.id), null, layout.id);
  return layout;
}

/**
 * Zmienia format kartki. Rzut wypełniający całe pole rozciąga się razem z nim, a jeśli pokazywał
 * cały model w dobranej skali, skala dobiera się od nowa. Ustawiona ręcznie zostaje.
 */
export function resizeLayout(doc: Drawing, tx: Transaction, layout: Layout, patch: Pick<Partial<Layout>, 'width' | 'height' | 'frame'>): void {
  const next = { ...layout, ...patch };
  const [from, to] = [layout, next].map((l) => paperArea(l.width, l.height, l.frame)) as [Rect, Rect];
  tx.setLayout(next);
  for (const e of [...doc.entitiesOf(layout.id).values()]) if (e.type === 'parts' && e.dock) tx.replace({ ...e, p: dockPoint(next, e.cols) });
  const auto = fitModel(doc, from);
  for (const vp of viewportsOf(doc, layout.id)) {
    const fills = Math.abs(vp.w - from.w) < 0.01 && Math.abs(vp.h - from.h) < 0.01 && Math.abs(vp.p.x - from.x - from.w / 2) < 0.01;
    if (!fills) continue;
    const whole = vp.scale === auto.scale && dist(vp.center, auto.center) < 1e-6 * Math.max(1, Math.abs(auto.center.x), Math.abs(auto.center.y));
    tx.replace({ ...vp, p: v(to.x + to.w / 2, to.y + to.h / 2), w: to.w, h: to.h, ...(whole && fitModel(doc, to)) });
  }
}

export interface TitleInfo { title: string; note: string; author: string; date: string; scale: string; format: string }

/** Ramka i tabelka rysunkowa jako zwykłe obiekty w milimetrach; tak samo na ekranie, w PDF i w DXF. */
export function frameDrafts(width: number, height: number, info: TitleInfo): Draft[] {
  const out: Draft[] = [];
  const look = { layer: '', color: 'fg', linetype: 'CONTINUOUS' };
  const line = (x1: number, y1: number, x2: number, y2: number, weight: number) => out.push({ type: 'line', a: v(x1, y1), b: v(x2, y2), ...look, weight });
  const rect = (x: number, y: number, w: number, h: number, weight: number) => out.push({ type: 'polyline', closed: true, pts: [v(x, y), v(x + w, y), v(x + w, y + h), v(x, y + h)], ...look, weight });
  const text = (s: string, x: number, y: number, h: number, max: number, ha: HAlign = 'left') => {
    if (!s.trim()) return;
    // Za długi tekst maleje do szerokości pola.
    out.push({ type: 'text', p: v(x, y), text: s, h: Math.min(h, max / Math.max(textWidth(s), 0.01)), rot: 0, ha, va: 'base', ...look, weight: h > 3 ? 0.35 : 0.18 });
  };
  const [fx, fy, fw, fh] = [20, 10, width - 30, height - 20];
  rect(fx, fy, fw, fh, 0.7);
  const w = Math.min(180, fw);
  const x = fx + fw - w;
  rect(x, fy, w, TITLE_H, 0.5);
  const [c1, c2] = [x + w * 0.52, x + w * 0.78];
  line(c1, fy, c1, fy + TITLE_H, 0.25);
  line(c2, fy, c2, fy + TITLE_H, 0.25);
  line(c1, fy + TITLE_H / 2, x + w, fy + TITLE_H / 2, 0.25);
  const cell = (label: string, value: string, cx: number, cy: number, max: number) => { text(label, cx + 2, cy + 8, 1.8, max - 4); text(value, cx + 2, cy + 2.5, 3.5, max - 4); };
  text('Tytuł', x + 2, fy + TITLE_H - 4, 1.8, w * 0.5);
  text(info.title, x + 2, fy + 9.5, 5, w * 0.52 - 4);
  text(info.note, x + 2, fy + 2.5, 2.5, w * 0.52 - 4);
  cell('Autor', info.author, c1, fy + TITLE_H / 2, w * 0.26);
  cell('Data', info.date, c1, fy, w * 0.26);
  cell('Skala', info.scale, c2, fy + TITLE_H / 2, w * 0.22);
  cell('Format', info.format, c2, fy, w * 0.22);
  return out;
}

/** Ramka arkusza z aktualną skalą i numerem kartki; pusta, gdy arkusz jej nie ma. */
export function layoutFrame(doc: Drawing, layout: Layout): Draft[] {
  if (!layout.frame) return [];
  const list = doc.layoutList;
  const scale = mainScale(doc, layout.id);
  return frameDrafts(layout.width, layout.height, {
    title: layout.title, author: layout.author, date: layout.date,
    note: list.length > 1 ? `${layout.name} (${list.findIndex((l) => l.id === layout.id) + 1}/${list.length})` : '',
    scale: scale === null ? '' : scaleLabel(scale), format: paperName(layout.width, layout.height),
  });
}
