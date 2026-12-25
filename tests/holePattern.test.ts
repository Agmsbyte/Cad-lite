import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { COMMANDS } from '../src/commands';
import { chooseHoles } from '../src/commands/holeEdit';
import { holdHole } from '../src/commands/holes';
import { dimValue } from '../src/document/dimension';
import { Drawing } from '../src/document/document';
import { joinFeatures, moveFeature } from '../src/document/features';
import { places, retie, setOf, untie } from '../src/document/holePattern';
import { addLayout } from '../src/document/layout';
import type { DimEnt, Feature, LeaderEnt, SolidEnt } from '../src/document/types';
import { I3, type Mat3D, shift3 } from '../src/geometry/mat3d';
import { v } from '../src/geometry/vec';
import { CommandManager, Selection } from '../src/interaction/command';
import { View } from '../src/interaction/view';
import { ViewUpdater } from '../src/interaction/viewUpdater';
import { parse, save, snapshot } from '../src/io/native';
import { runJob } from '../src/kernel/ops';
import type { HoleSpec, Job, JobResult } from '../src/kernel/protocol';

// ── Same szyki ──────────────────────────────────────────────────────────────

const D = { x: 0, y: 0, z: -1 };
const hole = (id: number, x: number, y: number, more: Partial<Feature> = {}): Feature => ({ kind: 'hole', id, at: { x, y, z: 20 }, dir: D, d: 5, depth: null, ...more });
const grid = (nu: number, nv: number, dx: number, dy: number) => ({ kind: 'grid' as const, u: { x: dx, y: 0, z: 0 }, v: { x: 0, y: dy, z: 0 }, nu, nv });
const ring = (n: number, c: { x: number; y: number }, r: number, sweep = 2 * Math.PI) => ({ kind: 'ring' as const, c: { ...c, z: 20 }, t: { x: 0, y: r, z: 0 }, n, sweep });
const xy = (l: readonly { p: { x: number; y: number } }[]) => l.map((q) => [Math.round(q.p.x * 1e6) / 1e6 + 0, Math.round(q.p.y * 1e6) / 1e6 + 0]);

describe('miejsca szyku', () => {
  it('siatka i okrąg', () => {
    expect(xy(places(hole(1, 10, 10, { pattern: grid(3, 2, 20, 15) })))).toEqual([[10, 10], [30, 10], [50, 10], [10, 25], [30, 25], [50, 25]]);
    expect(xy(places(hole(1, 30, 0, { pattern: ring(4, { x: 0, y: 0 }, 30) })))).toEqual([[30, 0], [0, 30], [-30, 0], [0, -30]]);
    // Niepełny okrąg ma otwór na obu końcach.
    expect(xy(places(hole(1, 30, 0, { pattern: ring(3, { x: 0, y: 0 }, 30, Math.PI) })))).toEqual([[30, 0], [0, 30], [-30, 0]]);
    expect(places(hole(1, 0, 0, { pattern: { ...grid(3, 1, 10, 10), skip: [[1, 0]] } })).map((p) => p.i)).toEqual([0, 2]);
  });

  it('obraca się i skaluje razem z bryłą, także w odbiciu', () => {
    for (const m of [[0, 1, 0, -1, 0, 0, 0, 0, 1, 5, 6, 7], [2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0], [-1, 0, 0, 0, 1, 0, 0, 0, 1, 40, 0, 0]] as unknown as Mat3D[]) for (const pattern of [grid(3, 2, 20, 15), ring(5, { x: 0, y: 0 }, 30, 2)]) {
      const f = hole(1, 30, 0, { pattern });
      const direct = places(f).map((q) => moveFeature({ ...f, at: q.p }, m).at);
      places(moveFeature(f, m)).forEach((q, i) => { for (const k of ['x', 'y', 'z'] as const) expect(q.p[k]).toBeCloseTo(direct[i]![k], 9); });
    }
  });
});

