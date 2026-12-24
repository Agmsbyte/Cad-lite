import { linked } from './dimLinks';
import { linkedLeader } from './leaderLinks';
import { bulgeOf } from '../geometry/curves';
import { type Vec, DEG, polar, v } from '../geometry/vec';
import type { Drawing } from './document';
import { settled } from './blockEdit';
import { outlineAt } from './hatch';
import { addLayout, viewportDraft, viewportsOf } from './layout';
import { DEFAULT_LAYER, DEFAULT_SETTINGS, type Draft, type Layer, MODEL } from './types';

const layer = (name: string, color: string, weight: number, linetype = 'CONTINUOUS'): Layer => ({ ...DEFAULT_LAYER, name, color, weight, linetype });

/** Warstwy na start każdego nowego rysunku. */
export const STARTER_LAYERS: readonly Layer[] = [
  DEFAULT_LAYER,
  layer('Kontur', 'fg', 0.5),
  layer('Osie', '#c2342b', 0.18, 'CENTER'),
  layer('Wymiary', '#2a63b0', 0.18),
  layer('Kreskowanie', '#8a5a34', 0.13),
  layer('Opis', 'fg', 0.25),
];

export function emptyDrawing(doc: Drawing): void {
  doc.load({ entities: [], blocks: [], layers: STARTER_LAYERS, settings: { ...DEFAULT_SETTINGS, currentLayer: 'Kontur' } });
}

