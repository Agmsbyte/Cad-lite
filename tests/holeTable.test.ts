import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { COMMANDS } from '../src/commands';
import { chooseHoles } from '../src/commands/holeEdit';
import { holdHole } from '../src/commands/holes';
import { Drawing } from '../src/document/document';
import { boundsOf, explode } from '../src/document/entity';
import { type SeenHole, columns, holeCells, letterOf, nameHoles, renumbered, tableShape } from '../src/document/holeTable';
import { addLayout, duplicateLayout } from '../src/document/layout';
import { partsCsv } from '../src/document/parts';
import type { HoleTableEnt, SolidEnt, ViewEnt } from '../src/document/types';
import { viewsOf } from '../src/document/viewSet';
import { I3 } from '../src/geometry/mat3d';
import { v } from '../src/geometry/vec';
import { CommandManager, Selection } from '../src/interaction/command';
import { gripsOf } from '../src/interaction/grips';
import { View } from '../src/interaction/view';
import { ViewUpdater } from '../src/interaction/viewUpdater';
import { writeDxf } from '../src/io/dxfWrite';
import { parse, save, snapshot } from '../src/io/native';
import { runJob } from '../src/kernel/ops';
import type { HoleSpec, Job, JobResult } from '../src/kernel/protocol';

// ── Same numery ─────────────────────────────────────────────────────────────

const hole = (id: number, x: number, y: number, text = 'Ø5', d = 5): SeenHole => ({ x, y, r: d / 2, d, text, of: [[1, id]] });
const names = (rows: readonly { name: string; of: readonly (readonly [number, number])[] }[]) => Object.fromEntries(rows.map((r) => [r.of[0]![1], r.name]));
const zero = v(0, 0);

describe('numeracja otworów', () => {
  it('litera to rodzaj, od najmniejszej średnicy, a numer rośnie w prawo i w górę', () => {
    const rows = nameHoles([], zero, [hole(1, 50, 0, 'Ø9', 9), hole(2, 20, 5), hole(3, 20, 1), hole(4, 5, 30)], zero);
    expect(names(rows)).toEqual({ 1: 'B1', 2: 'A3', 3: 'A2', 4: 'A1' });
    expect(rows.map((r) => r.name)).toEqual(['A1', 'A2', 'A3', 'B1']);
  });

  it('litery pomijają I, O i Q, a po Z idą AA, AB', () => {
    expect([0, 7, 8, 12, 13, 14, 22, 23, 24].map(letterOf)).toEqual(['A', 'H', 'J', 'N', 'P', 'R', 'Z', 'AA', 'AB']);
  });

  it('usunięty otwór nie zmienia numerów pozostałych, a nowy dostaje następny', () => {
    const a = nameHoles([], zero, [hole(1, 0, 0), hole(2, 10, 0), hole(3, 20, 0), hole(4, 5, 5, 'M8', 6.8)], zero);
    const b = nameHoles(a, zero, [hole(1, 0, 0), hole(3, 20, 0), hole(4, 5, 5, 'M8', 6.8)], zero);
    expect(names(b)).toEqual({ 1: 'A1', 3: 'A3', 4: 'B1' });
    const c = nameHoles(b, zero, [hole(1, 0, 0), hole(3, 20, 0), hole(4, 5, 5, 'M8', 6.8), hole(5, 1, 0), hole(6, 2, 2, 'Ø3', 3)], zero);
    expect(names(c)).toEqual({ 1: 'A1', 3: 'A3', 5: 'A4', 4: 'B1', 6: 'C1' });
  });

  it('przesunięty zostaje sobą, nawet w miejscu innego', () => {
    const a = nameHoles([], zero, [hole(1, 0, 0), hole(2, 10, 0)], zero);
    expect(names(nameHoles(a, zero, [hole(1, 10, 0), hole(2, 0, 0)], zero))).toEqual({ 1: 'A1', 2: 'A2' });
  });

  it('otwór z nowym numerem w bryle poznaje się po miejscu', () => {
    const a = nameHoles([], v(5, 5), [hole(1, 0, 0), hole(2, 10, 0), hole(3, 20, 0)], v(5, 5));
    const next = [{ ...hole(7, 10, 0), of: [[9, 7]] as const }, { ...hole(8, 20, 0), of: [[9, 8]] as const }];
    expect(names(nameHoles(a, v(5, 5), next, v(0, 0)))).toEqual({ 7: 'A2', 8: 'A3' });
  });

  it('jeden zmieniony otwór zmienia literę, a cała grupa ją zachowuje', () => {
    const a = nameHoles([], zero, [hole(1, 0, 0), hole(2, 10, 0), hole(3, 20, 0, 'Ø9', 9)], zero);
    expect(names(nameHoles(a, zero, [hole(1, 0, 0, 'Ø6', 6), hole(2, 10, 0), hole(3, 20, 0, 'Ø9', 9)], zero))).toEqual({ 1: 'C1', 2: 'A2', 3: 'B1' });
    expect(names(nameHoles(a, zero, [hole(1, 0, 0, 'Ø6', 6), hole(2, 10, 0, 'Ø6', 6), hole(3, 20, 0, 'Ø9', 9)], zero))).toEqual({ 1: 'A1', 2: 'A2', 3: 'B1' });
    // Grupa A stała się taka jak B: rodzaj jest jeden, więc i litera jedna.
    expect(names(nameHoles(a, zero, [hole(1, 0, 0, 'Ø9', 9), hole(2, 10, 0, 'Ø9', 9), hole(3, 20, 0, 'Ø9', 9)], zero))).toEqual({ 1: 'B2', 2: 'B3', 3: 'B1' });
  });

  it('współprzewodowe otwory kilku części to jeden wiersz', () => {
    const rows = nameHoles([], zero, [hole(1, 10, 10), { ...hole(1, 10, 10), of: [[2, 1]] }, hole(2, 10, 10, 'M8', 6.8)], zero);
    expect(rows.map((r) => [r.name, r.of.length])).toEqual([['A1', 2], ['B1', 1]]);
  });
});

