import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { COMMANDS } from '../src/commands';
import { holdHole } from '../src/commands/holes';
import { Drawing } from '../src/document/document';
import { addLayout } from '../src/document/layout';
import { fixedPoints } from '../src/document/points';
import type { Feature, LeaderEnt, SolidEnt } from '../src/document/types';
import { viewsOf } from '../src/document/viewSet';
import { I3, shift3 } from '../src/geometry/mat3d';
import { v } from '../src/geometry/vec';
import { CommandManager, Selection } from '../src/interaction/command';
import { View } from '../src/interaction/view';
import { ViewUpdater } from '../src/interaction/viewUpdater';
import { readDxf } from '../src/io/dxfRead';
import { writeDxf } from '../src/io/dxfWrite';
import { parse, save, snapshot } from '../src/io/native';
import { runJob } from '../src/kernel/ops';
import type { HoleSpec, Job, JobResult } from '../src/kernel/protocol';

let oc: OpenCascadeInstance;
beforeAll(async () => { oc = await loadForNode(); }, 30000);

let doc: Drawing; let sel: Selection; let cad: CommandManager; let log: string[]; let updater: ViewUpdater; let shown: string[];
const solve = (job: Job) => ({ done: (async (): Promise<JobResult> => runJob(oc, job))(), cancel: () => {} });
const type = (...rows: string[]) => rows.forEach((r) => cad.submit(r));
const settle = async () => { for (let i = 0; i < 40 && cad.active; i++) await new Promise((r) => setTimeout(r, 5)); await updater.ready(); };
const solids = () => [...doc.entitiesOf(0).values()].filter((e): e is SolidEnt => e.type === 'solid').sort((a, b) => a.id - b.id);
const features = (k = 0): readonly Feature[] => solids()[k]!.shape.features ?? [];
const M8: HoleSpec = { d: 6.8, depth: null, thread: { name: 'M8', d: 8, core: 6.8, length: null } };
const box = (w: number, d: number, h: number) => runJob(oc, { op: 'box', w, d, h }).shapes![0]!;
const views = () => viewsOf(doc, doc.layoutList[0]!.id);
const look = (l: string) => views().find((e) => e.look === l && !e.section && !e.detail)!;
const notes = () => [...doc.entitiesOf(doc.layoutList[0]!.id).values()].filter((e): e is LeaderEnt => e.type === 'leader');
const sheet = async () => { const l = doc.transact('a', (tx) => addLayout(doc, tx, {}, false)); doc.activate(l.id); type('RZUTY', 'S', '1', 'P', '100,220', 'G', '100,120', 'L', '220,220', ''); await updater.ready(); };

beforeEach(() => {
  doc = new Drawing(); sel = new Selection(doc); log = []; shown = [];
  const view = new View(); view.width = 1000; view.height = 700; view.center = v(30, 20); view.scale = 5;
  doc.onNotice((m) => log.push(m));
  updater = new ViewUpdater(doc, solve, (m) => log.push(m));
  cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: (a) => shown.push(a), changed: () => {}, solve }, COMMANDS);
  holdHole(null);
  // Płyta 60 × 40 × 20; w skali 1:1 widok z góry zajmuje na arkuszu 70..130 × 100..140.
  doc.transact('t', (tx) => tx.add({ type: 'solid', shape: box(60, 40, 20), m: I3 }));
});

