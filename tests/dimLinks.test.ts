import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { COMMANDS } from '../src/commands';
import { dimLabel } from '../src/document/dimension';
import { Drawing } from '../src/document/document';
import { addLayout } from '../src/document/layout';
import { sampleDrawing } from '../src/document/sample';
import type { DimEnt, Draft, Entity, EntityId, SolidEnt, ViewEnt } from '../src/document/types';
import { viewsOf } from '../src/document/viewSet';
import { bulgeOf } from '../src/geometry/curves';
import { transform } from '../src/document/entity';
import { rotation, scaling, translation } from '../src/geometry/mat';
import { I3, shift3 } from '../src/geometry/mat3d';
import { type Vec, v } from '../src/geometry/vec';
import { CommandManager, Selection } from '../src/interaction/command';
import { View } from '../src/interaction/view';
import { ViewUpdater } from '../src/interaction/viewUpdater';
import { parse, save, snapshot } from '../src/io/native';
import { runJob } from '../src/kernel/ops';
import type { Job, JobResult } from '../src/kernel/protocol';

let oc: OpenCascadeInstance;
beforeAll(async () => { oc = await loadForNode(); }, 30000);

let doc: Drawing;
let sel: Selection;
let cad: CommandManager;
let log: string[];
let updater: ViewUpdater;
const solve = (job: Job) => ({ done: (async (): Promise<JobResult> => runJob(oc, job))(), cancel: () => {} });
const type = (...rows: string[]) => rows.forEach((r) => cad.submit(r));
const add = (...d: Draft[]): Entity[] => doc.transact('t', (tx) => tx.addMany(d));
const set = (e: Entity) => doc.transact('zmiana', (tx) => tx.replace(e));
const dims = () => [...doc.entities.values()].filter((e): e is DimEnt => e.type === 'dim').sort((a, b) => a.id - b.id);
const label = (d = dims()[0]!) => dimLabel(d, doc.settings);
const line = (x1: number, y1: number, x2: number, y2: number): Draft => ({ type: 'line', a: v(x1, y1), b: v(x2, y2) });
const rect = (x: number, y: number, w: number, h: number): Draft => ({ type: 'polyline', closed: true, pts: [v(x, y), v(x + w, y), v(x + w, y + h), v(x, y + h)] });
const pick = (e: Entity, p: Vec) => cad.answer({ t: 'pick', e, p });
const near = (p: Vec, x: number, y: number) => { expect(p.x).toBeCloseTo(x); expect(p.y).toBeCloseTo(y); };
const state = () => JSON.stringify(snapshot(doc));
const move = (dx: number, dy: number, ...ids: EntityId[]) => { sel.replace(ids); type('M', '0,0', `${dx},${dy}`); sel.clear(); };

beforeEach(() => {
  doc = new Drawing();
  sel = new Selection(doc);
  log = [];
  const view = new View();
  view.width = 1000; view.height = 700; view.center = v(210, 148); view.scale = 2;
  doc.onNotice((m) => log.push(m));
  updater = new ViewUpdater(doc, solve, (m) => log.push(m));
  cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: () => {}, changed: () => {}, solve }, COMMANDS);
});