describe('spójność szyku', () => {
  const four = (): Feature[] => [hole(1, 0, 0, { pattern: grid(2, 2, 10, 10) }), hole(2, 10, 0, { copy: { of: 1, i: 1, j: 0 } }), hole(3, 0, 10, { copy: { of: 1, i: 0, j: 1 } }), hole(4, 10, 10, { copy: { of: 1, i: 1, j: 1 } }), hole(9, 50, 50)];
  const by = (l: readonly Feature[], id: number) => l.find((f) => f.id === id)!;

  it('zna swoje otwory', () => {
    expect(setOf(four(), 3)?.members.map((f) => f.id)).toEqual([1, 2, 3, 4]); expect(setOf(four(), 1)?.source.id).toBe(1); expect(setOf(four(), 9)).toBeNull();
    // Kopia bez swojego otworu źródłowego jest zwykłym otworem.
    expect(setOf(four().slice(1), 3)).toBeNull();
  });

  it('przesunięty cały zostaje szykiem, a pojedyncza kopia z niego wychodzi', () => {
    const d = { x: 3, y: 4, z: 0 };
    expect(retie(four(), [1, 2, 3, 4], d)).toEqual(four());
    const one = retie(four(), [2], d);
    expect(by(one, 2).copy).toBeUndefined(); expect(by(one, 1).pattern).toMatchObject({ skip: [[1, 0]] }); expect(by(one, 3).copy).toBeDefined();
    const head = retie(four(), [1], d);
    expect(head.some((f) => f.copy || f.pattern)).toBe(false);
    const c = retie([hole(1, 30, 0, { pattern: ring(2, { x: 0, y: 0 }, 30) }), hole(2, -30, 0, { copy: { of: 1, i: 1, j: 0 } })], [1, 2], d);
    expect(by(c, 1).pattern).toMatchObject({ c: { x: 3, y: 4 } });
  });

  it('usunięta kopia zostawia puste miejsce, a usunięty otwór źródłowy rozłącza szyk', () => {
    const l = untie(four(), [4]);
    expect(by(l, 1).pattern).toMatchObject({ skip: [[1, 1]] });
    expect(untie(four(), [1]).filter((f) => f.id !== 1).some((f) => f.copy)).toBe(false);
  });

  it('połączone bryły nie mylą swoich szyków', () => {
    const l = joinFeatures([four(), four()]);
    expect(new Set(l.map((f) => f.id)).size).toBe(10);
    const second = l.slice(5); expect(second.slice(1, 4).every((f) => f.copy!.of === second[0]!.id)).toBe(true);
    expect(l.slice(0, 5)).toEqual(four());
  });
});

// ── Polecenie ───────────────────────────────────────────────────────────────

let oc: OpenCascadeInstance;
beforeAll(async () => { oc = await loadForNode(); }, 30000);
let doc: Drawing; let sel: Selection; let cad: CommandManager; let log: string[]; let updater: ViewUpdater;
const solve = (job: Job) => ({ done: (async (): Promise<JobResult> => runJob(oc, job))(), cancel: () => {} });
const type = (...rows: string[]) => rows.forEach((r) => cad.submit(r));
const settle = async () => { for (let i = 0; i < 80 && cad.active; i++) await new Promise((r) => setTimeout(r, 5)); await updater.ready(); };
const solid = () => [...doc.entitiesOf(0).values()].find((e): e is SolidEnt => e.type === 'solid')!;
const features = () => solid().shape.features ?? [];
const at = (f: Feature) => [Math.round(f.at.x * 1e4) / 1e4, Math.round(f.at.y * 1e4) / 1e4];
const spots = () => features().map(at).sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!);
const volume = () => solid().shape.volume!;
const run = async (...rows: string[]) => { type('SZYKOTWOROW', ...rows); await settle(); };
const drill = async (spec: HoleSpec, ...rows: string[]) => { holdHole(spec); type('OTWOR', ...rows, ''); await settle(); };
const Ø6: HoleSpec = { d: 6, depth: null };
const bore = Math.PI * 9 * 20;

beforeEach(async () => {
  doc = new Drawing(); sel = new Selection(doc); log = [];
  const view = new View(); view.width = 1200; view.height = 800; view.center = v(60, 40); view.scale = 5;
  doc.onNotice((m) => log.push(m));
  updater = new ViewUpdater(doc, solve, (m) => log.push(m));
  cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: () => {}, changed: () => {}, solve }, COMMANDS);
  holdHole(null); chooseHoles(null);
  doc.transact('t', (tx) => tx.add({ type: 'solid', shape: runJob(oc, { op: 'box', w: 120, d: 80, h: 20 }).shapes![0]!, m: I3 }));
  await drill(Ø6, '10,10');
});