// ── Na arkuszu ──────────────────────────────────────────────────────────────

let oc: OpenCascadeInstance;
beforeAll(async () => { oc = await loadForNode(); }, 30000);

let doc: Drawing; let sel: Selection; let cad: CommandManager; let log: string[]; let updater: ViewUpdater;
const solve = (job: Job) => ({ done: (async (): Promise<JobResult> => runJob(oc, job))(), cancel: () => {} });
const type = (...rows: string[]) => rows.forEach((r) => cad.submit(r));
const settle = async () => { for (let i = 0; i < 60 && cad.active; i++) await new Promise((r) => setTimeout(r, 5)); await updater.ready(); };
const page = () => doc.layoutList[0]!.id;
const look = (l: string) => viewsOf(doc, doc.active).find((e) => e.look === l && !e.section && !e.detail)!;
const tables = (id = page()) => [...doc.entitiesOf(id).values()].filter((e): e is HoleTableEnt => e.type === 'holes');
const table = () => tables()[0]!;
const solid = () => [...doc.entitiesOf(0).values()].find((e): e is SolidEnt => e.type === 'solid')!;
const drill = async (spec: HoleSpec, ...at: string[]) => { holdHole(spec); type('OTWOR', ...at, ''); await settle(); };
const cells = () => holeCells(table(), doc.settings).rows;
const labels = (e: ViewEnt = look('top')) => doc.views.drafts(e).flatMap((d) => (d.type === 'text' && /^[A-Z]+\d+$/.test(d.text) ? [d.text] : [])).sort();
const put = (...rows: string[]) => type('TABELAOTWOROW', ...rows);

beforeEach(async () => {
  doc = new Drawing(); sel = new Selection(doc); log = [];
  const view = new View(); view.width = 1200; view.height = 800; view.center = v(210, 150); view.scale = 2;
  doc.onNotice((m) => log.push(m));
  updater = new ViewUpdater(doc, solve, (m) => log.push(m));
  cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: () => {}, changed: () => {}, solve }, COMMANDS);
  holdHole(null); chooseHoles(null);
  doc.transact('t', (tx) => tx.add({ type: 'solid', shape: runJob(oc, { op: 'box', w: 100, d: 60, h: 20 }).shapes![0]!, m: I3 }));
  const l = doc.transact('a', (tx) => addLayout(doc, tx, {}, false)); doc.activate(l.id);
  // Skala 1:1; płyta na rzucie z góry: x od 150 do 250, y od 120 do 180.
  type('RZUTY', 'S', '1', 'P', '200,240', 'G', '200,150', ''); await updater.ready();
  await drill({ d: 9, depth: null }, '160,130', '240,130', '240,170');
  await drill({ d: 5, depth: 8 }, '200,150');
});

