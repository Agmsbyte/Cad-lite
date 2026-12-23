import { beforeEach, describe, expect, it } from 'vitest';
import { COMMANDS } from '../src/commands';
import { copyToClipboard } from '../src/commands/modify';
import { dependsOn, settled } from '../src/document/blockEdit';
import { Drawing } from '../src/document/document';
import { boundsOf } from '../src/document/entity';
import { DEFAULT_LAYER, type Draft, type Entity, type InsertEnt } from '../src/document/types';
import { v } from '../src/geometry/vec';
import { CommandManager, Selection } from '../src/interaction/command';
import { pickAt } from '../src/interaction/pick';
import { View } from '../src/interaction/view';
import { parse, save, snapshot } from '../src/io/native';

let doc: Drawing;
let sel: Selection;
let cad: CommandManager;
let log: string[];
const type = (...rows: string[]) => rows.forEach((r) => cad.submit(r));
const all = () => [...doc.entities.values()];
const inserts = () => all().filter((e): e is InsertEnt => e.type === 'insert');
const work = () => all().filter((e) => doc.inScope(e));
const put = (x: number, more: Partial<InsertEnt> = {}): Draft => ({ type: 'insert', block: 'Znak', p: v(x, 0), sx: 1, sy: 1, rot: 0, ...more });
const edit = (i = 0) => { sel.replace([inserts()[i]!.id]); type('BEDIT'); };
const state = () => JSON.stringify(snapshot(doc));

beforeEach(() => {
  doc = new Drawing();
  sel = new Selection(doc);
  log = [];
  cad = new CommandManager({ doc, view: new View(), selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: () => {}, changed: () => {} }, COMMANDS);
  const common = { layer: '0', color: null, linetype: null, weight: null };
  doc.transact('start', (tx) => {
    tx.setBlock({ name: 'Znak', base: v(1, 1), entities: [
      { id: doc.newId(), type: 'circle', c: v(1, 1), r: 2, ...common },
      { id: doc.newId(), type: 'line', a: v(1, 1), b: v(4, 1), ...common },
    ] });
    tx.addMany([put(0, { rot: 0.7, sx: 3, sy: 3 }), put(100), put(200, { sy: -1 }), { type: 'line', a: v(-50, -50), b: v(300, -50) }]);
  });
});