describe('SZYKOTWOROW w modelu', () => {
  it('siatka: liczba, odstęp, rzędy', async () => {
    await run('10,10', 'P', '4', '25', '3', '20', '');
    expect(spots()).toEqual([10, 35, 60, 85].flatMap((x) => [10, 30, 50].map((y) => [x, y])));
    expect(volume()).toBeCloseTo(120 * 80 * 20 - 12 * bore, 3);
    expect(log.at(-1)).toMatch(/12× Ø6/); expect(log.at(-1)).toContain('4 × 3');
    // Jeden krok cofania.
    doc.undo(); expect(features()).toHaveLength(1);
  });

  it('jeden rząd nie pyta o odstęp rzędów; odstęp ujemny idzie w lewo', async () => {
    await drill(Ø6, '110,70');
    await run('110,70', 'P', '3', '-20', '1', '');
    expect(spots()).toEqual([[10, 10], [70, 70], [90, 70], [110, 70]]);
  });

  it('okrąg pełny i niepełny', async () => {
    await run('10,10', 'K', '60,40', '6', '');
    const r = Math.hypot(50, 30); expect(features()).toHaveLength(4); // dwa z sześciu miejsc wypadają poza płytą
    for (const f of features()) expect(Math.hypot(f.at.x - 60, f.at.y - 40)).toBeCloseTo(r, 6);
    expect(log.at(-1)).toContain('poza bryłą: 2');
    doc.undo(); await drill(Ø6, '90,40');
    await run('90,40', 'K', '60,40', '4', 'A', '180', '');
    expect(spots()).toEqual([[10, 10], [30, 40], [45, 65.9808], [75, 65.9808], [90, 40]]);
  });

  it('kąt rzędu', async () => {
    await run('10,10', 'P', '3', '20', '1', 'A', '30', '');
    expect(spots()).toEqual([[10, 10], [27.3205, 20], [44.641, 30]]);
  });

  it('pomija miejsca zajęte, a nachodzące na siebie odrzuca', async () => {
    await drill({ d: 10, depth: 5 }, '51,11');
    await run('10,10', 'P', '4', '20', '1', '');
    expect(spots()).toEqual([[10, 10], [30, 10], [51, 11], [70, 10]]); expect(log.at(-1)).toContain('zajęte przez inny otwór: 1');
    doc.undo();
    type('SZYKOTWOROW', '10,10', 'P', '4', '5'); expect(log.at(-1)).toContain('nachodzi'); type('30', '1', ''); await settle();
    expect(features()).toHaveLength(5);
  });

  it('gwint i pogłębienie przechodzą na kopie', async () => {
    await drill({ d: 6.8, depth: 15, thread: { name: 'M8', d: 8, core: 6.647, length: 12 }, head: { kind: 'sink', d: 10, depth: 1.6 } }, '20,40');
    await run('20,40', 'P', '3', '30', '1', '');
    const m8 = features().filter((f) => f.thread); expect(m8).toHaveLength(3);
    for (const f of m8) expect(f).toMatchObject({ depth: expect.closeTo(15, 6), thread: { name: 'M8', length: expect.closeTo(12, 6) }, head: { kind: 'sink', d: expect.closeTo(10, 6) } });
  });
});