describe('wymiary w modelu', () => {
  it('liniowy podąża za bokiem prostokąta, odstęp linii zostaje, jedno undo cofa oba', () => {
    const [r] = add(rect(0, 0, 100, 50));
    type('DLI', '0,0', '100,0', '50,-12');
    expect(dims()[0]!.links).toEqual({ a: r!.id, b: r!.id });
    const before = state();
    set({ ...(r as Extract<Entity, { type: 'polyline' }>), pts: [v(0, -5), v(140, -5), v(140, 50), v(0, 50)] });
    expect(label()).toBe('140');
    near(dims()[0]!.at, 70, -17);
    doc.undo();
    expect(state()).toBe(before);
    doc.redo();
    expect(label()).toBe('140');
  });
  it('przesunięcie samego obiektu, razem z wymiarem i samego wymiaru', () => {
    const [r] = add(rect(0, 0, 100, 50));
    type('DLI', '0,0', '100,0', '50,-12');
    const d = dims()[0]!.id;
    move(10, 20, r!.id);
    near(dims()[0]!.a, 10, 20); near(dims()[0]!.at, 60, 8);
    move(5, 5, r!.id, d);
    near(dims()[0]!.a, 15, 25); near(dims()[0]!.at, 65, 13);
    expect(dims()[0]!.links).toEqual({ a: r!.id, b: r!.id });
    move(0, 300, d);
    expect(dims()[0]!.links).toBeUndefined();
    move(50, 0, r!.id);
    near(dims()[0]!.a, 15, 325);
  });
  it('przesunięcie linii wymiarowej i zmiana tekstu nie zrywają powiązania', () => {
    const [r] = add(rect(0, 0, 100, 50));
    type('DLI', '0,0', '100,0', '50,-12');
    set({ ...dims()[0]!, at: v(50, -30), text: '<> mm' });
    move(1, 0, r!.id);
    near(dims()[0]!.at, 51, -30);
    expect(label()).toBe('100 mm');
  });
  it('dwa różne obiekty: każdy punkt chodzi za swoim', () => {
    const [p, q] = add({ type: 'circle', c: v(0, 0), r: 5 }, { type: 'circle', c: v(80, 0), r: 5 });
    type('DLI', '0,0', '80,0', '40,20');
    move(0, 10, p!.id);
    move(20, 0, q!.id);
    expect(label()).toBe('100');
    near(dims()[0]!.a, 0, 10); near(dims()[0]!.b, 100, 0);
  });
  it('dopasowany, promień, średnica i kąt', () => {
    const [l, c, m] = add(line(0, 0, 30, 40), { type: 'circle', c: v(100, 0), r: 10 }, line(0, 0, 50, 0));
    type('DAL', '0,0', '30,40', '0,40');
    type('DDI'); pick(c!, v(110, 0)); type('130,20');
    type('DAN'); pick(l!, v(15, 20)); pick(m!, v(25, 0)); type('30,15');
    set({ ...(l as Extract<Entity, { type: 'line' }>), b: v(0, 80) });
    set({ ...(c as Extract<Entity, { type: 'circle' }>), c: v(100, 50), r: 25 });
    expect(dims().map((d) => label(d))).toEqual(['80', 'Ø50', '90°']);
    const round = dims()[1]!;
    near(round.a, 100, 50);
    // Tekst zostaje tak samo daleko od okręgu jak wcześniej.
    expect(Math.hypot(round.at.x - 100, round.at.y - 50) - 25).toBeCloseTo(Math.hypot(30, 20) - 10);
  });
  it('zaokrąglenie narożnika polilinii zachowuje wymiar szerokości, a usunięcie obiektu zrywa powiązanie', () => {
    const [r] = add(rect(0, 0, 100, 50));
    type('DLI', '0,50', '100,50', '50,65');
    const k = bulgeOf(Math.PI / 2);
    set({ ...(r as Extract<Entity, { type: 'polyline' }>), pts: [v(0, 0), v(100, 0), { ...v(100, 40), bulge: k }, v(90, 50), v(0, 50)] });
    expect(label()).toBe('100');
    expect(dims()[0]!.links).toEqual({ a: r!.id, b: r!.id });
    sel.replace([r!.id]);
    type('E');
    expect(dims()[0]!.links).toBeUndefined();
    expect(label()).toBe('100');
    expect(log.at(-1)).toMatch(/Wymiar stracił powiązanie/);
    doc.undo();
    expect(dims()[0]!.links).toBeDefined();
  });
  it('rozbicie prostokąta przepina wymiar na nowe linie', () => {
    const [r] = add(rect(0, 0, 100, 50));
    type('DLI', '0,0', '100,0', '50,-12');
    sel.replace([r!.id]);
    type('X');
    const links = dims()[0]!.links!;
    expect(doc.entities.get(links.a!)!.type).toBe('line');
    expect(doc.entities.has(links.b!)).toBe(true);
  });
  it('uchwyt: punkt przeciągnięty na inny obiekt wiąże się z nim', () => {
    const [r, l] = add(rect(0, 0, 100, 50), line(200, 0, 200, 50));
    type('DLI', '0,0', '100,0', '50,-12');
    set({ ...dims()[0]!, b: v(200, 0) });
    expect(dims()[0]!.links).toEqual({ a: r!.id, b: l!.id });
    set({ ...dims()[0]!, b: v(170, 3) });
    expect(dims()[0]!.links).toEqual({ a: r!.id });
    move(-10, 0, r!.id);
    expect(label()).toBe('180');
  });
});