/** Kołnierz z sześcioma otworami: widok i przekrój. Pokazuje większość typów obiektów. */
export function sampleDrawing(doc: Drawing): void {
  emptyDrawing(doc);
  const S = 175; // początek przekroju na osi X
  doc.transact('Przykład', (tx) => {
    const on = (name: string, ...list: Draft[]) => list.map((d) => tx.add({ layer: name, ...d }));
    const line = (x1: number, y1: number, x2: number, y2: number): Draft => ({ type: 'line', a: v(x1, y1), b: v(x2, y2) });
    const circle = (c: Vec, r: number): Draft => ({ type: 'circle', c, r });

    // Otwór jako blok: okrąg i znak osi.
    tx.setBlock({
      name: 'Otwor_14', base: v(0, 0), entities: [
        { id: doc.newId(), type: 'circle', c: v(0, 0), r: 7, layer: '0', color: null, linetype: null, weight: null },
        { id: doc.newId(), type: 'line', a: v(-10, 0), b: v(10, 0), layer: 'Osie', color: null, linetype: 'CONTINUOUS', weight: null },
      ],
    });

    // Widok z przodu
    const o = v(0, 0);
    on('Kontur', circle(o, 80), circle(o, 45), circle(o, 25));
    on('Osie', circle(o, 60), line(-88, 0, 88, 0), line(0, -88, 0, 88));
    for (let i = 0; i < 6; i++) on('Kontur', { type: 'insert', block: 'Otwor_14', p: polar(o, (30 + 60 * i) * DEG, 60), sx: 1, sy: 1, rot: (120 + 60 * i) * DEG });

    // Przekrój A–A: dwie symetryczne połówki
    const edges: Draft[] = [];
    for (const s of [1, -1]) {
      const at = (x: number, y: number) => v(S + x, y * s);
      edges.push(
        { type: 'polyline', closed: true, pts: [at(0, 25), at(0, 80), at(20, 80), { ...at(20, 50), bulge: bulgeOf((s * Math.PI) / 2) }, at(25, 45), at(50, 45), at(50, 25)] },
        { type: 'line', a: at(0, 53), b: at(20, 53) }, { type: 'line', a: at(0, 67), b: at(20, 67) },
      );
    }
    edges.push(line(S, -25, S, 25), line(S + 50, -25, S + 50, 25));
    const outline = on('Kontur', ...edges);
    for (const p of [v(S + 10, 74), v(S + 10, 40), v(S + 10, -40), v(S + 10, -74)]) {
      const r = outlineAt(outline, doc, p);
      if (r) on('Kreskowanie', { type: 'hatch', loops: r.loops, assoc: r.ids, pattern: 'ANSI31', scale: 1, angle: 0 });
    }
    on('Osie', line(S - 8, 0, S + 58, 0), line(S - 5, 60, S + 25, 60), line(S - 5, -60, S + 25, -60));

    // Wymiary
    const lin = (a: Vec, b: Vec, at: Vec, angle: number, text?: string): Draft => ({ type: 'dim', kind: 'linear', a, b, at, angle, ...(text && { text }) });
    const up = Math.PI / 2;
    const dims = on('Wymiary',
      lin(v(S, 80), v(S + 20, 80), v(S, 92), 0),
      lin(v(S, -80), v(S + 50, -45), v(S, -94), 0),
      lin(v(S, -25), v(S, 25), v(S - 16, 0), up, 'Ø<>'),
      lin(v(S + 50, -45), v(S + 50, 45), v(S + 66, 0), up, 'Ø<>'),
      lin(v(S + 20, -80), v(S + 20, 80), v(S + 80, 0), up, 'Ø<>'),
      { type: 'dim', kind: 'radius', a: v(S + 25, 50), b: polar(v(S + 25, 50), 225 * DEG, 5), at: polar(v(S + 25, 50), 45 * DEG, 14) },
      { type: 'dim', kind: 'angular', c: o, a: polar(o, 30 * DEG, 60), b: polar(o, 90 * DEG, 60), at: polar(o, 60 * DEG, 94) },
      { type: 'dim', kind: 'diameter', a: polar(o, 210 * DEG, 60), b: polar(polar(o, 210 * DEG, 60), 215 * DEG, 7), at: polar(polar(o, 210 * DEG, 60), 215 * DEG, 48), text: '6×<>' },
      { type: 'dim', kind: 'diameter', a: o, b: polar(o, 120 * DEG, 60), at: polar(o, 120 * DEG, 98) },
    );
    for (const d of dims) if (d.type === 'dim') { const next = linked(doc, d, MODEL); if (next !== d) tx.replace(next); }

    // Opisy
    on('Wymiary', { type: 'leader', tips: [polar(o, -48 * DEG, 45)], at: v(66, -98), text: 'Piasta toczona' });
    for (const e of doc.entitiesOf(MODEL).values()) if (e.type === 'leader') { const next = linkedLeader(doc, e, MODEL); if (next !== e) tx.replace(next); }
    const text = (s: string, x: number, y: number, h: number, ha: 'left' | 'center' = 'center'): Draft => ({ type: 'text', p: v(x, y), text: s, h, rot: 0, ha, va: 'base' });
    on('Opis', text('A', -6, 92, 7), text('A', -6, -99, 7), text('A–A', S + 25, 108, 7), text('Ostre krawędzie stępić 0,5×45°\nMateriał: stal S235JR', -88, -118, 3.5, 'left'));
    on('Kontur', line(0, 90, 0, 101), line(0, -90, 0, -101));

    // Arkusz: całość w 1:2 i powiększony szczegół bez wymiarów w 2:1
    const sheet = addLayout(doc, tx, { title: 'Kołnierz', author: '', date: '' });
    const [whole] = viewportsOf(doc, sheet.id);
    tx.replace({ ...whole!, p: v(145, 175), w: 240, h: 200, scale: 2, center: v(78, 0) });
    tx.add({ ...viewportDraft({ x: 285, y: 95, w: 110, h: 90 }, { scale: 0.5, center: v(S + 24, 50) }), hidden: ['Wymiary'], border: true, layer: 'Opis' }, sheet.id);
    tx.add({ type: 'text', p: v(285, 190), text: 'Szczegół zaokrąglenia, skala 2:1', h: 3.5, rot: 0, ha: 'left', va: 'base', layer: 'Opis' }, sheet.id);
  });
  doc.load({ ...settled(doc), layers: [...doc.layers.values()], settings: doc.modelSettings });
}
