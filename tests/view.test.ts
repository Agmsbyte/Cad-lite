import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { COMMANDS } from '../src/commands';
import { dimLabel } from '../src/document/dimension';
import { Drawing } from '../src/document/document';
import { addLayout, layoutFrame, mainScale, paperArea, scaleLabel } from '../src/document/layout';
import type { DimEnt, Draft, Entity, Shape, SolidEnt, ViewEnt } from '../src/document/types';
import { addViewSheet, viewsOf } from '../src/document/viewSet';
import { lengthOf } from '../src/geometry/curves';
import { I3, shift3 } from '../src/geometry/mat3d';
import { v } from '../src/geometry/vec';
import { CommandManager, Selection } from '../src/interaction/command';
import { View } from '../src/interaction/view';
import { findSnap } from '../src/interaction/snap';
import { ViewUpdater } from '../src/interaction/viewUpdater';
import { readDxf } from '../src/io/dxfRead';
import { writeDxf } from '../src/io/dxfWrite';
import { parse, save, snapshot } from '../src/io/native';
import { sheetPage } from '../src/io/plot';
import { runJob } from '../src/kernel/ops';
import type { Job, JobResult } from '../src/kernel/protocol';

let oc: OpenCascadeInstance;
let plate: Shape;
beforeAll(async () => {
  oc = await loadForNode();
  // Płyta 100 × 50 × 20 z otworem Ø20 w punkcie 30,25.
  plate = runJob(oc, { op: 'extrude', height: 20, profiles: [{ outer: { closed: true, pts: [v(0, 0), v(100, 0), v(100, 50), v(0, 50)] }, holes: [{ closed: true, pts: [{ x: 40, y: 25, bulge: 1 }, { x: 20, y: 25, bulge: 1 }] }] }] }).shapes![0]!;
}, 30000);

let doc: Drawing;
let sel: Selection;
let cad: CommandManager;
let log: string[];
let jobs: Job[];
let broken: boolean;
let updater: ViewUpdater;
const solve = (job: Job) => ({ done: (async (): Promise<JobResult> => { jobs.push(job); if (broken) throw new Error('brak silnika'); return runJob(oc, job); })(), cancel: () => {} });
const type = (...rows: string[]) => rows.forEach((r) => cad.submit(r));
const solid = (m = I3): Draft => ({ type: 'solid', shape: plate, m });
const add = (...d: Draft[]): Entity[] => doc.transact('t', (tx) => tx.addMany(d));
const theSolid = () => [...doc.entitiesOf(0).values()].find((e): e is SolidEnt => e.type === 'solid')!;
const sheet = () => { const l = doc.transact('r', (tx) => addViewSheet(doc, tx, {}, null))!; doc.activate(l.id); return l; };
const by = (look: ViewEnt['look']) => viewsOf(doc, doc.active).find((e) => e.look === look)!;
const lines = (look: ViewEnt['look']) => doc.views.lines(by(look));
const box = (look: ViewEnt['look']) => doc.boxOf(by(look).id)!;
const dims = () => [...doc.entities.values()].filter((e): e is DimEnt => e.type === 'dim');

beforeEach(() => {
  doc = new Drawing();
  sel = new Selection(doc);
  log = []; jobs = []; broken = false;
  const view = new View();
  view.width = 1000; view.height = 700; view.center = v(210, 148); view.scale = 2;
  updater = new ViewUpdater(doc, solve, (m) => log.push(m));
  cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: (a) => log.push(`ui:${a}`), changed: () => {}, solve }, COMMANDS);
});

