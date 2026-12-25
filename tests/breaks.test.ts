import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { COMMANDS } from '../src/commands';
import { holdHole } from '../src/commands/holes';
import { GAP, breakMap, tearing } from '../src/document/breaks';
import { dimLabel, dimValue } from '../src/document/dimension';
import { Drawing } from '../src/document/document';
import { addLayout } from '../src/document/layout';
import { fixedPoints } from '../src/document/points';
import type { DimEnt, Draft, HatchEnt, LeaderEnt, SolidEnt, ViewEnt } from '../src/document/types';
import { viewsOf } from '../src/document/viewSet';
import { arc, curveBox, lengthOf, seg, signedArea, pathCurves } from '../src/geometry/curves';
import { I3 } from '../src/geometry/mat3d';
import { v } from '../src/geometry/vec';
import { CommandManager, Selection } from '../src/interaction/command';
import { gripsOf } from '../src/interaction/grips';
import { View } from '../src/interaction/view';
import { ViewUpdater } from '../src/interaction/viewUpdater';
import { writeDxf } from '../src/io/dxfWrite';
import { parse, save, snapshot } from '../src/io/native';
import { runJob } from '../src/kernel/ops';
import type { Job, JobResult } from '../src/kernel/protocol';

let oc: OpenCascadeInstance;
beforeAll(async () => { oc = await loadForNode(); }, 30000);

describe('przekształcenie z przerwaniami', () => {
  it('zsuwa obie części o tyle samo i daje się odwrócić', () => {
    const m = breakMap([{ axis: 'x', a: 40, b: 140 }]);
    const half = (100 - GAP) / 2;
    expect(m.tear(v(0, 7))).toEqual(v(half, 7)); expect(m.tear(v(40, 0)).x).toBeCloseTo(40 + half, 9);
    expect(m.tear(v(140, 0)).x).toBeCloseTo(40 + half + GAP, 9); expect(m.tear(v(200, 0)).x).toBeCloseTo(200 - half, 9);
    for (const x of [-30, 10, 40, 90, 140, 260]) expect(m.mend(m.tear(v(x, 3))).x).toBeCloseTo(x, 9);
    expect(m.hides(v(90, 0))).toBe(true); expect(m.hides(v(39, 0))).toBe(false);
  });

  it('dwa przerwania na jednej osi i jedno w poprzek', () => {
    const m = breakMap([{ axis: 'x', a: -150, b: -50 }, { axis: 'x', a: 50, b: 150 }, { axis: 'y', a: 20, b: 60 }]);
    expect(m.tear(v(-200, 0)).x).toBeCloseTo(-100 - GAP, 9); expect(m.tear(v(0, 0)).x).toBeCloseTo(0, 9); expect(m.tear(v(200, 100)).x).toBeCloseTo(100 + GAP, 9);
    expect(m.tear(v(0, 100)).y - m.tear(v(0, 0)).y).toBeCloseTo(60 + GAP, 9);
  });

  it('krzywe i pola są ucięte na fali, a w przerwie niczego nie ma', () => {
    const m = breakMap([{ axis: 'x', a: 40, b: 140 }]); const half = (100 - GAP) / 2;
    const box = [seg(v(0, 0), v(200, 0)), seg(v(200, 0), v(200, 30)), seg(v(200, 30), v(0, 30)), seg(v(0, 30), v(0, 0)), arc(v(40, 15), 10, 0, 2 * Math.PI)];
    const t = tearing(m, box, 'wave'); const curves = t.curves(box);
    expect(t.edges).toHaveLength(2);
    // Obrys kończy się dokładnie na linii, środek okręgu tylko do fali.
    const long = curves.filter((c) => c.t === 'seg' && c.a.y === 0 && c.b.y === 0).map((c) => Math.round(lengthOf(c) * 1e6) / 1e6).sort((a, b) => a - b);
    expect(long).toEqual([40, 60]);
    const arcs = curves.filter((c) => c.t === 'arc'); expect(arcs).toHaveLength(1); expect(curveBox(arcs[0]!).maxX).toBeLessThan(42 + half); expect(lengthOf(arcs[0]!)).toBeGreaterThan(25);
    for (const c of curves) { const b = curveBox(c); expect(b.maxX < 42 + half || b.minX > 40 + half + GAP - 2).toBe(true); }
    const area = (l: { pts: readonly { x: number; y: number }[] }[]) => l.reduce((s, p) => s + Math.abs(signedArea(pathCurves({ ...p, closed: true }))), 0);
    const loops = t.loops([{ closed: true, pts: [v(0, 0), v(200, 0), v(200, 30), v(0, 30)] }]);
    expect(loops).toHaveLength(2); expect(area(loops)).toBeCloseTo(100 * 30, 1);
  });

  it('łamana linia z zygzakiem tnie prosto i wystaje za obrys', () => {
    const m = breakMap([{ axis: 'x', a: 40, b: 140 }]);
    const box = [seg(v(0, 0), v(200, 0)), seg(v(200, 30), v(0, 30)), seg(v(0, 13), v(200, 13))];
    const t = tearing(m, box, 'zigzag'); const curves = t.curves(box);
    expect(curves.filter((c) => c.t === 'seg').map((c) => Math.round(lengthOf(c) * 1e6) / 1e6).sort((a, b) => a - b)).toEqual([40, 40, 40, 60, 60, 60]);
    const b = t.edges[0]!.map((c) => curveBox(c)).reduce((x, y) => ({ minX: Math.min(x.minX, y.minX), maxX: Math.max(x.maxX, y.maxX), minY: Math.min(x.minY, y.minY), maxY: Math.max(x.maxY, y.maxY) }));
    expect(b.minY).toBeLessThan(-1); expect(b.maxY).toBeGreaterThan(31);
  });
});