describe('kopie, bloki i plik', () => {
  it('kopia z obiektem ma własne powiązanie, a kopia samego wymiaru żadnego', () => {
    const [r] = add(rect(0, 0, 100, 50));
    type('DLI', '0,0', '100,0', '50,-12');
    sel.replace([r!.id, dims()[0]!.id]);
    type('CO', '0,0', '0,200', '');
    sel.replace([dims()[0]!.id]);
    type('CO', '0,0', '0,400', '');
    const [, copy, alone] = dims();
    expect(copy!.links!.a).not.toBe(r!.id);
    expect(doc.entities.has(copy!.links!.a!)).toBe(true);
    expect(alone!.links).toBeUndefined();
  });
  it('w bloku: edycja w miejscu przelicza wymiar, a zmiana definicji przesuwa wymiar obok', () => {
    const [r] = add(rect(0, 0, 100, 50));
    type('DLI', '0,0', '100,0', '50,-12');
    type('B', 'Płyta');
    sel.replace([r!.id, dims()[0]!.id]);
    type('', '0,0');
    type('DLI', '0,50', '100,50', '50,70');
    const outside = () => dims().at(-1)!;
    expect(doc.entities.get(outside().links!.a!)!.type).toBe('insert');
    sel.replace([[...doc.entities.values()].find((e) => e.type === 'insert')!.id]);
    type('BEDIT');
    const p = [...doc.entities.values()].filter((e) => e.type === 'polyline').at(-1) as Extract<Entity, { type: 'polyline' }>;
    set({ ...p, pts: [v(0, 0), v(160, 0), v(160, 50), v(0, 50)] });
    type('BCLOSE', 'Z');
    const inside = doc.blocks.get('Płyta')!.entities.find((e): e is DimEnt => e.type === 'dim')!;
    expect(dimLabel(inside, doc.settings)).toBe('160');
    expect(doc.blocks.get('Płyta')!.entities.some((e) => e.id === inside.links!.a)).toBe(true);
    expect(label(outside())).toBe('160');
  });
  it('powiązania są w pliku, a komenda POWIAZ dodaje je wymiarom bez nich', () => {
    add(rect(0, 0, 100, 50), { type: 'dim', kind: 'linear', a: v(0, 0), b: v(100, 0), at: v(50, -10), angle: 0 }, { type: 'dim', kind: 'linear', a: v(7, 7), b: v(9, 9), at: v(50, -10), angle: 0 });
    sel.replace(dims().map((d) => d.id));
    type('POWIAZ');
    expect(dims().map((d) => !!d.links)).toEqual([true, false]);
    expect(log.at(-1)).toMatch(/1/);
    const again = new Drawing();
    again.load(parse(save(doc)));
    expect(snapshot(again)).toEqual(snapshot(doc));
    const raw = JSON.parse(save(doc)) as { entities: { links?: unknown }[] };
    raw.entities.find((e) => e.links)!.links = { a: 'x' };
    expect(parse(JSON.stringify(raw)).entities).toHaveLength(2);
  });
  it('rysunek przykładowy ma wymiary powiązane', () => {
    sampleDrawing(doc);
    const all = dims();
    expect(all.filter((d) => d.links).length).toBeGreaterThan(all.length / 2);
  });
});