describe('OTWOR w modelu', () => {
  it('bez wymiarów otwiera okno, a z nimi wierci w każdym wskazanym miejscu jednym krokiem cofania', async () => {
    type('OTWOR');
    expect(shown).toEqual(['hole']); expect(cad.active).toBeNull();
    const before = JSON.stringify(snapshot(doc));
    holdHole(M8);
    type('OTWOR', '10,10', '50,10', '10,30', '50,30', '');
    await settle();
    expect(features()).toHaveLength(4);
    expect(log.at(-1)).toContain('4× M8');
    doc.undo();
    expect(JSON.stringify(snapshot(doc))).toBe(before);
  });

  it('miejsce można podać odległością od wskazanego punktu', async () => {
    holdHole(M8);
    type('OTWOR', 'O', '60,40', '-12, -8', '');
    await settle();
    expect(features()[0]!.at).toMatchObject({ x: 48, y: 32, z: 20 });
  });

  it('poza bryłą nie przyjmuje punktu, a wierci w tej bryle, która leży na wierzchu', async () => {
    doc.transact('t', (tx) => tx.add({ type: 'solid', shape: box(20, 20, 10), m: shift3(0, 0, 20) }));
    holdHole(M8);
    type('OTWOR', '100,100');
    expect(log.at(-1)).toContain('nie ma bryły'); expect(cad.active).not.toBeNull();
    type('10,10', '40,30', '');
    await settle();
    expect(features(1)).toHaveLength(1); expect(features(1)[0]!.at.z).toBeCloseTo(10, 6);
    expect(features(0)).toHaveLength(1); expect(features(0)[0]!.at.z).toBeCloseTo(20, 6);
  });

  it('bryłę z bloku wierci się w edycji bloku', async () => {
    const e = solids()[0]!;
    doc.transact('b', (tx) => { tx.setBlock({ name: 'Płyta', base: v(0, 0), entities: [e] }); tx.erase(e.id); tx.add({ type: 'insert', block: 'Płyta', p: v(100, 0), sx: 1, sy: 1, rot: 0 }); });
    holdHole(M8); type('OTWOR', '110,10');
    expect(log.at(-1)).toContain('BEDIT'); cad.cancel();
    sel.replace([...doc.entities.keys()]); type('BEDIT');
    holdHole(M8); type('OTWOR', '110,10', ''); await settle();
    expect(features()).toHaveLength(1);
  });

  it('siatki z obcego pliku nie wierci i mówi dlaczego', () => {
    const e = solids()[0]!;
    const { brep: _, ...mesh } = e.shape;
    doc.transact('s', (tx) => tx.replace({ ...e, shape: mesh }));
    holdHole(M8); type('OTWOR', '10,10');
    expect(log.at(-1)).toContain('siatk');
  });
});

describe('OTWOR na rzucie', () => {
  it('z przodu wierci w głąb bryły, a rzuty od razu to pokazują', async () => {
    await sheet();
    holdHole({ d: 5, depth: 15 });
    // Rzut z przodu ma środek w 100,220: punkt 30,10 bryły to 100,220.
    type('OTWOR', '100,220', '');
    await settle();
    const [f] = features();
    expect(f!.at).toMatchObject({ x: 30, y: 0, z: 10 }); expect(f!.dir).toMatchObject({ y: 1 });
    expect(doc.views.lines(look('front')).visible.some((c) => c.t === 'arc' && Math.abs(c.r - 2.5) < 1e-6)).toBe(true);
    expect(doc.active).toBe(doc.layoutList[0]!.id);
  });

  it('odległość liczy się w milimetrach bryły, nie papieru', async () => {
    await sheet();
    doc.transact('s', (tx) => tx.replace({ ...look('top'), scale: 2 })); await updater.ready();
    const b = doc.views.lines(look('top')).body;
    holdHole(M8);
    type('OTWOR', 'O', `${b.minX},${b.minY}`, '15,12', ''); await settle();
    expect(features()[0]!.at).toMatchObject({ x: 15, y: 12 });
  });

  it('izometria, przekrój i puste miejsce odpadają', async () => {
    await sheet();
    holdHole(M8);
    type('OTWOR', '300,40');
    expect(log.at(-1)).toContain('zwykłym rzucie'); cad.cancel();
  });
});