let doc: Drawing; let sel: Selection; let cad: CommandManager; let log: string[]; let updater: ViewUpdater;
const solve = (job: Job) => ({ done: (async (): Promise<JobResult> => runJob(oc, job))(), cancel: () => {} });
const type = (...rows: string[]) => rows.forEach((r) => cad.submit(r));
const settle = async () => { for (let i = 0; i < 40 && cad.active; i++) await new Promise((r) => setTimeout(r, 5)); await updater.ready(); };
const page = () => doc.layoutList[0]!.id;
const look = (l: string) => viewsOf(doc, page()).find((e) => e.look === l && !e.section && !e.detail)!;
const dims = () => [...doc.entitiesOf(page()).values()].filter((e): e is DimEnt => e.type === 'dim');
const solid = () => [...doc.entitiesOf(0).values()].find((e): e is SolidEnt => e.type === 'solid')!;
/** Belka długości len, 40 × 20, z otworem Ø10 na wylot 30 mm od prawego końca. */
const beam = (len: number) => runJob(oc, { op: 'hole', a: { brep: runJob(oc, { op: 'box', w: len, d: 40, h: 20 }).shapes![0]!.brep!, m: I3 }, spec: { d: 10, depth: null }, spots: [{ p: { x: len - 30, y: 20, z: 0 }, dir: { x: 0, y: 0, z: -1 } }] }).shapes![0]!;
const width = (l: string) => { const b = doc.views.lines(look(l)).body; return b.maxX - b.minX; };

beforeEach(async () => {
  doc = new Drawing(); sel = new Selection(doc); log = [];
  const view = new View(); view.width = 1200; view.height = 800; view.center = v(210, 150); view.scale = 2;
  doc.onNotice((m) => log.push(m));
  updater = new ViewUpdater(doc, solve, (m) => log.push(m));
  cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: () => {}, changed: () => {}, solve }, COMMANDS);
  holdHole(null);
  doc.transact('t', (tx) => tx.add({ type: 'solid', shape: beam(500), m: I3 }));
  const l = doc.transact('a', (tx) => addLayout(doc, tx, {}, false)); doc.activate(l.id);
  // Skala 1:2; belka ma na papierze 250 mm: x od 75 do 325.
  type('RZUTY', 'S', '2', 'P', '200,220', 'G', '200,150', ''); await updater.ready();
});
/** Przerywa rzut z góry od 100 do 400 mm: na papierze od 125 do 275. */
const tear = async (...extra: string[]) => { sel.replace([look('top').id]); type('PRZERWIJ', ...extra, '125,150', '275,150'); await settle(); };

