import { Drawing } from '../src/document/document';
import { sampleDrawing } from '../src/document/sample';
import { PARTS_COLS } from '../src/document/parts';
import { DEFAULT_LAYER, type Draft } from '../src/document/types';
import { TAU, v } from '../src/geometry/vec';
import { addLayout, viewportDraft, viewportsOf } from '../src/document/layout';

/** Rysunek ze wszystkimi typami obiektów, stylami i polskimi znakami. */
export function fullDrawing(): Drawing {
  const d = new Drawing();
  sampleDrawing(d);
  const extra: Draft[] = [
    { type: 'ellipse', c: v(300, 200), major: v(30, 10), ratio: 0.5, t0: 0, t1: TAU },
    { type: 'ellipse', c: v(300, 200), major: v(20, 0), ratio: 0.5, t0: 1, t1: 4 },
    { type: 'point', p: v(5, 200) },
    { type: 'arc', c: v(0, 200), r: 12, a0: 5, a1: 1 },
    { type: 'polyline', closed: false, pts: [{ x: 0, y: 150, bulge: 0.5 }, v(20, 150), { x: 40, y: 160, bulge: -1 }, v(60, 150)] },
    { type: 'text', p: v(10, 220), text: 'Środek „żółć” Ø12 ±0,1 45°', h: 5, rot: 0.3, ha: 'center', va: 'middle', color: '#12ab34', weight: 0.7, linetype: 'DASHED' },
    { type: 'text', p: v(10, 250), text: 'dwa\nwiersze', h: 5, rot: 0, ha: 'right', va: 'top' },
    { type: 'insert', block: 'Otwor_14', p: v(200, 200), sx: 2, sy: -3, rot: 1 },
    { type: 'dim', kind: 'aligned', a: v(0, 150), b: v(30, 190), at: v(0, 190), text: 'około <>' },
    { type: 'parts', p: v(-300, 300), up: false, cols: PARTS_COLS, rows: [['1', 'Płyta „żółta” spawana z żebrami usztywniającymi', '2', 'S355', 'PN-EN 10025', ''], ['2', 'Śruba M12×40', '8', '8.8', '', 'ocynk']] },
    { type: 'leader', tips: [v(-100, 200), v(-90, 195)], at: v(-120, 230), text: 'Otwory „Ø14”\nżółte' },
    { type: 'leader', tips: [v(-100, 250)], at: v(-70, 270), text: 'Beton C25/30', look: 'side', end: 'dot' },
    { type: 'leader', tips: [v(-100, 300)], at: v(-70, 320), text: '12', look: 'circle', size: 2 },
  ];
  d.transact('dodatki', (tx) => {
    tx.addMany(extra);
    tx.addMany(['ANSI32', 'ANSI37', 'NET', 'BRICK', 'DASH', 'SOLID'].map((pattern, i): Draft => ({ type: 'hatch', pattern, scale: 1.5, angle: 0.2 * i, loops: [{ closed: true, pts: [v(i * 30, 300), v(i * 30 + 25, 300), v(i * 30 + 25, 325), v(i * 30, 325)] }] })));
    tx.setLayer({ ...DEFAULT_LAYER, name: 'Ściany nośne', color: '#336699', visible: false, locked: true, print: false, weight: 1 });
  });
  d.transact('arkusz', (tx) => {
    const l = addLayout(d, tx, { title: 'Kołnierz', author: 'Test', date: '2026-01-01', name: 'Kontrola' });
    const [main] = viewportsOf(d, l.id);
    tx.replace({ ...main!, p: v(150, 160), w: 250, h: 190, scale: 2, center: v(75, 0) });
    tx.add({ ...viewportDraft({ x: 300, y: 60, w: 100, h: 80 }, { scale: 0.5, center: v(197, 50) }), hidden: ['Wymiary'], border: true }, l.id);
    tx.add({ type: 'text', p: v(300, 50), text: 'Szczegół, skala 2:1', h: 3.5, rot: 0, ha: 'left', va: 'base', layer: 'Opis' }, l.id);
  });
  return d;
}