describe('komplet rzutów', () => {
  it('układ europejski: góra pod przodem, lewa po prawej, wszystko w jednej skali i w ramce', async () => {
    add(solid());
    const l = sheet();
    await updater.ready();
    const [f, t, s, iso] = (['front', 'top', 'left', 'iso'] as const).map(by) as [ViewEnt, ViewEnt, ViewEnt, ViewEnt];
    expect(t.p.x).toBeCloseTo(f.p.x);
    expect(s.p.y).toBeCloseTo(f.p.y);
    expect(t.p.y).toBeLessThan(f.p.y);
    expect(s.p.x).toBeGreaterThan(f.p.x);
    expect([f.scale, t.scale, s.scale]).toEqual([1, 1, 1].map(() => f.scale));
    expect(mainScale(doc, l.id)).toBe(f.scale);
    expect(iso).toMatchObject({ hidden: false, axes: false });
    const a = paperArea(l.width, l.height, l.frame);
    const boxes = (['front', 'top', 'left', 'iso'] as const).map(box);
    for (const b of boxes) expect(b.minX > a.x && b.maxX < a.x + a.w && b.minY > a.y && b.maxY < a.y + a.h).toBe(true);
    boxes.forEach((b, i) => boxes.slice(i + 1).forEach((c) => expect(b.maxX < c.minX || c.maxX < b.minX || b.maxY < c.minY || c.maxY < b.minY).toBe(true)));
  });
  it('linie: zarys, otwór kreskowany, osie wystające 3 mm i okrąg w skali', async () => {
    add(solid());
    sheet();
    await updater.ready();
    const k = 1 / by('front').scale;
    expect(lines('front').hidden).toHaveLength(2);
    expect(lengthOf(lines('front').axes[0]!)).toBeCloseTo(20 * k + 6);
    expect(lines('top').visible.find((c) => c.t === 'arc')).toMatchObject({ r: 10 * k });
    const d = doc.views.drafts(by('front'));
    expect(d.filter((x) => x.linetype === 'HIDDEN')).toHaveLength(2);
    expect(d.filter((x) => x.linetype === 'CENTER')).toHaveLength(1);
    const one = by('front');
    doc.transact('u', (tx) => tx.replace({ ...one, hidden: false, axes: false }));
    expect(doc.views.drafts(by('front'))).toHaveLength(4);
  });
  it('małe i ogromne bryły, metry i cienki pręt też mieszczą się na kartce', async () => {
    for (const [w, d, h, units] of [[2, 1, 0.5, 'mm'], [40, 12, 9, 'm'], [3000, 5, 5, 'mm'], [5, 5, 3000, 'mm'], [10, 4000, 10, 'mm']] as const) {
      doc = new Drawing();
      updater = new ViewUpdater(doc, solve, (m) => log.push(m));
      doc.transact('j', (tx) => { tx.set({ units }); tx.add({ type: 'solid', shape: runJob(oc, { op: 'box', w, d, h }).shapes![0]!, m: shift3(1e4, -2e4, 7) }); });
      const l = sheet();
      await updater.ready();
      const a = paperArea(l.width, l.height, l.frame);
      for (const e of viewsOf(doc, l.id)) { const b = doc.boxOf(e.id)!; expect(b.minX > a.x && b.maxX < a.x + a.w && b.minY > a.y && b.maxY < a.y + a.h, `${w}×${d}×${h} ${e.look} ${JSON.stringify(b)}`).toBe(true); }
    }
  });
  it('model bez brył nie zakłada arkusza', () => {
    add({ type: 'line', a: v(0, 0), b: v(1, 1) });
    expect(doc.transact('r', (tx) => addViewSheet(doc, tx, {}, null))).toBeNull();
    expect(doc.layouts.size).toBe(0);
  });
});

describe('rzut podąża za bryłą', () => {
  it('zmiana przelicza linie, a cofnięcie przywraca stare bez silnika i bez dodatkowych kroków', async () => {
    add(solid());
    const l = sheet();
    await updater.ready();
    const before = JSON.stringify(lines('front'));
    doc.activate(0);
    const wide = runJob(oc, { op: 'box', w: 100, d: 50, h: 35 }).shapes![0]!;
    doc.transact('zmiana', (tx) => tx.replace({ ...theSolid(), shape: wide }));
    doc.activate(l.id);
    // Do czasu przeliczenia widać poprzednie linie.
    expect(JSON.stringify(lines('front'))).toBe(before);
    await updater.ready();
    const k = 1 / by('front').scale;
    expect(box('front').maxY - box('front').minY).toBeCloseTo(35 * k);
    expect(lines('front').hidden).toHaveLength(0);
    const count = jobs.length;
    expect(doc.undo()).toBe('zmiana');
    doc.activate(l.id);
    expect(JSON.stringify(lines('front'))).toBe(before);
    await updater.ready();
    expect(jobs).toHaveLength(count);
  });
  it('liczy tylko otwarty arkusz i nie powtarza gotowych', async () => {
    add(solid());
    const l = sheet();
    await updater.ready();
    expect(jobs).toHaveLength(4);
    doc.activate(0);
    doc.transact('ruch', (tx) => tx.replace({ ...theSolid(), m: shift3(0, 0, 5) }));
    await new Promise((r) => setTimeout(r, 5));
    expect(jobs).toHaveLength(4);
    doc.activate(l.id);
    await updater.ready([l.id]);
    expect(jobs).toHaveLength(8);
    doc.transact('kopia', (tx) => tx.add({ ...by('front'), p: v(50, 50) } as Draft));
    await updater.ready();
    expect(jobs).toHaveLength(8);
  });
  it('ukryta warstwa i usunięta bryła znikają z rzutu', async () => {
    const [a] = add(solid(), solid(shift3(200, 0, 0)));
    sheet();
    await updater.ready();
    const w = box('front').maxX - box('front').minX;
    doc.activate(0);
    doc.transact('e', (tx) => tx.erase(a!.id));
    doc.activate(doc.layoutList[0]!.id);
    await updater.ready();
    expect((box('front').maxX - box('front').minX) / w).toBeCloseTo(1 / 3);
    doc.transact('w', (tx) => tx.setLayer({ ...doc.layers.get('0')!, name: 'X' }));
    doc.transact('e', (tx) => tx.erase([...doc.entitiesOf(0).keys()][0]!));
    await updater.ready();
    expect(doc.views.drafts(by('front'))).toMatchObject([{ type: 'text' }]);
  });
  it('awaria silnika: jeden komunikat, bez pętli, a ponowna próba działa', async () => {
    add(solid());
    broken = true;
    sheet();
    await updater.ready();
    expect(jobs).toHaveLength(4);
    expect(log.filter((m) => m.includes('brak silnika'))).toHaveLength(4);
    expect(doc.views.drafts(by('front'))[0]).toMatchObject({ type: 'text' });
    broken = false;
    updater.retry();
    await updater.ready();
    expect(lines('front').visible).toHaveLength(4);
  });
  it('siatka bez dokładnego kształtu jest pomijana i policzona', async () => {
    const { brep: _, ...mesh } = plate;
    add(solid(), { type: 'solid', shape: mesh, m: shift3(500, 0, 0) });
    sheet();
    await updater.ready();
    expect(doc.views.skipped(by('front'))).toBe(1);
    expect(lines('front').visible).toHaveLength(4);
  });
});