describe('ucinanie krawędzi', () => {
  it('żadna część nie ginie, gdziekolwiek wypadnie przerwanie', () => {
    // Prostokąt i trapez o okrągłych wymiarach: długość widocznych linii musi się zgadzać dla każdego położenia.
    for (const style of ['wave', 'zigzag'] as const) for (const len of [100, 120, 250, 333]) for (const top of [30, 45]) for (let a = 5; a < len - 20; a += 5) for (const b of [a + 10, (a + len) / 2, len - 5]) {
      if (b - a < 5) continue;
      const m = breakMap([{ axis: 'x', a, b }]);
      const y = (x: number) => 30 + ((top - 30) * x) / len;
      const box = [seg(v(0, 0), v(len, 0)), seg(v(len, 0), v(len, top)), seg(v(len, top), v(0, 30)), seg(v(0, 30), v(0, 0))];
      const got = tearing(m, box, style).curves(box).reduce((n, c) => n + lengthOf(c), 0);
      const slant = Math.hypot(len, top - 30) / len;
      expect(got, `${style} ${len}×${top}, ${a}–${b}`).toBeCloseTo((len - (b - a)) * (1 + slant) + 30 + y(len), 5);
    }
  });
});

describe('ucinanie w szczególnych położeniach', () => {
  const box = (w: number, h: number) => [seg(v(0, 0), v(w, 0)), seg(v(w, 0), v(w, h)), seg(v(w, h), v(0, h)), seg(v(0, h), v(0, 0))];
  it('okrąg styczny do brzegu przerwania też jest ucięty', () => {
    const t = tearing(breakMap([{ axis: 'x', a: 70, b: 95 }]), box(170, 110), 'zigzag');
    const cut = t.curves([arc(v(100, 55), 30, 1, 2 * Math.PI)]);
    expect(cut.reduce((n, c) => n + lengthOf(c), 0)).toBeCloseTo(60 * (Math.PI - Math.acos(5 / 30)) , 6);
  });
  it('fala nie wychodzi poza krawędź leżącą tuż obok', () => {
    const t = tearing(breakMap([{ axis: 'y', a: 5, b: 20 }]), box(285, 20.6), 'wave');
    expect(t.curves([seg(v(0, 20.6), v(285, 20.6))]).reduce((n, c) => n + lengthOf(c), 0)).toBeCloseTo(285, 6);
  });
});

describe('PRZERWIJ', () => {
  it('chowa środek, zsuwa końce i rysuje dwie cienkie linie przerwania', async () => {
    expect(width('top')).toBeCloseTo(250, 6);
    await tear();
    expect(look('top').breaks).toEqual([{ axis: 'x', a: expect.closeTo(100, 6), b: expect.closeTo(400, 6) }]);
    expect(width('top')).toBeCloseTo(100 + GAP, 6);
    const drafts = doc.views.drafts(look('top'));
    const waves = drafts.filter((d) => d.type === 'polyline' && d.weight === 0.18 && d.pts.length > 10);
    expect(waves).toHaveLength(2);
    // Otwór na prawym końcu nadal jest cały.
    expect(doc.views.lines(look('top')).visible.some((c) => c.t === 'arc' && Math.abs(c.r - 2.5) < 1e-6 && Math.abs(c.c.x - (200 + GAP / 2 + 35)) < 1e-6)).toBe(true);
    expect(log.at(-1)).toContain('300');
  });

  it('rzuty stojące w jednej osi przerywa razem, a na życzenie tylko wskazany', async () => {
    await tear();
    expect(width('front')).toBeCloseTo(100 + GAP, 6); expect(look('front').breaks).toHaveLength(1); expect(log.at(-1)).toContain('przodu');
    doc.undo();
    expect(width('front')).toBeCloseTo(250, 6); expect(look('top').breaks).toBeUndefined();
    await tear('T');
    expect(width('front')).toBeCloseTo(250, 6); expect(width('top')).toBeCloseTo(100 + GAP, 6);
  });

  it('oś przechodzi przez przerwę bez przerywania', async () => {
    const shaft = runJob(oc, { op: 'cylinder', r: 20, h: 500 }).shapes![0]!;
    doc.transact('s', (tx) => tx.replace({ ...solid(), shape: shaft, m: [0, 0, -1, 0, 1, 0, 1, 0, 0, 0, 20, 10] })); await updater.ready();
    await tear();
    const axis = doc.views.lines(look('top')).axes.filter((c) => c.t === 'seg' && Math.abs(c.a.y - c.b.y) < 1e-9);
    expect(axis).toHaveLength(1); expect(lengthOf(axis[0]!)).toBeCloseTo(100 + GAP + 6, 6);
  });

  it('drugie przerwanie dokłada się, a zachodzące łączy się z pierwszym', async () => {
    await tear();
    const b = doc.views.lines(look('top')).body;
    // Prawa część zaczyna się 400 mm od końca belki; od 420 do 445.
    sel.replace([look('top').id]); type('PRZERWIJ', `${b.maxX - 40},150`, `${b.maxX - 27.5},150`); await settle();
    expect(look('top').breaks).toHaveLength(2);
    const at = (x: number) => doc.views.map(look('top')).toPaper(v(x, 20)).x;
    type('PRZERWIJ', `${at(300 + 105)},150`, `${at(430)},150`); await settle();
    expect(look('top').breaks!.map((x) => [Math.round(x.a), Math.round(x.b)])).toEqual([[100, 400], [405, 445]]);
  });

  it('w pionie, usuwanie i odmowy', async () => {
    sel.replace([look('top').id]); type('PRZERWIJ', 'K', '200,146', '200,154'); await settle();
    expect(look('top').breaks).toEqual([{ axis: 'y', a: expect.closeTo(12, 6), b: expect.closeTo(28, 6) }]);
    type('PRZERWIJ', 'U'); expect(look('top').breaks).toBeUndefined(); expect('breaks' in look('top')).toBe(false);
    type('PRZERWIJ', '60,150', '200,150'); expect(log.at(-1)).toContain('Po obu stronach'); cad.cancel();
    type('PRZERWIJ', '200,150', '202,150'); expect(log.at(-1)).toContain('za krótki'); cad.cancel();
    sel.clear(); type('RZUTY', 'I', '350,60', ''); await updater.ready();
    sel.replace([look('iso').id]); type('PRZERWIJ'); expect(cad.active).not.toBeNull(); cad.cancel();
  });
});

