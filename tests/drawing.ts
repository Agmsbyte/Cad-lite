import { Drawing } from '../src/document/document';
import { sampleDrawing } from '../src/document/sample';
import { GEO } from '../src/document/gtol';
import { PARTS_COLS } from '../src/document/parts';
import { DEFAULT_LAYER, type DimTol, type Draft, type GeoKind } from '../src/document/types';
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
    ...([{ t: 'fit', code: 'H7' }, { t: 'fit', code: 'H7', dev: true }, { t: 'fit', code: 'js6', dev: true }, { t: 'sym', v: 0.1 }, { t: 'dev', up: 0.2, low: -0.1 }, { t: 'dev', up: 0, low: -0.05 }, { t: 'lim', up: 0.2, low: -0.1 }] as DimTol[]).flatMap((tol, i): Draft[] => [
      { type: 'dim', kind: 'linear', a: v(-300, 120 - i * 25), b: v(-250, 120 - i * 25), at: v(-275, 130 - i * 25), angle: 0, tol }, { type: 'dim', kind: 'diameter', a: v(-210, 120 - i * 25), b: v(-200, 120 - i * 25), at: v(-190, 125 - i * 25), tol },
    ]),
    ...([Math.PI / 2, Math.PI, 0, -Math.PI / 2] as const).flatMap((n, i): Draft[] => (['cut', 'keep', 'any'] as const).map((kind, k) => ({ type: 'leader', tips: [v(-300 + i * 45, -90 - k * 40)], at: v(-300 + i * 45, -90 - k * 40), text: k ? 'Rz 25' : 'Ra 0,8\nRz 6,3', look: 'finish', finish: { kind, n, ...(k === 1 && { method: 'odlew żeliwny' }) } }))),
    { type: 'leader', tips: [v(-100, -170)], at: v(-100, -170), text: 'Ra 6,3', look: 'finish', finish: { kind: 'cut', n: Math.PI / 2, all: true } }, { type: 'leader', tips: [v(-60, -100)], at: v(-85, -85), text: 'Ra 1,6', look: 'finish', finish: { kind: 'cut', n: Math.PI / 2 } },
    ...(Object.keys(GEO) as GeoKind[]).map((kind, i): Draft => ({ type: 'leader', tips: [v(-300 + (i % 5) * 60, -260 - Math.floor(i / 5) * 30)], at: v(-300 + (i % 5) * 60, -260 - Math.floor(i / 5) * 30), text: i ? '' : '4×', look: 'frame', frame: { rows: [{ kind, value: GEO[kind].dia ? 'Ø0,05Ⓜ' : '0,05', refs: GEO[kind].refs === 'none' ? [] : ['A', 'BⓂ'] }, ...(i === 9 ? [{ kind: 'flat' as const, value: '0,02', refs: [] }] : [])] } })),
    { type: 'leader', tips: [v(0, -260)], at: v(40, -240), text: '', look: 'frame', frame: { n: 0, rows: [{ kind: 'square', value: '0,05', refs: ['A'] }] } }, { type: 'leader', tips: [v(0, -300)], at: v(0, -315), text: 'A', look: 'datum', datum: { n: -Math.PI / 2 } },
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