describe('zmiana gotowego szyku', () => {
  beforeEach(() => run('10,10', 'P', '4', '25', '2', '20', ''));

  it('wskazanie dowolnego otworu otwiera jego ustawienia; numery otworów zostają', async () => {
    const before = new Map(features().map((f) => [f.id!, at(f)]));
    await run('60,30', 'O', '30', '25', '');
    expect(spots()).toEqual([10, 40, 70, 100].flatMap((x) => [[x, 10], [x, 35]]));
    expect(features().map((f) => f.id).sort()).toEqual([...before.keys()].sort());
    await run('10,10', 'L', '2', '3', '');
    expect(spots()).toEqual([10, 40].flatMap((x) => [[x, 10], [x, 35], [x, 60]]));
    expect(volume()).toBeCloseTo(120 * 80 * 20 - 6 * bore, 3);
  });

  it('z siatki w okrąg, rozłączenie i sam otwór źródłowy', async () => {
    await run('10,10', 'K', '40,40', '3', ''); expect(features().length).toBeGreaterThan(1); expect(setOf(features(), features()[0]!.id!)?.source.pattern).toMatchObject({ kind: 'ring', n: 3 });
    doc.undo();
    await run('35,10', 'R'); expect(features()).toHaveLength(8); expect(features().some((f) => f.copy || f.pattern)).toBe(false);
    doc.undo(); await run('35,10', 'L', '1', '1', ''); expect(spots()).toEqual([[10, 10]]); expect(features()[0]!.pattern).toBeUndefined();
  });

  it('otwór przesuwa się z całym szykiem, a na życzenie sam', async () => {
    type('PRZESUNOTWOR', '35,10', '40,15'); await settle();
    expect(spots()[0]).toEqual([15, 15]); expect(features()).toHaveLength(8); expect(setOf(features(), features()[0]!.id!)?.members).toHaveLength(8);
    doc.undo();
    type('PRZESUNOTWOR', '35,10', 'T', '35,18'); await settle();
    expect(spots()).toContainEqual([35, 18]); expect(setOf(features(), features()[0]!.id!)?.members).toHaveLength(7);
    // Puste miejsce zostaje puste także po zmianie szyku.
    await run('10,10', 'O', '26', '40', ''); expect(spots()).not.toContainEqual([36, 10]); expect(spots()).toContainEqual([35, 18]); expect(spots()).toContainEqual([36, 50]);
  });

  it('usunięty otwór nie wraca, a zmiana rozmiaru zostawia szyk', async () => {
    type('USUNOTWOR', '60,10', ''); await settle();
    await run('10,10', 'L', '4', '3', ''); expect(features()).toHaveLength(11); expect(spots()).not.toContainEqual([60, 10]);
    const { holdChange } = await import('../src/commands/holeEdit'); chooseHoles({ solid: solid().id, ids: features().map((f) => f.id!) }); type('EDYTUJOTWOR'); holdChange({ d: 8, depth: null }, true); type('EDYTUJOTWOR'); await settle();
    expect(features().every((f) => Math.abs(f.d - 8) < 1e-6)).toBe(true); expect(setOf(features(), features()[0]!.id!)?.members).toHaveLength(11);
    await run('10,10', 'L', '2', '1', ''); expect(features().map((f) => f.d)).toEqual([expect.closeTo(8, 6), expect.closeTo(8, 6)]);
  });

  it('miejsce, które wypadło poza bryłę, wraca po zmniejszeniu odstępu', async () => {
    await run('10,10', 'O', '45', '20', ''); expect(features()).toHaveLength(6); expect(log.at(-1)).toContain('poza bryłą: 2');
    await run('10,10', 'O', '25', '20', ''); expect(features()).toHaveLength(8);
  });

  it('przeżywa obrót bryły i dodanie materiału', async () => {
    const turned: Mat3D = [0, 1, 0, -1, 0, 0, 0, 0, 1, 100, 0, 0];
    doc.transact('m', (tx) => tx.replace({ ...solid(), m: turned }));
    // Otwór źródłowy stoi teraz w (90, 10), a rząd idzie w górę.
    await run('90,10', 'L', '3', '1', ''); expect(features().map((f) => at(moveFeature(f, turned))).sort((a, b) => a[1]! - b[1]!)).toEqual([[90, 10], [90, 35], [90, 60]]);
    doc.undo();
    const plate = runJob(oc, { op: 'box', w: 20, d: 20, h: 40 }).shapes![0]!;
    const joined = runJob(oc, { op: 'union', a: [{ brep: solid().shape.brep!, m: I3, features: features() }], b: [{ brep: plate.brep!, m: shift3(100, 60, 0) }] }).shapes![0]!;
    expect(setOf(joined.features!, joined.features![0]!.id!)?.members).toHaveLength(8);
  });

  it('własny plik', () => {
    const text = save(doc); expect(JSON.parse(text).version).toBe(15);
    const back = new Drawing(); back.load(parse(text)); expect(JSON.stringify(snapshot(back))).toBe(JSON.stringify(snapshot(doc)));
    for (const pattern of [{ kind: 'x' }, { kind: 'grid', nu: 2 }, 5]) { const raw = JSON.parse(text); raw.shapes[0].features.find((f: Feature) => f.pattern).pattern = pattern; expect(parse(JSON.stringify(raw)).entities.some((e) => e.type === 'solid')).toBe(false); }
    type('SZYKOTWOROW', '10,10', 'R'); expect(JSON.parse(save(doc)).version).toBe(11);
  });
});

describe('na arkuszu', () => {
  const page = () => doc.layoutList[0]!.id;
  beforeEach(async () => {
    const l = doc.transact('a', (tx) => addLayout(doc, tx, {}, false)); doc.activate(l.id);
    // Skala 1:1; płyta na rzucie z góry: x od 140 do 260, y od 110 do 190.
    type('RZUTY', 'S', '1', 'P', '200,240', 'G', '200,150', ''); await updater.ready();
  });

  it('opis, wymiar i tabela otworów idą za szykiem', async () => {
    type('OPISOTWORU', '150,120', '130,100', ''); type('TABELAOTWOROW', '', '300,280');
    await run('150,120', 'P', '3', '30', '2', '40', '');
    const note = () => [...doc.entitiesOf(page()).values()].find((e): e is LeaderEnt => e.type === 'leader')!;
    const rows = () => [...doc.entitiesOf(page()).values()].flatMap((e) => (e.type === 'holes' ? e.rows : []));
    expect(note().text).toBe('6× Ø6'); expect(rows()).toHaveLength(6);
    type('DLI', '150,120', '180,120', '165,100');
    const dim = () => [...doc.entitiesOf(page()).values()].find((e): e is DimEnt => e.type === 'dim')!;
    await run('150,120', 'O', '35', '40', '');
    expect(dimValue(dim())).toBeCloseTo(35, 6);
    expect(rows().map((r) => r.name)).toEqual(['A1', 'A2', 'A3', 'A4', 'A5', 'A6']);
  });

  it('odmowy', async () => {
    type('SZYKOTWOROW', '150,240'); expect(log.at(-1)).toMatch(/okrągły|nie ma otworu/); cad.cancel();
    expect(features()).toHaveLength(1);
  });
});
