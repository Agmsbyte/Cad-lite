import { beforeEach, describe, expect, it } from 'vitest';
import { COMMANDS } from '../src/commands';
import { Drawing } from '../src/document/document';
import { boundsOf, explode, transform } from '../src/document/entity';
import { addLayout, resizeLayout } from '../src/document/layout';
import { PARTS_COLS, applyParts, numbersIn, partsCsv, partsOf, partsShape } from '../src/document/parts';
import { textBox } from '../src/document/strokeFont';
import { DEFAULT_SETTINGS, type Draft, type Entity, type LeaderEnt, MODEL, type PartsEnt } from '../src/document/types';
import { translation } from '../src/geometry/mat';
import { v } from '../src/geometry/vec';
import { CommandManager, Selection } from '../src/interaction/command';
import { pickAt } from '../src/interaction/pick';
import { View } from '../src/interaction/view';
import { readDxf } from '../src/io/dxfRead';
import { writeDxf } from '../src/io/dxfWrite';
import { parse, save, snapshot } from '../src/io/native';
import { layoutPage, sheetPage } from '../src/io/plot';

let doc: Drawing; let sel: Selection; let cad: CommandManager; let log: string[]; let asked: string[];
const type = (...rows: string[]) => rows.forEach((r) => cad.submit(r));
const state = () => JSON.stringify(snapshot(doc));
const balloon = (text: string, x = 0): Draft => ({ type: 'leader', tips: [v(x, 0)], at: v(x + 20, 20), text, look: 'circle' });
const add = (...d: Draft[]): Entity[] => doc.transact('t', (tx) => tx.addMany(d));
const list = (space = doc.active) => partsOf(doc, space)[0]!;
const numbers = (space?: number) => list(space).rows.map((r) => r[0]);
const note = (text: string) => [...doc.entities.values()].find((e): e is LeaderEnt => e.type === 'leader' && e.text === text)!;
const row = (pos: string, name = '', qty = '1', material = '') => [pos, name, qty, material, '', ''];
const fill = (...rows: string[][]) => doc.transact('dane', (tx) => tx.replace({ ...list(), rows }));
const sheet = () => { const l = doc.transact('a', (tx) => addLayout(doc, tx, {}, false)); doc.activate(l.id); return l; };
const table = (e: Partial<PartsEnt> = {}): PartsEnt => ({ id: 1, layer: '0', color: null, linetype: null, weight: null, type: 'parts', p: v(100, 50), cols: PARTS_COLS, rows: [row('1', 'Płyta'), row('2', 'Śruba')], up: true, ...e });

beforeEach(() => {
  doc = new Drawing(); sel = new Selection(doc); log = []; asked = [];
  const view = new View();
  view.width = 1000; view.height = 700; view.center = v(210, 148); view.scale = 2;
  doc.onNotice((m) => log.push(m));
  cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: (a) => asked.push(a), changed: () => {} }, COMMANDS);
});

describe('wygląd wykazu', () => {
  const s = DEFAULT_SETTINGS;
  const at = (e: PartsEnt, text: string) => partsShape(e, s).texts.find((t) => t.text === text)!;

  it('ma szerokość tabelki rysunkowej, nagłówek na dole i wiersze rosnące w górę', () => {
    const e = table();
    const { box } = partsShape(e, s);
    expect([box.minX, box.minY, box.maxX - box.minX]).toEqual([100, 50, 180]);
    expect(box.maxY).toBeCloseTo(50 + 7 + 6 + 6);
    expect(at(e, 'Nazwa części').p.y).toBeLessThan(at(e, 'Płyta').p.y);
    expect(at(e, 'Płyta').p.y).toBeLessThan(at(e, 'Śruba').p.y);
  });

  it('w dół: nagłówek na górze, a punkt wstawienia to lewy górny róg', () => {
    const e = table({ up: false });
    const { box } = partsShape(e, s);
    expect([box.minX, box.maxY]).toEqual([100, 50]);
    expect(at(e, 'Nazwa części').p.y).toBeGreaterThan(at(e, 'Płyta').p.y);
  });

  it('długa nazwa zawija się i podwyższa wiersz, a słowo bez spacji maleje; nic nie wychodzi z komórki', () => {
    const e = table({ rows: [row('1', 'Płyta podstawy spawana z żebrami usztywniającymi po obu stronach'), row('2', 'Konstantynopolitańczykowianeczkowskiego'.repeat(2)), row('3', 'Nit')] });
    const { box, texts } = partsShape(e, s);
    expect(box.maxY - box.minY).toBeGreaterThan(7 + 3 * 6 + 3);
    const [left, right] = [100 + PARTS_COLS[0]!.w, 100 + PARTS_COLS[0]!.w + PARTS_COLS[1]!.w];
    for (const t of texts.filter((x) => x.text.length > 12 && x.ha === 'left')) {
      const q = textBox(t);
      expect(Math.min(...q.map((p) => p.x))).toBeGreaterThanOrEqual(left);
      expect(Math.max(...q.map((p) => p.x))).toBeLessThanOrEqual(right);
    }
    for (const t of texts) for (const p of textBox(t)) { expect(p.y).toBeGreaterThanOrEqual(box.minY); expect(p.y).toBeLessThanOrEqual(box.maxY); }
  });

  it('klik w środku zaznacza, przesunięcie przenosi, rozbicie daje linie i teksty', () => {
    const [e] = add(table()) as [PartsEnt];
    expect(pickAt(doc, v(190, 60), 1)?.id).toBe(e.id);
    expect(boundsOf(transform(e, translation(v(5, 7))), doc).minX).toBe(105);
    const parts = explode(e, doc)!;
    expect(new Set(parts.map((d) => d.type))).toEqual(new Set(['line', 'text']));
    expect(parts.filter((d) => d.type === 'text')).toHaveLength(PARTS_COLS.length + 6);
  });
});