describe('komenda i wymiary', () => {
  it('w modelu zleca nowy arkusz, a na arkuszu wstawia rzuty wyrównane z istniejącymi', async () => {
    add(solid());
    type('RZUTY');
    expect(log).toContain('ui:views');
    const l = doc.transact('a', (tx) => addLayout(doc, tx, {}, false));
    doc.activate(l.id);
    type('RZUTY', 'S', '2', '150,200', 'G', '153,120', 'L', '260,196', '');
    expect(cad.active).toBeNull();
    const [f, t, s] = viewsOf(doc, l.id);
    expect([f!.look, t!.look, s!.look]).toEqual(['front', 'top', 'left']);
    expect(t!.p).toEqual({ x: 150, y: 120 });
    expect(s!.p).toEqual({ x: 260, y: 200 });
    expect(f!.scale).toBe(2);
    type('RZUTY');
    expect(cad.ask!.keywords!.some((k) => k.key === 'K')).toBe(false);
    cad.cancel();
    expect(viewsOf(doc, l.id)).toHaveLength(3);
  });
  it('wymiary na rzucie pokazują wielkość bryły, a nie milimetry papieru', async () => {
    add(solid());
    const l = doc.transact('a', (tx) => addLayout(doc, tx, {}, false));
    doc.activate(l.id);
    type('RZUTY', 'S', '2', '150,200', 'G', '150,120', '');
    await updater.ready();
    // Przód w skali 1:2: od 125 do 175 w poziomie, od 195 do 205 w pionie.
    type('DLI', '125,195', '175,195', '150,180');
    type('DDI');
    const top = by('top');
    cad.answer({ t: 'pick', e: top, p: v(140 + 5, 120) });
    type('160,140');
    expect(dims().map((d) => dimLabel(d, doc.settings))).toEqual(['100', 'Ø20']);
    // Przyciąganie łapie środek otworu.
    expect(findSnap(doc, v(140.4, 120.3), 2, { modes: new Set(['cen']) })?.p).toMatchObject({ x: 140, y: 120 });
    type('DLI', '125,195', '300,50');
    expect(cad.active).toBeNull();
    expect(log.at(-1)).toMatch(/tym samym rzucie/);
    expect(dims()).toHaveLength(2);
  });
  it('w metrach mnożnik uwzględnia jednostkę, izometrii nie da się wymiarować, a pusty arkusz to tłumaczy', async () => {
    doc.transact('j', (tx) => tx.set({ units: 'm', decimals: 3 }));
    add({ type: 'solid', shape: runJob(oc, { op: 'box', w: 2, d: 1, h: 0.5 }).shapes![0]!, m: I3 });
    sheet();
    await updater.ready();
    const b = box('front');
    type('DLI', `${b.minX},${b.minY}`, `${b.maxX},${b.minY}`, `${b.minX},${b.minY - 10}`);
    expect(dimLabel(dims()[0]!, doc.settings)).toBe('2');
    const i = by('iso').p;
    type('DLI', `${i.x},${i.y}`, `${i.x + 2},${i.y}`);
    expect(log.at(-1)).toMatch(/izometrii/i);
    const l = doc.transact('a', (tx) => addLayout(doc, tx));
    doc.activate(l.id);
    type('DLI');
    expect(log.at(-1)).toMatch(/zakładce Model/);
  });
  it('kąt między krawędziami rzutu', async () => {
    const wedge = runJob(oc, { op: 'extrude', height: 10, profiles: [{ outer: { closed: true, pts: [v(0, 0), v(60, 0), v(0, 60)] }, holes: [] }] }).shapes![0]!;
    add({ type: 'solid', shape: wedge, m: I3 });
    const l = doc.transact('a', (tx) => addLayout(doc, tx, {}, false));
    doc.activate(l.id);
    type('RZUTY', 'S', '1', 'G', '150,150', '');
    await updater.ready();
    type('DAN');
    cad.answer({ t: 'pick', e: by('top'), p: v(150, 120) });
    cad.answer({ t: 'pick', e: by('top'), p: v(150, 150) });
    type('165,125');
    expect(dimLabel(dims()[0]!, doc.settings)).toBe('45°');
  });
});