describe('gwint na arkuszu', () => {
  beforeEach(async () => { holdHole(M8); type('OTWOR', '20,20', ''); await settle(); await sheet(); });

  it('ma cienkie linie, przyciąga i daje się zwymiarować', () => {
    const top = look('top');
    const arcs = doc.views.drafts(top).filter((d) => d.type === 'arc' && Math.abs(d.r - 4) < 1e-6);
    expect(arcs).toHaveLength(1); expect(arcs[0]!.weight).toBe(0.18);
    // Środek otworu 20,20 leży w 90,120.
    expect(doc.views.lines(top).visible.some((c) => c.t === 'arc' && Math.abs(c.r - 4) < 1e-6)).toBe(true);
    expect(fixedPoints(top, doc.contextOf(doc.active)).some((h) => h.kind === 'cen' && Math.hypot(h.p.x - 90, h.p.y - 120) < 1e-6)).toBe(true);
    const front = doc.views.drafts(look('front')).filter((d) => d.linetype === 'HIDDEN' && d.type === 'line' && Math.abs(Math.abs(d.a.x - 90) - 4) < 1e-6);
    expect(front).toHaveLength(2);
  });

  it('na szczególe jest przycięty razem z resztą', () => {
    type('SZCZEGOL', '94,120', '3', '330,200');
    const d = views().find((e) => e.detail)!;
    const R = 3 / d.scale;
    const thin = doc.views.drafts(d).filter((x) => x.type === 'arc' && Math.abs(x.r - 4 / d.scale) < 1e-6);
    expect(thin.length).toBeGreaterThan(0);
    for (const x of thin) if (x.type === 'arc') for (const a of [x.a0, x.a1]) expect(Math.hypot(x.c.x + x.r * Math.cos(a) - d.p.x, x.c.y + x.r * Math.sin(a) - d.p.y)).toBeLessThan(R + 1e-6);
  });
});

describe('OPISOTWORU', () => {
  beforeEach(async () => { holdHole(M8); type('OTWOR', '10,10', '50,10', '10,30', ''); await settle(); await sheet(); });

  it('liczy jednakowe otwory i zmienia opis razem z bryłą, a cofanie wraca co do bajta', async () => {
    // Otwór 10,10 leży w 80,110.
    type('OPISOTWORU', '80,110', '60,90', '');
    const [n] = notes();
    expect(n!.text).toBe('3× M8'); expect(n!.hole).toBe(true); expect(n!.links).toBeDefined();
    // Strzałka dotyka okręgu, a nie środka.
    expect(Math.hypot(n!.tips[0]!.x - 80, n!.tips[0]!.y - 110)).toBeCloseTo(3.4, 6);
    const before = JSON.stringify(snapshot(doc));
    holdHole(M8); type('OTWOR', '120,130', ''); await settle();
    expect(notes()[0]!.text).toBe('4× M8');
    doc.undo(); await updater.ready();
    expect(notes()[0]!.text).toBe('3× M8');
    doc.activate(doc.layoutList[0]!.id); await updater.ready();
    expect(JSON.stringify(snapshot(doc))).toBe(before);
  });

  it('pojedynczy bez liczby, inne rozmiary osobno, a opis poprawiony ręcznie zostaje', async () => {
    holdHole({ d: 9, depth: 12, head: { kind: 'bore', d: 15, depth: 5 } }); type('OTWOR', '100,120', ''); await settle();
    type('OPISOTWORU', '100,120', '150,90', '');
    expect(notes()[0]!.text).toBe('Ø9×12/Ø15×5');
    type('OPISOTWORU', '80,110', '60,90', '');
    expect(notes()[1]!.text).toBe('3× M8');
    const { hole: _, ...own } = notes()[1]!;
    doc.transact('t', (tx) => tx.replace({ ...own, text: 'gwint M8, 3 otwory' }));
    holdHole(M8); type('OTWOR', '120,130', ''); await settle();
    expect(notes()[1]!.text).toBe('gwint M8, 3 otwory');
  });

  it('działa też na rzucie z boku i w modelu, a obok otworu mówi, że go nie ma', async () => {
    // Z przodu otwór 50,10 to para linii wokół x = 120.
    type('OPISOTWORU', '120,222', '150,250', '');
    expect(notes()[0]!.text).toBe('3× M8');
    type('OPISOTWORU', '100,225');
    expect(log.at(-1)).toContain('otwor'); cad.cancel();
    doc.activate(0);
    type('OPISOTWORU', '10,10', '-20,-20', '');
    const n = [...doc.entities.values()].find((e): e is LeaderEnt => e.type === 'leader')!;
    expect(n.text).toBe('3× M8');
    holdHole(M8); type('OTWOR', '50,30', ''); await settle();
    expect((doc.entities.get(n.id) as LeaderEnt).text).toBe('4× M8');
  });
});