describe('komenda WYKAZ', () => {
  it('zbiera numery z kółek, ustawia się nad tabelką i otwiera okno', () => {
    sheet();
    add(balloon('2'), balloon('1', 50), balloon('10', 90), { ...balloon('Uwaga', 120), look: undefined } as Draft);
    type('WYKAZ', '');
    expect(numbers()).toEqual(['1', '2', '10']);
    expect(list()).toMatchObject({ p: v(230, 34), up: true, dock: true });
    expect(list().rows[0]).toEqual(row('1'));
    expect(asked).toEqual(['parts']);
    expect(sel.ids.has(list().id)).toBe(true);
    // Drugi wykaz na tym samym arkuszu nie powstaje; komenda otwiera istniejący.
    type('WYKAZ');
    expect(partsOf(doc, doc.active)).toHaveLength(1);
    expect(asked).toEqual(['parts', 'parts']);
  });

  it('w modelu pyta o miejsce i rysuje w dół', () => {
    add(balloon('1'));
    type('WYKAZ', '300,200');
    expect(list()).toMatchObject({ p: v(300, 200), up: false });
    expect(list().dock).toBeUndefined();
  });

  it('na arkuszu z rzutem modelu zbiera też numery z modelu', () => {
    add(balloon('1'), balloon('2'));
    const l = doc.transact('a', (tx) => addLayout(doc, tx));
    doc.activate(l.id);
    add(balloon('3'));
    expect([...numbersIn(doc, l.id)].sort()).toEqual(['1', '2', '3']);
    expect([...numbersIn(doc, MODEL)].sort()).toEqual(['1', '2']);
  });

  it('po zmianie formatu arkusza stoi nadal nad tabelką, a przesunięty ręcznie zostaje na miejscu', () => {
    const l = sheet();
    add(balloon('1'));
    type('WYKAZ', '');
    doc.transact('f', (tx) => resizeLayout(doc, tx, doc.layouts.get(l.id)!, { width: 594, height: 420 }));
    expect(list().p).toEqual(v(404, 34));
    sel.replace([list().id]);
    type('M', '0,0', '-10,20');
    expect(list().dock).toBeUndefined();
    doc.transact('f', (tx) => resizeLayout(doc, tx, doc.layouts.get(l.id)!, { width: 420, height: 297 }));
    expect(list().p).toEqual(v(394, 54));
  });
});