describe('edycja bloku w miejscu', () => {
  it('zapis zmienia wszystkie wstawienia, a edytowane wraca na swoje miejsce', () => {
    const before = inserts();
    edit(1);
    expect(work().map((e) => e.type)).toEqual(['circle', 'line']);
    expect(inserts()).toHaveLength(2);
    type('C', '100,20', '5');
    type('BCLOSE', 'Z');
    expect(doc.session).toBeNull();
    expect(inserts().sort((a, b) => a.id - b.id)).toEqual(before);
    expect(doc.blocks.get('Znak')!.entities[2]).toMatchObject({ type: 'circle', c: { x: 1, y: 21 }, r: 5 });
    // Obrys w indeksie uwzględnia nową zawartość; lustrzane wstawienie rośnie w dół.
    expect(doc.boxOf(before[1]!.id)!.maxY).toBeCloseTo(25);
    expect(doc.boxOf(before[2]!.id)!.minY).toBeCloseTo(-25);
  });
  it('nietknięte obiekty wracają do definicji bez zmiany choćby jednego bitu', () => {
    const { entities } = doc.blocks.get('Znak')!;
    edit(0);
    type('PO', '5,5', '', 'BCLOSE', 'Z');
    const after = doc.blocks.get('Znak')!.entities;
    expect(after[0]).toBe(entities[0]);
    expect(after[1]).toBe(entities[1]);
    expect(after).toHaveLength(3);
  });
  it('zmiana w obróconym i powiększonym wstawieniu trafia do układu bloku', () => {
    edit(0);
    const line = work().find((e) => e.type === 'line')!;
    sel.replace([line.id]);
    // 3 jednostki rysunku wzdłuż obrotu to 1 jednostka bloku.
    type('M', '0,0', `${3 * Math.cos(0.7)},${3 * Math.sin(0.7)}`, 'BCLOSE', 'Z');
    const moved = doc.blocks.get('Znak')!.entities.find((e) => e.type === 'line') as Extract<Entity, { type: 'line' }>;
    expect(moved.a.x).toBeCloseTo(2, 10);
    expect(moved.a.y).toBeCloseTo(1, 10);
    expect(moved.b.x).toBeCloseTo(5, 10);
  });
  it('odrzucenie przywraca rysunek', () => {
    const before = state();
    edit(1);
    type('C', '100,20', '5');
    sel.replace([work()[0]!.id]);
    type('E', 'BCLOSE', 'O');
    expect(state()).toBe(before);
  });
  it('cofanie i ponawianie przechodzi przez początek i koniec edycji', () => {
    const start = state();
    edit(1);
    type('C', '100,20', '5', 'BCLOSE', 'Z');
    const end = state();
    doc.undo();
    expect(doc.session?.block).toBe('Znak');
    expect(work()).toHaveLength(3);
    doc.undo();
    expect(work()).toHaveLength(2);
    doc.undo();
    expect(doc.session).toBeNull();
    expect(state()).toBe(start);
    while (doc.redo());
    expect(doc.session).toBeNull();
    expect(state()).toBe(end);
  });
  it('reszta rysunku jest chroniona', () => {
    edit(1);
    const outside = all().find((e) => !doc.inScope(e) && e.type === 'line')!;
    expect(doc.isEditable(outside)).toBe(false);
    type('E', 'W');
    expect(work()).toHaveLength(0);
    expect(doc.entities.has(outside.id)).toBe(true);
    type('BCLOSE', 'Z');
    expect(log.at(-1)).toContain('nie może być pusty');
    expect(doc.session).not.toBeNull();
    type('BCLOSE', 'O');
    expect(doc.blocks.get('Znak')!.entities).toHaveLength(2);
  });
  it('rozciągnięte wstawienie zostawia okrąg okręgiem i zachowuje swoje skale', () => {
    doc.transact('r', (tx) => tx.add(put(400, { sx: 2, sy: 5, rot: 0.3 })));
    const stretched = inserts()[3]!;
    edit(3);
    expect(work()[0]).toMatchObject({ type: 'circle' });
    const c = work()[0] as Extract<Entity, { type: 'circle' }>;
    expect(c.r).toBeCloseTo(4);
    doc.transact('promień', (tx) => tx.replace({ ...c, r: 6 }));
    type('BCLOSE', 'Z');
    expect(doc.blocks.get('Znak')!.entities[0]).toMatchObject({ type: 'circle' });
    expect((doc.blocks.get('Znak')!.entities[0] as typeof c).r).toBeCloseTo(3);
    expect(doc.entities.get(stretched.id)).toEqual(stretched);
  });
  it('blok nie może zawierać sam siebie, także pośrednio', () => {
    doc.transact('b', (tx) => tx.setBlock({ name: 'Zestaw', base: v(0, 0), entities: [{ ...(put(0) as InsertEnt), id: doc.newId(), layer: '0', color: null, linetype: null, weight: null }] }));
    expect(dependsOn(doc.blocks, 'Zestaw', 'Znak')).toBe(true);
    expect(dependsOn(doc.blocks, 'Znak', 'Zestaw')).toBe(false);
    sel.replace([inserts()[1]!.id]);
    copyToClipboard({ doc, selection: sel });
    edit(1);
    type('I');
    expect(log.at(-1)).toContain('Nie ma innych bloków');
    type('PASTECLIP', '50,50');
    expect(work()).toHaveLength(2);
    // Gdyby coś obeszło komendy, zapis i tak odmówi.
    doc.transact('na siłę', (tx) => tx.add({ ...put(5), block: 'Zestaw' } as Draft));
    type('BCLOSE', 'Z');
    expect(log.at(-1)).toContain('sam siebie');
    expect(settled(doc).blocks.find((b) => b.name === 'Znak')!.entities).toHaveLength(2);
  });
  it('blok zagnieżdżony w edytowanym można dodać i zapisać', () => {
    doc.transact('b', (tx) => tx.setBlock({ name: 'Kropka', base: v(0, 0), entities: [{ id: doc.newId(), type: 'circle', c: v(0, 0), r: 1, layer: '0', color: null, linetype: null, weight: null }] }));
    edit(1);
    type('I', 'Kropka', '110,0', '', 'BCLOSE', 'Z');
    expect(doc.blocks.get('Znak')!.entities.map((e) => e.type)).toEqual(['circle', 'line', 'insert']);
    expect(boundsOf(inserts().find((e) => e.p.x === 100)!, doc).maxX).toBeCloseTo(111);
  });
  it('blok bez wstawień edytuje się w swoim układzie', () => {
    doc.transact('b', (tx) => inserts().forEach((e) => tx.erase(e.id)));
    cad.vars['editBlock'] = 'Znak';
    type('BEDIT');
    expect(work()[0]).toMatchObject({ c: { x: 1, y: 1 }, r: 2 });
    type('PO', '9,9', '', 'BCLOSE', 'Z');
    expect(inserts()).toHaveLength(0);
    expect(doc.blocks.get('Znak')!.entities).toHaveLength(3);
  });
  it('plik zapisany w trakcie edycji zawiera zmiany i całe wstawienie', () => {
    edit(1);
    type('C', '100,20', '5');
    const data = parse(save(doc));
    expect(data.blocks[0]!.entities).toHaveLength(3);
    expect(data.entities.filter((e) => e.type === 'insert')).toHaveLength(3);
    expect(data.entities).toHaveLength(4);
    const again = new Drawing();
    again.load(data);
    expect(again.session).toBeNull();
    const ids = [...again.entities.keys(), ...[...again.blocks.values()].flatMap((b) => b.entities.map((e) => e.id))];
    expect(new Set(ids).size).toBe(ids.length);
  });
  it('zablokowana warstwa i druga edycja naraz są odrzucane', () => {
    edit(1);
    type('BEDIT');
    expect(log.at(-1)).toContain('Trwa edycja');
    type('BCLOSE', 'O');
    doc.transact('l', (tx) => tx.setLayer({ ...DEFAULT_LAYER, locked: true }));
    type('BEDIT');
    cad.answer({ t: 'pick', e: pickAt(doc, v(102, 0), 0.5)!, p: v(102, 0) });
    expect(doc.session).toBeNull();
    expect(log.at(-1)).toContain('zablokowanej');
  });
});