describe('GWINT', () => {
  const stud = async (...rows: string[]) => {
    const s = runJob(oc, { op: 'union', a: [{ brep: runJob(oc, { op: 'cylinder', r: 10, h: 60 }).shapes![0]!.brep!, m: I3 }], b: [{ brep: runJob(oc, { op: 'cylinder', r: 20, h: 10 }).shapes![0]!.brep!, m: I3 }] }).shapes![0]!;
    doc.transact('t', (tx) => { tx.erase(solids()[0]!.id); tx.add({ type: 'solid', shape: s, m: shift3(5, 0, 0) }); });
    type('GWINT');
    // Krawędź na wierzchu czopa Ø20.
    const e = solids()[0]!;
    const i = e.shape.edges.findIndex((l) => l.every((z, k) => k % 3 !== 2 || Math.abs(z - 60) < 1e-6) && Math.abs(Math.hypot(l[0]!, l[1]!) - 10) < 1e-6);
    cad.answer({ t: 'edge', e, i });
    await new Promise((r) => setTimeout(r, 40));
    type(...rows); await settle();
  };

  it('na wałku: rozmiar ze średnicy, długość od wskazanej krawędzi', async () => {
    await stud('25');
    expect(features()).toMatchObject([{ kind: 'stud', d: 20, thread: { name: 'M20', length: 25 } }]);
    expect(features()[0]!.at.z).toBeCloseTo(60, 6); expect(features()[0]!.dir.z).toBeCloseTo(-1, 6);
    expect(features()[0]!.depth).toBeCloseTo(50, 6);
    expect(log.at(-1)).toContain('M20×25');
  });

  it('cała długość i drobny skok', async () => {
    await stud('D', '');
    expect(features()[0]!.thread).toMatchObject({ name: 'M20×1,5', length: null });
  });

  it('średnica spoza szeregu dostaje wyjaśnienie, a powtórzenie zamienia gwint', async () => {
    const s = runJob(oc, { op: 'cylinder', r: 9.5, h: 30 }).shapes![0]!;
    doc.transact('t', (tx) => tx.replace({ ...solids()[0]!, shape: s }));
    type('GWINT'); cad.answer({ t: 'edge', e: solids()[0]!, i: 0 }); await new Promise((r) => setTimeout(r, 40));
    expect(log.at(-1)).toMatch(/19 mm.*M18.*M20/); cad.cancel();
    await stud('25'); type('GWINT');
    const e = solids()[0]!;
    const i = e.shape.edges.findIndex((l) => l.every((z, k) => k % 3 !== 2 || Math.abs(z - 60) < 1e-6));
    cad.answer({ t: 'edge', e, i }); await new Promise((r) => setTimeout(r, 40)); type('30'); await settle();
    expect(features()).toHaveLength(1); expect(features()[0]!.thread!.length).toBe(30);
  });

  const plate = (z: number, r: number) => { const e = solids()[0]!; return { e, i: e.shape.edges.findIndex((l) => l.length > 9 && l.every((q, k) => k % 3 !== 2 || Math.abs(q - z) < 1e-6) && Math.abs(Math.hypot(l[0]! - 30, l[1]! - 20) - r) < 1e-6) }; };
  const tap = async (z: number, r: number, ...rows: string[]) => { type('GWINT'); cad.answer({ t: 'edge', ...plate(z, r) }); await new Promise((d) => setTimeout(d, 40)); type(...rows); await settle(); };

  it('na sfazowanym wałku długość liczy się od czoła, którąkolwiek krawędź fazy wskażesz', async () => {
    const base = runJob(oc, { op: 'cylinder', r: 10, h: 60 }).shapes![0]!;
    const rim = base.edges.find((l) => l.length > 9 && l.every((q, k) => k % 3 !== 2 || Math.abs(q - 60) < 1e-6))!;
    const s = runJob(oc, { op: 'chamfer', a: { brep: base.brep!, m: I3 }, edges: [rim], size: 1.5 }).shapes![0]!;
    for (const [z, r] of [[58.5, 10], [60, 8.5]] as const) {
      doc.transact('t', (tx) => { tx.erase(solids()[0]!.id); tx.add({ type: 'solid', shape: s, m: shift3(30, 20, 0) }); });
      const e = solids()[0]!;
      const i = e.shape.edges.findIndex((l) => l.length > 9 && l.every((q, k) => k % 3 !== 2 || Math.abs(q - z) < 1e-6) && Math.abs(Math.hypot(l[0]!, l[1]!) - r) < 1e-6);
      type('GWINT'); cad.answer({ t: 'edge', e, i }); await new Promise((d) => setTimeout(d, 40)); type('25'); await settle();
      expect([z, features()[0]!.at.z, log.at(-1)]).toEqual([z, expect.closeTo(60, 6), 'Gwint M20×25']);
    }
  });

  it('otwór na wylot: gwint od tej strony, którą wskazano', async () => {
    holdHole({ d: 8.5, depth: null }); type('OTWOR', '30,20', ''); await settle();
    await tap(0, 4.25, '12');
    expect(features()).toHaveLength(1);
    expect(features()[0]).toMatchObject({ depth: null, thread: { name: 'M10', length: 12 } });
    expect(features()[0]!.at.z).toBeCloseTo(0, 6); expect(features()[0]!.dir.z).toBeCloseTo(1, 6);
    expect(log.at(-1)).toBe('Gwint M10×12/Ø8,5');
  });

  it('otwór z pogłębieniem: od strony łba liczy się od dna pogłębienia, od drugiej tylko na całość', async () => {
    holdHole({ d: 8.5, depth: null, head: { kind: 'bore', d: 18, depth: 5 } }); type('OTWOR', '30,20', ''); await settle();
    await tap(0, 4.25, '12');
    expect(log.at(-1)).toContain('pogłębieni'); expect(features()[0]!.thread).toBeUndefined(); cad.cancel();
    await tap(15, 4.25, '10');
    expect(log.at(-1)).toBe('Gwint M10×10/Ø8,5/Ø18×5'); expect(features()).toHaveLength(1);
  });

  it('nagwintuje istniejący otwór', async () => {
    holdHole({ d: 8.5, depth: 20 - 5 }); type('OTWOR', '30,20', ''); await settle();
    expect(features()).toHaveLength(1);
    type('GWINT');
    const e = solids()[0]!;
    const i = e.shape.edges.findIndex((l) => l.length > 30 && l.every((z, k) => k % 3 !== 2 || Math.abs(z - 20) < 1e-6));
    cad.answer({ t: 'edge', e, i }); await new Promise((r) => setTimeout(r, 40)); type('10'); await settle();
    expect(features()).toMatchObject([{ kind: 'hole', d: 8.5, thread: { name: 'M10', length: 10 } }]);
    expect(features()[0]!.depth).toBeCloseTo(15, 6);
  });
});