describe('wymiary na przerwanym rzucie', () => {
  it('przez przerwanie pokazują prawdziwą długość', async () => {
    await tear();
    const b = doc.views.lines(look('top')).body;
    type('DLI', `${b.minX},${b.minY}`, `${b.maxX},${b.minY}`, '200,125');
    type('DLI', `${b.maxX - 15},150`, `${b.maxX},${b.minY}`, '230,125');
    expect(dims().map((d) => Math.round(dimValue(d) * 1e6) / 1e6)).toEqual([500, 30]);
    expect(dims()[1]!.skip).toBeUndefined(); expect(dimLabel(dims()[0]!, doc.settings)).toBe('500');
    type('DAL', `${b.minX},${b.minY}`, `${b.maxX},${b.maxY}`, '200,190');
    expect(dimValue(dims()[2]!)).toBeCloseTo(Math.hypot(500, 40), 6);
  });

  it('wymiar sprzed przerwania zsuwa się z rzutem i nie zmienia wartości; cofnięcie i usunięcie oddają go', async () => {
    type('DLI', '75,140', '325,140', '200,120'); type('DLI', '75,140', '310,150', '200,130');
    const before = JSON.stringify(snapshot(doc)); const old = dims();
    await tear();
    expect(dims().map((d) => Math.round(dimValue(d) * 1e6) / 1e6)).toEqual([500, 470]);
    expect(dims()[0]!.b.x - dims()[0]!.a.x).toBeCloseTo(100 + GAP, 6); expect(dims()[0]!.links).toEqual(old[0]!.links);
    doc.undo(); expect(JSON.stringify(snapshot(doc))).toBe(before);
    await tear(); sel.replace([look('top').id]); type('PRZERWIJ', 'U');
    expect(dims()[0]!.skip).toBeUndefined(); expect(dims()[0]!.b.x).toBeCloseTo(325, 6); expect(dims()[0]!.at.y).toBeCloseTo(120, 6);
  });

  it('dłuższa belka: wymiar rośnie, a przerwanie zostaje', async () => {
    await tear();
    const b = doc.views.lines(look('top')).body;
    type('DLI', `${b.minX},${b.minY}`, `${b.maxX},${b.minY}`, '200,125');
    doc.transact('s', (tx) => tx.replace({ ...solid(), shape: beam(620) })); await updater.ready();
    expect(dimValue(dims()[0]!)).toBeCloseTo(620, 6); expect(width('top')).toBeCloseTo(160 + GAP, 6);
    // Krótsza niż przerwanie: nie ma już czego chować.
    doc.transact('s', (tx) => tx.replace({ ...solid(), shape: beam(300) })); await updater.ready();
    expect(width('top')).toBeCloseTo(150, 6); expect(dimValue(dims()[0]!)).toBeCloseTo(300, 6);
  });

  it('przeciągnięty koniec wymiaru i zmiana skali', async () => {
    await tear();
    const b = doc.views.lines(look('top')).body;
    type('DLI', `${b.minX},${b.minY}`, `${b.maxX},${b.minY}`, '200,125');
    doc.transact('g', (tx) => tx.replace({ ...dims()[0]!, b: v(b.maxX - 15, 150) }));
    expect(dimValue(dims()[0]!)).toBeCloseTo(470, 6);
    doc.transact('s', (tx) => tx.replace({ ...look('top'), scale: 1 })); await updater.ready();
    expect(dimValue(dims()[0]!)).toBeCloseTo(470, 6); expect(width('top')).toBeCloseTo(200 + GAP, 6);
  });

  it('ucięte końce kresek nie przyciągają, prawdziwe końce i środki tak', async () => {
    await tear();
    const m = doc.views.map(look('top'));
    const pts = fixedPoints(look('top'), doc.contextOf(page())).map((h) => m.toPlane(h.p));
    expect(pts.some((p) => Math.abs(p.x) < 1e-6 && Math.abs(p.y) < 1e-6)).toBe(true); expect(pts.some((p) => Math.abs(p.x - 470) < 1e-6 && Math.abs(p.y - 20) < 1e-6)).toBe(true);
    expect(pts.some((p) => p.x > 99 && p.x < 401)).toBe(false);
  });

  it('DXF niesie prawdziwą wartość jako tekst', async () => {
    await tear();
    const b = doc.views.lines(look('top')).body;
    type('DLI', `${b.minX},${b.minY}`, `${b.maxX},${b.minY}`, '200,125');
    const rows = writeDxf(doc).split(/\r?\n/); const i = rows.lastIndexOf('AcDbDimension');
    expect(rows.slice(i, i + 40).some((r, k, l) => r.trim() === '1' && l[k + 1] === '500')).toBe(true);
  });
});