describe('TABELAOTWOROW', () => {
  it('sama wybiera rzut z otworami i liczy od lewego dolnego rogu', () => {
    put('', '300,280');
    expect(table()).toMatchObject({ view: look('top').id, corner: true, p: { x: 300, y: 280 } });
    expect(cells()).toEqual([['A1', '50', '30', 'Ø5×8'], ['B1', '10', '10', 'Ø9'], ['B2', '90', '10', 'Ø9'], ['B3', '90', '50', 'Ø9']]);
    expect(labels()).toEqual(['A1', 'B1', 'B2', 'B3']); expect(labels(look('front'))).toEqual([]);
    expect(log.at(-1)).toContain('4');
    // Zaznaczenie zasłaniałoby treść.
    expect(sel.ids.size).toBe(0);
  });

  it('punkt zerowy z punktu na rzucie, zmiana i powrót do rogu', async () => {
    put('200,150', '300,280');
    expect(cells().map((r) => r.slice(1, 3))).toEqual([['0', '0'], ['-40', '-20'], ['40', '-20'], ['40', '20']]);
    expect('corner' in table()).toBe(false);
    sel.replace([table().id]); put('250,120');
    expect(cells()[0]!.slice(1, 3)).toEqual(['-50', '30']); expect(tables()).toHaveLength(1);
    sel.replace([table().id]); put('');
    expect(cells()[0]!.slice(1, 3)).toEqual(['50', '30']); expect(table().corner).toBe(true);
  });

  it('drugi raz pokazuje tabelę, która już jest', () => {
    put('', '300,280'); sel.clear(); put();
    expect(cad.active).toBeNull(); expect(tables()).toHaveLength(1); expect([...sel.ids]).toEqual([table().id]);
    expect(log.at(-1)).toContain('ma już');
  });

  it('nieprzelotowy liczy się tylko od swojej strony', async () => {
    type('RZUTY', 'S', '1', 'D', '200,60', ''); await updater.ready();
    sel.replace([look('bottom').id]); put('', '300,280');
    expect(cells().map((r) => r[3])).toEqual(['Ø9', 'Ø9', 'Ø9']); expect(cells().map((r) => r[0])).toEqual(['A1', 'A2', 'A3']);
  });

  it('odmowy', async () => {
    sel.replace([look('front').id]); put(); expect(log.at(-1)).toContain('nie widać'); cad.cancel();
    doc.activate(0); put(); expect(log.at(-1)).toContain('arkusz'); expect(cad.active).toBeNull();
  });
});