describe('pliki', () => {
  beforeEach(async () => { holdHole(M8); type('OTWOR', '20,20', ''); await settle(); await sheet(); type('OPISOTWORU', '90,120', '60,90', ''); });

  it('własny format: otwory, linie gwintu i opis', () => {
    const text = save(doc);
    expect(JSON.parse(text).version).toBe(11);
    const next = new Drawing(); next.load(parse(text));
    expect(JSON.stringify(snapshot(next))).toBe(JSON.stringify(snapshot(doc)));
    expect(next.views.missing([next.layoutList[0]!.id])).toEqual([]);
    for (const bad of [5, [{ kind: 'x' }], [{ kind: 'hole', at: { x: 0, y: 0 }, dir: { x: 0, y: 0, z: 1 }, d: 5, depth: null }], [{ kind: 'hole', at: { x: 0, y: 0, z: 0 }, dir: { x: 0, y: 0, z: 1 }, d: -5, depth: null }], [{ kind: 'hole', at: { x: 0, y: 0, z: 0 }, dir: { x: 0, y: 0, z: 1 }, d: 5, depth: null, thread: { name: 3 } }]]) {
      const raw = JSON.parse(text); raw.shapes[0].features = bad;
      expect([bad, parse(JSON.stringify(raw)).entities.length]).toEqual([bad, 0]);
    }
  });

  it('DXF dostaje cienkie linie gwintu i opis', () => {
    const back = readDxf(writeDxf(doc)).layouts[0]!.entities;
    expect(back.some((e) => e.type === 'arc' && Math.abs(e.r - 4) < 1e-6)).toBe(true);
    expect(back.some((e) => e.type === 'leader' && e.text === 'M8')).toBe(true);
  });
});