describe('reszta narzędzi na przerwanym rzucie', () => {
  it('otwór wskazany za przerwaniem trafia we właściwe miejsce, a opis do niego', async () => {
    await tear();
    const m = doc.views.map(look('top')); const p = m.toPaper(v(450, 10));
    holdHole({ d: 6, depth: null }); type('OTWOR', `${p.x},${p.y}`, ''); await settle();
    expect(solid().shape.features!.at(-1)!.at).toMatchObject({ x: expect.closeTo(450, 6), y: expect.closeTo(10, 6) });
    type('OPISOTWORU', `${p.x},${p.y}`, '260,120', '');
    const n = [...doc.entitiesOf(page()).values()].find((e): e is LeaderEnt => e.type === 'leader')!;
    expect(n.text).toBe('Ø6'); expect(Math.hypot(n.tips[0]!.x - p.x, n.tips[0]!.y - p.y)).toBeCloseTo(1.5, 6);
    // Przesunięcie o odległość od punktu po drugiej stronie przerwania.
    const o = m.toPaper(v(0, 0)); type('PRZESUNOTWOR', `${p.x},${p.y}`, 'O', `${o.x},${o.y}`, '440;12'); await settle();
    expect(solid().shape.features!.at(-1)!.at).toMatchObject({ x: expect.closeTo(440, 6), y: expect.closeTo(12, 6) });
    const q = m.toPaper(v(440, 12)); const now = [...doc.entitiesOf(page()).values()].find((e): e is LeaderEnt => e.type === 'leader')!;
    expect(Math.hypot(now.tips[0]!.x - q.x, now.tips[0]!.y - q.y)).toBeCloseTo(1.5, 6);
  });

  it('przekrój wzdłuż przejmuje przerwanie i stoi w osi, a kreskowanie omija przerwę', async () => {
    await tear();
    const m = doc.views.map(look('top')); const p = m.toPaper(v(470, 20));
    sel.replace([look('top').id]); type('PRZEKROJ', `${p.x},${p.y}`, 'H', '200,80'); await settle();
    const s = viewsOf(doc, page()).find((e) => e.section)!;
    // Patrzymy od strony położenia przekroju, więc kierunek osi jest odwrócony.
    const flip = s.section!.right.x < 0;
    expect(s.breaks).toEqual([{ axis: 'x', a: expect.closeTo(flip ? -400 : 100, 6), b: expect.closeTo(flip ? -100 : 400, 6) }]); expect(s.section!.through.y).toBeCloseTo(20, 6);
    const [a, b] = [doc.views.lines(look('top')).body, doc.views.lines(s).body];
    expect(b.minX).toBeCloseTo(a.minX, 6); expect(b.maxX).toBeCloseTo(a.maxX, 6);
    const hatch = doc.views.drafts(s).filter((d): d is Draft & HatchEnt => d.type === 'hatch');
    const mid = 200; expect(hatch.flatMap((h) => h.loops).every((l) => l.pts.every((q) => Math.abs(q.x - mid) > GAP / 2 - 1.3))).toBe(true);
    const area = hatch.flatMap((h) => h.loops).reduce((n, l) => n + Math.abs(signedArea(pathCurves(l))), 0);
    expect(area).toBeCloseTo((200 - 10) * 20 / 4, 0);
  });

  it('szczegół za przerwaniem pokazuje to, co wskazano, a kółko stoi na swoim miejscu', async () => {
    await tear();
    const p = doc.views.map(look('top')).toPaper(v(470, 20));
    type('SZCZEGOL', `${p.x},${p.y}`, '5', '350,80'); await settle();
    const d = viewsOf(doc, page()).find((e) => e.detail)!;
    expect(d.o).toMatchObject({ x: expect.closeTo(470, 6), y: expect.closeTo(20, 6) });
    expect(doc.views.lines(look('top')).marks.some((c) => c.t === 'arc' && Math.abs(c.c.x - p.x) < 1e-6 && Math.abs(c.r - 5) < 1e-6)).toBe(true);
  });

  it('rzut wstawiony później w tej samej osi przejmuje przerwanie', async () => {
    await tear('T');
    type('RZUTY', 'D', '200,60', ''); await updater.ready();
    expect(look('bottom').breaks).toEqual(look('top').breaks); expect(width('bottom')).toBeCloseTo(width('top'), 6);
    type('RZUTY', 'L', '380,150', ''); await updater.ready();
    expect(look('left').breaks).toBeUndefined();
  });

  it('mówi o wymiarach i opisach, które wskazują schowane miejsce', async () => {
    holdHole({ d: 6, depth: null }); type('OTWOR', '200,150', ''); await settle();
    type('DLI', '75,140', '200,150', '150,120'); type('OPISOTWORU', '200,150', '230,120', '');
    await tear();
    expect(log.at(-1)).toContain('schowane miejsce: 2'); expect(dimValue(dims()[0]!)).toBeCloseTo(250, 6);
  });

  it('kąt między krawędziami po dwóch stronach przerwania', async () => {
    const shape = runJob(oc, { op: 'extrude', profiles: [{ outer: { closed: true, pts: [v(0, 0), v(500, 0), v(480, 40), v(40, 40)] }, holes: [] }], height: 20 }).shapes![0]!;
    doc.transact('s', (tx) => tx.replace({ ...solid(), shape })); await updater.ready();
    const lines = () => { const m = doc.views.map(look('top')); return [m.toPaper(v(20, 20)), m.toPaper(v(490, 20))]; };
    const angle = 180 - 45 - (Math.atan2(40, 20) * 180) / Math.PI;
    const draw = () => { type('DAN'); for (const q of lines()) cad.answer({ t: 'pick', e: look('top'), p: q }); type('200,260'); };
    draw(); const [d] = dims(); expect(dimValue(d!)).toBeCloseTo(angle, 6);
    await tear();
    expect(dimValue(dims()[0]!)).toBeCloseTo(angle, 6);
    draw(); expect(dimValue(dims()[1]!)).toBeCloseTo(angle, 6);
    expect(dims()[0]!.links).toBeDefined();
    // Zmienione pochylenie prawej krawędzi zmienia kąt, a nie tylko miejsce wymiaru.
    const other = runJob(oc, { op: 'extrude', profiles: [{ outer: { closed: true, pts: [v(0, 0), v(500, 0), v(470, 40), v(40, 40)] }, holes: [] }], height: 20 }).shapes![0]!;
    doc.transact('s', (tx) => tx.replace({ ...solid(), shape: other })); await updater.ready();
    expect(dimValue(dims()[0]!)).toBeCloseTo(180 - 45 - (Math.atan2(40, 30) * 180) / Math.PI, 6);
  });

  it('kąt skośnej krawędzi, która biegnie przez przerwanie', async () => {
    const wedge = (h: number) => runJob(oc, { op: 'extrude', profiles: [{ outer: { closed: true, pts: [v(0, 0), v(500, 0), v(500, 10 + h), v(0, 10)] }, holes: [] }], height: 20 }).shapes![0]!;
    const real = (h: number) => (Math.atan2(h, 500) * 180) / Math.PI;
    doc.transact('s', (tx) => tx.replace({ ...solid(), shape: wedge(60) })); await updater.ready();
    const m = () => doc.views.map(look('top'));
    // Pionowa lewa krawędź i skośna górna mają wspólny narożnik; ramię sięga aż za przerwanie.
    const corner = (x: number) => { type('DAN'); for (const q of [v(0, 5), v(x, 10 + (60 * x) / 500)]) cad.answer({ t: 'pick', e: look('top'), p: m().toPaper(q) }); const c = m().toPaper(v(0, 10)); type(`${c.x + 12},${c.y - 8}`); };
    corner(50); expect(dimValue(dims()[0]!)).toBeCloseTo(90 + real(60), 6);
    const before = JSON.stringify(dims()[0]);
    await tear();
    expect(dimValue(dims()[0]!)).toBeCloseTo(90 + real(60), 6);
    corner(50); corner(450); expect(dims().map((d) => dimValue(d))).toEqual(Array(3).fill(expect.closeTo(90 + real(60), 6)));
    expect(dims().every((d) => d.links)).toBe(true);
    doc.transact('s', (tx) => tx.replace({ ...solid(), shape: wedge(90) })); await updater.ready();
    expect(dims().map((d) => dimValue(d))).toEqual(Array(3).fill(expect.closeTo(90 + real(90), 6)));
    doc.undo(); await updater.ready(); doc.undo(); doc.undo(); doc.undo(); await updater.ready();
    expect(JSON.stringify(dims()[0])).toBe(before);
  });

  it('kąt bez powiązania też zachowuje wartość', async () => {
    type('DLI', '75,140', '325,160', '150,120');
    const c = v(200, 300);
    doc.transact('d', (tx) => tx.add({ type: 'dim', kind: 'angular', c, a: v(120, 150), b: v(290, 150), at: v(200, 240) }));
    const free = () => dims().find((d) => d.kind === 'angular')!;
    const value = dimValue(free());
    expect(free().links).toBeUndefined();
    await tear();
    expect(dimValue(free())).toBeCloseTo(value, 6);
  });

  it('uchwyt przesuwa brzeg przerwania', async () => {
    await tear('T');
    const g = gripsOf(look('top'), 1, doc.settings, doc).slice(1);
    expect(g).toHaveLength(2);
    const next = g[1]!.move(v(g[1]!.p.x + 10, 0)) as ViewEnt;
    expect(next.breaks![0]).toMatchObject({ a: expect.closeTo(100, 6), b: expect.closeTo(420, 6) });
  });

  it('własny plik', async () => {
    await tear();
    const b = doc.views.lines(look('top')).body;
    type('DLI', `${b.minX},${b.minY}`, `${b.maxX},${b.minY}`, '200,125');
    const text = save(doc); expect(JSON.parse(text).version).toBe(12);
    const next = new Drawing(); next.load(parse(text)); expect(save(next)).toBe(text);
    expect(dimValue([...next.entitiesOf(page()).values()].find((e): e is DimEnt => e.type === 'dim')!)).toBeCloseTo(500, 6);
    for (const bad of [5, [{ axis: 'z', a: 1, b: 2 }], [{ axis: 'x', a: 5, b: 1 }], [{ axis: 'x', a: 'a', b: 2 }]]) {
      const raw = JSON.parse(text); const e = raw.layouts[0].entities.find((x: ViewEnt) => x.type === 'view' && x.look === 'top'); e.breaks = bad;
      expect([JSON.stringify(bad), parse(JSON.stringify(raw)).layouts[0]!.entities.some((x) => x.type === 'view' && x.look === 'top')]).toEqual([JSON.stringify(bad), false]);
    }
  });
});