describe('tabela idzie za bryłą', () => {
  beforeEach(() => put('', '300,280'));

  it('przesunięcie, dodanie i usunięcie; cofanie oddaje wszystko co do bajta', async () => {
    const start = JSON.stringify(table());
    type('PRZESUNOTWOR', '240,170', '230,165'); await settle();
    expect(cells()).toContainEqual(['B3', '80', '45', 'Ø9']);
    const moved = JSON.stringify(table());
    type('USUNOTWOR', '160,130', ''); await settle();
    expect(cells().map((r) => r[0])).toEqual(['A1', 'B2', 'B3']); expect(labels()).toEqual(['A1', 'B2', 'B3']);
    await drill({ d: 9, depth: null }, '170,170');
    expect(cells()).toContainEqual(['B4', '20', '50', 'Ø9']);
    doc.undo(); doc.undo(); await updater.ready();
    expect(JSON.stringify(table())).toBe(moved);
    doc.undo(); await updater.ready();
    expect(JSON.stringify(table())).toBe(start);
    doc.redo(); await updater.ready(); expect(cells()).toContainEqual(['B3', '80', '45', 'Ø9']);
  });

  it('róg i wskazany punkt zerowy idą za bryłą', async () => {
    const wide = () => {
      const box = runJob(oc, { op: 'box', w: 130, d: 60, h: 20 }).shapes![0]!;
      const spots = [[40, 10], [120, 10], [120, 50]].map(([x, y]) => ({ p: { x: x!, y: y!, z: 20 }, dir: { x: 0, y: 0, z: -1 } }));
      return runJob(oc, { op: 'hole', a: { brep: box.brep!, m: I3 }, spec: { d: 9, depth: null }, spots }).shapes![0]!;
    };
    // Płyta dłuższa o 30 mm z lewej strony; otwory zostają w przestrzeni tam, gdzie były.
    doc.transact('s', (tx) => tx.replace({ ...solid(), shape: wide(), m: [1, 0, 0, 0, 1, 0, 0, 0, 1, -30, 0, 0] })); await updater.ready();
    expect(cells().map((r) => r.slice(0, 3))).toEqual([['B1', '40', '10'], ['B2', '120', '10'], ['B3', '120', '50']]);
    doc.undo(); await updater.ready();
    expect(cells()).toHaveLength(4);
    // Zero w środku otworu idzie za tym otworem.
    sel.replace([table().id]); put('160,130');
    type('PRZESUNOTWOR', '160,130', '165,140'); await settle();
    expect(cells()).toContainEqual(['B1', '0', '0', 'Ø9']); expect(cells()).toContainEqual(['B2', '75', '-10', 'Ø9']);
  });

  it('rzut z innej strony i usunięty rzut', async () => {
    sel.replace([look('top').id]);
    doc.transact('w', (tx) => tx.replace({ ...look('top'), look: 'bottom' })); await updater.ready();
    expect(cells().map((r) => r[0])).toEqual(['B1', 'B2', 'B3']);
    // Od dołu oś Y patrzy w drugą stronę.
    expect(cells().map((r) => r.slice(1, 3))).toEqual([['10', '50'], ['90', '50'], ['90', '10']]);
    doc.undo(); await updater.ready(); expect(cells()).toHaveLength(4);
    doc.transact('u', (tx) => tx.erase(look('top').id));
    expect(tables()).toHaveLength(0); expect(log.at(-1)).toContain('tabel');
    doc.undo(); expect(tables()).toHaveLength(1);
  });

  it('skala, przesunięcie i przerwanie rzutu nie zmieniają współrzędnych', async () => {
    const before = JSON.stringify(table());
    doc.transact('w', (tx) => tx.replace({ ...look('top'), scale: 2, p: v(180, 140) }));
    expect(JSON.stringify(table())).toBe(before); expect(labels()).toHaveLength(4);
    doc.undo();
    sel.replace([look('top').id]); type('PRZERWIJ', 'T', '185,150', '225,150'); await settle();
    expect(JSON.stringify(table())).toBe(before);
    // Otwór w schowanym fragmencie zostaje w tabeli, ale na rzucie go nie widać.
    expect(labels()).toEqual(['B1', 'B2', 'B3']);
  });

  it('zmiana jednostki i przecinka', () => {
    doc.transact('u', (tx) => tx.set({ comma: false }));
    doc.transact('d', (tx) => tx.set({ decimals: 2 }));
    expect(cells()[0]).toEqual(['A1', '50', '30', 'Ø5×8']);
    doc.transact('u', (tx) => tx.set({ units: 'cm' }));
    expect(cells()[0]![3]).toBe('Ø50×80');
  });
});

describe('numery na rzucie', () => {
  it('nie nachodzą na siebie ani na okręgi otworów', async () => {
    await drill({ d: 4, depth: 5 }, ...Array.from({ length: 24 }, (_, i) => `${170 + (i % 8) * 7.5},${162 - Math.floor(i / 8) * 4.6}`));
    put('', '300,280');
    const texts = doc.views.drafts(look('top')).filter((d) => d.type === 'text' && /^[A-Z]\d+$/.test(d.text));
    expect(texts).toHaveLength(28);
    const boxes = texts.map((t) => boundsOf({ ...t, id: 1, layer: '0', color: null, linetype: null, weight: null } as never, doc.contextOf(page())));
    let hits = 0;
    boxes.forEach((a, i) => boxes.forEach((b, j) => { if (i < j && a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY) hits++; }));
    expect(hits).toBe(0);
  });

  it('uchwyt punktu zerowego i miejsca tabeli', () => {
    put('', '300,280');
    const g = gripsOf(table(), 1, doc.settings, doc);
    expect(g).toHaveLength(2); expect(g[1]!.p).toEqual({ x: expect.closeTo(150, 6), y: expect.closeTo(120, 6) });
    doc.transact('g', (tx) => tx.replace(g[1]!.move(v(200, 150))));
    expect(cells()[0]!.slice(1, 3)).toEqual(['0', '0']); expect('corner' in table()).toBe(false);
  });
});