describe('edycja, plik i wydruk', () => {
  const ready = async () => { add(solid()); const l = sheet(); await updater.ready(); return l; };
  it('przesunięcie, skala i rozbicie rzutu', async () => {
    await ready();
    const f = by('front');
    const w = box('front').maxX - box('front').minX;
    sel.replace([f.id]);
    type('M', '0,0', '5,7');
    expect(by('front').p).toMatchObject({ x: f.p.x + 5, y: f.p.y + 7 });
    sel.replace([f.id]);
    type('SC', '0,0', 'P', '0.5');
    expect(by('front').scale).toBe(f.scale * 2);
    expect(box('front').maxX - box('front').minX).toBeCloseTo(w / 2);
    sel.replace([f.id]);
    type('X');
    const parts = [...doc.entities.values()].filter((e) => e.type !== 'view');
    expect(parts).toHaveLength(7);
    expect(parts.filter((e) => e.linetype === 'HIDDEN')).toHaveLength(2);
  });
  it('plik niesie linie, więc otwiera się bez silnika; nieaktualne przelicza', async () => {
    await ready();
    const text = save(doc);
    expect(JSON.parse(text)).toMatchObject({ version: 4, projections: { length: 4 } });
    const again = new Drawing();
    const asked: Job[] = [];
    const u = new ViewUpdater(again, (job) => { asked.push(job); return solve(job); }, () => {});
    again.load(parse(text));
    expect(snapshot(again)).toEqual(snapshot(doc));
    again.activate(again.layoutList[0]!.id);
    await u.ready();
    expect(asked).toHaveLength(0);
    const raw = JSON.parse(text) as { projections: [number, { visible: unknown[] }][] };
    (raw.projections[0]![1].visible[0] as { a: { x: unknown } }).a.x = null;
    again.load(parse(JSON.stringify(raw)));
    await u.ready();
    expect(asked).toHaveLength(1);
  });
  it('PDF i DXF mają te same linie co ekran', async () => {
    const l = await ready();
    const page = sheetPage(doc, l);
    expect(page.lines.filter((x) => x.weight === 0.18).length).toBeGreaterThan(5);
    const back = readDxf(writeDxf(doc));
    const paper = back.layouts[0]!.entities;
    const want = (['front', 'top', 'left', 'iso'] as const).reduce((n, k) => n + doc.views.drafts(by(k)).length, 0);
    // Bez żywych rzutów ramka nie znałaby skali, więc wraca jako zwykłe obiekty z wpisaną wartością.
    const frame = layoutFrame(doc, l);
    expect(paper.length).toBe(want + frame.length);
    expect(paper.some((e) => e.type === 'text' && e.text === scaleLabel(by('front').scale))).toBe(true);
    expect(paper.filter((e) => e.type === 'circle')).toHaveLength(1);
    expect(paper.filter((e) => e.linetype === 'HIDDEN').length).toBeGreaterThan(3);
  });
  it('powielony arkusz i kopia rzutu działają dalej, a rzutu nie da się wkleić do modelu ani do bloku', async () => {
    const l = await ready();
    sel.replace([by('front').id]);
    type('B', 'Nic');
    type('', '0,0');
    expect(doc.blocks.get('Nic')?.entities ?? []).toHaveLength(0);
    cad.cancel();
    expect(viewsOf(doc, l.id)).toHaveLength(4);
  });
});