describe('odporność', () => {
  it('losowe zmiany nie zostawiają powiązań z nieistniejącymi obiektami, a undo wraca co do bajta', () => {
    let seed = 7;
    const r = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    add(rect(0, 0, 100, 60), line(120, 0, 160, 40), line(120, 0, 180, 0), { type: 'circle', c: v(50, 30), r: 12 }, { type: 'arc', c: v(200, 50), r: 20, a0: 0, a1: 2 }, { type: 'ellipse', c: v(20, 100), major: v(15, 5), ratio: 0.5, t0: 0, t1: 2 * Math.PI });
    const at = (kind: DimEnt['kind'], a: Vec, b: Vec, p: Vec, c?: Vec): Draft => ({ type: 'dim', kind, a, b, at: p, ...(kind === 'linear' && { angle: 0 }), ...(c && { c }) });
    add(at('linear', v(0, 0), v(100, 0), v(50, -9)), at('aligned', v(100, 60), v(120, 0), v(130, 40)), at('radius', v(50, 30), v(62, 30), v(80, 40)), at('diameter', v(200, 50), v(220, 50), v(240, 60)), at('angular', v(160, 40), v(180, 0), v(150, 10), v(120, 0)), at('linear', v(50, 30), v(20, 100), v(30, 120)));
    sel.replace(dims().map((d) => d.id));
    type('POWIAZ');
    expect(dims().every((d) => d.links)).toBe(true);
    const states = [state()];
    for (let k = 0; k < 200; k++) {
      const list = [...doc.entities.values()];
      const e = list[r(list.length)]!;
      const op = r(8);
      const at = doc.revision;
      doc.transact(`k${k}`, (tx) => {
        if (op < 5) tx.replace(transform(e, op === 0 ? rotation(r(6), v(r(200), r(60))) : op === 1 ? scaling(0.5 + r(10) / 8, undefined, v(r(200), 0)) : translation(v(r(40) - 20, r(40) - 20))));
        else if (op === 5 && e.type === 'polyline' && e.pts.length > 3) tx.replace({ ...e, pts: e.pts.slice(1) });
        else if (op === 6) tx.add(line(r(200), r(60), r(200), r(60)));
        else if (list.length > 8) tx.erase(e.id);
      });
      for (const d of dims()) { for (const id of Object.values(d.links ?? {})) expect(doc.entities.has(id)).toBe(true); for (const p of [d.a, d.b, d.at]) expect(Number.isFinite(p.x + p.y)).toBe(true); }
      if (doc.revision !== at) states.push(state());
    }
    for (let i = states.length - 1; i >= 0; i--) { expect(state()).toBe(states[i]); if (i) doc.undo(); }
  });
});