describe('wykaz i kółka zmieniają się razem', () => {
  beforeEach(() => {
    sheet();
    add(balloon('1'), balloon('2', 50));
    type('WYKAZ', '');
    fill(row('1', 'Płyta', '1', 'S355'), row('2'));
  });

  it('nowe kółko dodaje wiersz w tym samym kroku cofania', () => {
    const before = state();
    type('POZYCJA', '90,0', '110,20', '', '');
    expect(numbers()).toEqual(['1', '2', '3']);
    doc.undo();
    expect(state()).toBe(before);
  });

  it('zmiana numeru w kółku zmienia numer w wykazie, a dane zostają', () => {
    doc.transact('n', (tx) => tx.replace({ ...note('1'), text: '7' }));
    expect(list().rows).toEqual([row('2'), row('7', 'Płyta', '1', 'S355')]);
  });

  it('gdy ten sam numer mają dwa kółka, zmiana jednego dodaje pozycję zamiast zabierać tamtą', () => {
    add(balloon('1', 200));
    doc.transact('n', (tx) => tx.replace({ ...note('1'), text: '3' }));
    expect(numbers()).toEqual(['1', '2', '3']);
    expect(list().rows[0]![1]).toBe('Płyta');
  });

  it('usunięte kółko zabiera pusty wiersz, ale nie wpisane dane', () => {
    doc.transact('u', (tx) => { tx.erase(note('2').id); });
    expect(numbers()).toEqual(['1']);
    doc.transact('u', (tx) => { tx.erase(note('1').id); });
    expect(list().rows).toEqual([row('1', 'Płyta', '1', 'S355')]);
    expect(log.at(-1)).toContain('Pozycja 1');
  });

  it('zmiana numerów w oknie zmienia kółka, także przy zamianie miejscami', () => {
    const [a, b] = [note('1').id, note('2').id];
    const before = state();
    doc.transact('Wykaz części', (tx) => applyParts(doc, tx, list(), [{ from: '1', cells: row('2', 'Płyta') }, { from: '2', cells: row('1', 'Śruba') }, { from: null, cells: row('3', 'Smar') }], PARTS_COLS));
    expect(list().rows).toEqual([row('1', 'Śruba'), row('2', 'Płyta'), row('3', 'Smar')]);
    expect([a, b].map((id) => (doc.entities.get(id) as LeaderEnt).text)).toEqual(['2', '1']);
    doc.undo();
    expect(state()).toBe(before);
  });
});

describe('pliki', () => {
  const full = (): PartsEnt => table({ rows: [row('1', 'Płyta „żółta”\nspawana', '2', 'S355'), row('2', 'Śruba M12×40; ocynk', '8', '8.8')], size: 1.5 });

  it('własny format: ta sama treść, wersja 7 tylko z wykazem, a zepsute dane są pomijane', () => {
    add(balloon('1'));
    expect(JSON.parse(save(doc)).version).toBe(6);
    add(full());
    const text = save(doc);
    expect(JSON.parse(text).version).toBe(7);
    const d = new Drawing();
    d.load(parse(text));
    expect(partsOf(d, MODEL)).toEqual(partsOf(doc, MODEL));
    const raw = JSON.parse(text);
    raw.entities[1].rows[0].pop();
    d.load(parse(JSON.stringify(raw)));
    expect(partsOf(d, MODEL)).toHaveLength(0);
  });

  it('DXF: w innych programach blok z linii i tekstów, u nas znów wykaz', () => {
    add(full());
    const text = writeDxf(doc);
    const d = new Drawing();
    d.load(readDxf(text));
    expect([...d.entities.values()].map((e) => e.type)).toEqual(['parts']);
    const [a, b] = [partsOf(d, MODEL)[0]!, list()];
    expect([a.rows, a.cols, a.up, a.size, a.p]).toEqual([b.rows, b.cols, b.up, b.size, b.p]);
    expect(d.blocks.size).toBe(0);
    // Ktoś zmienił treść w innym programie: liczy się to, co widać.
    d.load(readDxf(text.replace('8.8', '10.9')));
    expect([...d.entities.values()].map((e) => e.type)).toEqual(['insert']);
  });

  it('CSV otwiera się w polskim Excelu: średniki, polskie znaki, cudzysłowy, bez formuł', () => {
    const csv = partsCsv(table({ rows: [row('1', 'Płyta „A”\nspawana', '2'), row('2', 'Śruba; "długa"'), row('3', '=1+1'), row('4', '-')] }));
    expect(csv.startsWith('\uFEFFPoz.;Nazwa części;Szt.')).toBe(true);
    const lines = csv.split('\r\n');
    expect(lines[1]).toBe('1;Płyta „A” spawana;2;;;');
    expect(lines[2]).toBe('2;"Śruba; ""długa""";1;;;');
    expect(lines[3]).toBe("3;'=1+1;1;;;");
    expect(lines[4]).toBe('4;-;1;;;');
  });

  it('trafia na wydruk modelu i arkusza', () => {
    const l = sheet();
    add(balloon('1'));
    type('WYKAZ', '');
    const plain = new Drawing();
    const before = sheetPage(plain, { ...l, frame: true }).lines.length;
    expect(sheetPage(doc, doc.layouts.get(l.id)!).lines.length).toBeGreaterThan(before + 20);
    doc.activate(MODEL);
    add(full());
    expect(layoutPage(doc, { paper: 'A3', landscape: true, scale: 1, center: v(200, 60), mono: false, frame: false, title: '', author: '', date: '' }).lines.length).toBeGreaterThan(50);
  });
});