describe('wygląd i kopie', () => {
  it('długa tabela dzieli się na kolumny i mieści na arkuszu', async () => {
    await drill({ d: 2, depth: 5 }, ...Array.from({ length: 56 }, (_, i) => `${155 + (i % 14) * 6},${174 - Math.floor(i / 14) * 6}`));
    put('', '300,280');
    expect(table().rows).toHaveLength(60);
    const { box, texts } = tableShape(table(), doc.settings);
    expect(box.minY).toBeGreaterThan(9); expect(table().split).toBeGreaterThan(5);
    expect(texts.filter((t) => t.text === 'Opis').length).toBeGreaterThan(1);
    expect(texts.filter((t) => /^[A-Z]\d+$/.test(t.text))).toHaveLength(60);
  });

  it('inny podział nie wypycha tabeli za prawy brzeg', () => {
    put('', '');
    const at = table().p.x; const right = () => tableShape(table(), doc.settings).box.maxX;
    expect(right()).toBeCloseTo(410, 6);
    doc.transact('p', (tx) => tx.replace(columns(table(), 2, doc.layout!, doc.settings)));
    expect(table().split).toBe(2); expect(right()).toBeCloseTo(410, 6); expect(table().p.x).toBeLessThan(at);
    doc.transact('p', (tx) => tx.replace(columns(table(), 9, doc.layout!, doc.settings)));
    expect('split' in table()).toBe(false);
  });

  it('numeracja od nowa', async () => {
    put('', '300,280');
    type('USUNOTWOR', '160,130', ''); await settle();
    doc.transact('n', (tx) => tx.replace(renumbered(table())));
    expect(cells().map((r) => r[0])).toEqual(['A1', 'B1', 'B2']);
  });

  it('kopia samej tabeli znika, a kopia arkusza ma własną', async () => {
    put('', '300,280');
    sel.replace([table().id]); type('KOPIUJ', '0,0', '0,-100', '');
    expect(tables()).toHaveLength(1); expect(log.some((m) => m.includes('ma już'))).toBe(true);
    const copy = doc.transact('k', (tx) => duplicateLayout(doc, tx, page()))!; await updater.ready();
    const [own] = tables(copy.id);
    expect(own!.view).not.toBe(table().view); expect(doc.entitiesOf(copy.id).get(own!.view)?.type).toBe('view');
  });

  it('CSV i rozbicie', () => {
    put('', '300,280');
    expect(partsCsv(holeCells(table(), doc.settings))).toBe('\uFEFFOzn.;X;Y;Opis\r\nA1;50;30;Ø5×8\r\nB1;10;10;Ø9\r\nB2;90;10;Ø9\r\nB3;90;50;Ø9\r\n');
    expect(explode(table(), doc.contextOf(page()))!.filter((d) => d.type === 'text')).toHaveLength(20);
  });
});

describe('pliki', () => {
  it('własny format', async () => {
    put('200,150', '300,280');
    const text = save(doc); const data = parse(text);
    expect(JSON.parse(text).version).toBe(13);
    const back = new Drawing(); back.load(data); expect(JSON.stringify(snapshot(back))).toBe(JSON.stringify(snapshot(doc)));
    for (const bad of [{ rows: [{ name: 1 }] }, { view: 'x' }, { zero: null }, { rows: null }, { split: 0 }]) {
      const raw = JSON.parse(text); const list = raw.layouts[0].entities; Object.assign(list.find((e: { type: string }) => e.type === 'holes'), bad);
      expect(parse(JSON.stringify(raw)).layouts![0]!.entities.some((e) => e.type === 'holes')).toBe(false);
    }
    sel.replace([table().id]); type('USUN'); expect(JSON.parse(save(doc)).version).toBe(11);
  });

  it('DXF: tabela jest jednym blokiem, a numery stoją na rzucie', () => {
    put('', '300,280');
    const dxf = writeDxf(doc);
    expect(dxf).toContain('OTWORY_1');
    for (const n of ['A1', 'B1', 'B2', 'B3']) expect(dxf.split(/\r?\n/).filter((r) => r === n).length).toBe(2);
  });
});