describe('wymiary na rzutach', () => {
  const box = (w: number, d: number, h: number) => runJob(oc, { op: 'box', w, d, h }).shapes![0]!;
  /** Płyta w × 50 × 20 z otworem w x. */
  const plate = (w: number, x: number, r = 10) => runJob(oc, { op: 'extrude', height: 20, profiles: [{ outer: { closed: true, pts: [v(0, 0), v(w, 0), v(w, 50), v(0, 50)] }, holes: r ? [{ closed: true, pts: [{ x: x + r, y: 25, bulge: 1 }, { x: x - r, y: 25, bulge: 1 }] }] : [] }] }).shapes![0]!;
  const solid = () => [...doc.entitiesOf(0).values()].find((e): e is SolidEnt => e.type === 'solid')!;
  const top = () => viewsOf(doc, doc.layoutList[0]!.id)[0]!;
  const sheet = () => doc.activate(doc.layoutList[0]!.id);
  const change = async (shape: SolidEnt['shape'], m = I3) => { doc.activate(0); set({ ...solid(), shape, m }); sheet(); await updater.ready(); };
  /** Widok z góry w skali 1:1; lewy dolny róg płyty 100 × 50 leży w 150,75, a otwór w 180,100. */
  beforeEach(async () => {
    add({ type: 'solid', shape: plate(100, 30), m: I3 });
    const l = doc.transact('a', (tx) => addLayout(doc, tx, {}, false));
    doc.activate(l.id);
    type('RZUTY', 'S', '1', 'G', '200,100', '');
    await updater.ready();
    type('DLI', '150,75', '250,75', '200,60');
    type('DLI', '150,125', '180,100', '165,140');
    type('DDI'); pick(top(), v(190, 100)); type('200,110');
    expect(dims().map((d) => label(d))).toEqual(['100', '30', 'Ø20']);
    expect(dims().every((d) => Object.values(d.links!).every((id) => id === top().id))).toBe(true);
  });
  it('wydłużenie płyty, przesunięcie i powiększenie otworu; cofnięcie wraca co do bajta', async () => {
    const before = JSON.stringify(dims());
    await change(plate(130, 30));
    expect(dims().map((d) => label(d))).toEqual(['130', '30', 'Ø20']);
    expect(doc.undo()).toBe('zmiana');
    sheet();
    expect(JSON.stringify(dims())).toBe(before);
    await change(plate(100, 55, 14));
    expect(dims().map((d) => label(d))).toEqual(['100', '55', 'Ø28']);
    doc.undo();
    sheet();
    expect(JSON.stringify(dims())).toBe(before);
    doc.redo();
    sheet();
    expect(dims().map((d) => label(d))).toEqual(['100', '55', 'Ø28']);
  });
  it('przesunięcie bryły o własną szerokość nie zamienia rogów miejscami', async () => {
    await change(plate(100, 30), shift3(100, 0, 0));
    expect(dims().map((d) => label(d))).toEqual(['100', '30', 'Ø20']);
    near(dims()[0]!.a, 250, 75);
    near(dims()[0]!.at, 300, 60);
  });
  it('zaokrąglony narożnik nie skraca wymiaru całkowitego', async () => {
    const s = plate(100, 30);
    const corner = s.edges.filter((e) => e.length === 6 && Math.abs(e[2]! - e[5]!) > 1 && e[0]! > 99);
    await change(runJob(oc, { op: 'fillet', a: { brep: s.brep!, m: I3 }, edges: corner, size: 8 }).shapes![0]!);
    expect(label(dims()[0]!)).toBe('100');
  });
  it('usunięty otwór: wymiary zostają z komunikatem, a po cofnięciu znów podążają', async () => {
    await change(plate(100, 30, 0));
    expect(dims().map((d) => label(d))).toEqual(['100', '30', 'Ø20']);
    expect(log.some((m) => /punktu/.test(m))).toBe(true);
    doc.undo();
    sheet();
    await change(plate(100, 60));
    expect(dims().map((d) => label(d))).toEqual(['100', '60', 'Ø20']);
  });
  it('przesunięcie i zmiana skali rzutu zabierają wymiary, a wartość zostaje', () => {
    move(20, -10, top().id);
    near(dims()[0]!.a, 170, 65);
    near(dims()[0]!.at, 220, 50);
    const before = state();
    set({ ...top(), scale: 2 } as ViewEnt);
    expect(dims().map((d) => label(d))).toEqual(['100', '30', 'Ø20']);
    expect(dims()[0]!.b.x - dims()[0]!.a.x).toBeCloseTo(50);
    doc.undo();
    expect(state()).toBe(before);
  });
  it('zmiana przy zamkniętym arkuszu i zapis przed otwarciem też przenoszą wymiary', async () => {
    doc.activate(0);
    set({ ...solid(), shape: plate(130, 30) });
    // Kopia robocza powstaje, zanim ktokolwiek zajrzy na arkusz.
    const text = save(doc);
    const again = new Drawing();
    const u = new ViewUpdater(again, solve, () => {});
    again.load(parse(text));
    again.activate(again.layoutList[0]!.id);
    await u.ready();
    const moved = [...again.entities.values()].filter((e): e is DimEnt => e.type === 'dim').sort((a, b) => a.id - b.id);
    expect(moved.map((d) => dimLabel(d, again.settings))).toEqual(['130', '30', 'Ø20']);
  });
  it('bryła zastąpiona zupełnie inną nie psuje rysunku', async () => {
    await change(box(3, 4, 5), shift3(-400, 900, 0));
    expect(dims()).toHaveLength(3);
    for (const d of dims()) for (const p of [d.a, d.b, d.at]) expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
  });
});
