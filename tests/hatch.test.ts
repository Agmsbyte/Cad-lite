import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COMMANDS } from '../src/commands';
import { copyToClipboard } from '../src/commands/modify';
import { Drawing } from '../src/document/document';
import { measure, transform } from '../src/document/entity';
import { attached } from '../src/document/hatch';
import { addLayout, duplicateLayout } from '../src/document/layout';
import { sampleDrawing } from '../src/document/sample';
import { type Draft, type Entity, type EntityId, type HatchEnt, MODEL } from '../src/document/types';
import { translation } from '../src/geometry/mat';
import { type Vec, v } from '../src/geometry/vec';
import { CommandManager, Selection } from '../src/interaction/command';
import { pickAt } from '../src/interaction/pick';
import { View } from '../src/interaction/view';
import { readDxf } from '../src/io/dxfRead';
import { writeDxf } from '../src/io/dxfWrite';
import { parse, save, snapshot } from '../src/io/native';

let doc: Drawing;
let sel: Selection;
let cad: CommandManager;
let log: string[];
const type = (...rows: string[]) => rows.forEach((r) => cad.submit(r));
const all = () => [...doc.entities.values()];
const hatches = () => all().filter((e): e is HatchEnt => e.type === 'hatch').sort((a, b) => a.id - b.id);
const area = (h = hatches()[0]!) => measure(h, doc)!.area!;
const add = (...d: Draft[]): Entity[] => doc.transact('t', (tx) => tx.addMany(d));
const line = (x1: number, y1: number, x2: number, y2: number): Draft => ({ type: 'line', a: v(x1, y1), b: v(x2, y2) });
const box = (x: number, y: number, w: number, h: number): Draft => ({ type: 'polyline', closed: true, pts: [v(x, y), v(x + w, y), v(x + w, y + h), v(x, y + h)] });
const circle = (x: number, y: number, r: number): Draft => ({ type: 'circle', c: v(x, y), r });
const hatch = (x: number, y: number) => type('H', `${x},${y}`, '');
const move = (dx: number, dy: number, ...ids: EntityId[]) => { sel.replace(ids); type('M', '0,0', `${dx},${dy}`); sel.clear(); };
const set = (e: Entity) => doc.transact('zmiana', (tx) => tx.replace(e));
const pick = (p: Vec) => { const ask = cad.ask!; cad.answer({ t: 'pick', e: pickAt(doc, p, 0.5, ask.kind === 'pick' ? ask.accept : undefined)!, p }); };
const state = () => JSON.stringify(snapshot(doc));

beforeEach(() => {
  doc = new Drawing();
  sel = new Selection(doc);
  log = [];
  const view = new View();
  view.width = view.height = 4000;
  cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: () => {}, changed: () => {} }, COMMANDS);
  doc.onNotice((m) => log.push(m));
});

describe('kreskowanie podąża za obrysem', () => {
  it('zmiana prostokąta i wyspy przelicza je w tym samym kroku undo', () => {
    const [r, c] = add(box(0, 0, 100, 50), circle(30, 25, 10));
    hatch(80, 10);
    expect(hatches()[0]!.assoc).toEqual([r!.id, c!.id]);
    expect(area()).toBeCloseTo(5000 - Math.PI * 100);
    const before = state();
    set({ ...(r as Extract<Entity, { type: 'polyline' }>), pts: [v(0, 0), v(200, 0), v(200, 50), v(0, 50)] });
    expect(area()).toBeCloseTo(10000 - Math.PI * 100);
    set({ ...(c as Extract<Entity, { type: 'circle' }>), r: 20 });
    expect(area()).toBeCloseTo(10000 - Math.PI * 400);
    doc.undo();
    doc.undo();
    expect(state()).toBe(before);
    doc.redo();
    expect(area()).toBeCloseTo(10000 - Math.PI * 100);
  });
  it('cztery osobne linie: przesunięcie jednej, a otwarty obrys czeka na zamknięcie', () => {
    const [, right] = add(line(-10, 0, 150, 0), line(100, -10, 100, 60), line(-10, 50, 150, 50), line(0, -10, 0, 60));
    hatch(50, 25);
    move(20, 0, right!.id);
    expect(area()).toBeCloseTo(6000);
    move(100, 0, right!.id);
    expect(area()).toBeCloseTo(6000);
    expect(hatches()[0]!.assoc).toHaveLength(4);
    move(-150, 0, right!.id);
    expect(area()).toBeCloseTo(70 * 50);
  });
  it('przesunięcie, obrót i skala całości: razem z kreskowaniem i bez niego', () => {
    const ids = add(line(0, 0, 100, 0), line(100, 0, 100, 50), line(100, 50, 0, 50), line(0, 50, 0, 0)).map((e) => e.id);
    hatch(50, 25);
    const at = () => hatches()[0]!.loops[0]!.pts.map((p) => p.x);
    move(1000, 0, ...ids);
    expect(Math.min(...at())).toBeCloseTo(1000);
    move(1000, 0, ...ids, hatches()[0]!.id);
    expect(Math.min(...at())).toBeCloseTo(2000);
    expect(hatches()[0]!.assoc).toEqual(ids);
    sel.replace(ids);
    type('RO', '2000,0', '90');
    expect(Math.min(...at())).toBeCloseTo(1950);
    sel.replace(ids);
    type('SC', '2000,0', 'P', '2');
    expect(area()).toBeCloseTo(20000);
  });
  it('z dwóch sąsiednich pól wybiera właściwe, nawet gdy zamienią się miejscami', () => {
    const [r, mid] = add(box(0, 0, 100, 50), line(50, 0, 50, 50));
    hatch(20, 25);
    move(30, 0, mid!.id);
    expect(area()).toBeCloseTo(80 * 50);
    // Cały obrys przesuwa się o szerokość pola: na starym miejscu leży teraz sąsiad.
    move(-80, 0, r!.id, mid!.id);
    expect(Math.max(...hatches()[0]!.loops[0]!.pts.map((p) => p.x))).toBeCloseTo(0);
    expect(area()).toBeCloseTo(80 * 50);
    // Przedłużenie linii daleko poza pole niczego nie zmienia.
    set({ ...(doc.entities.get(mid!.id) as Extract<Entity, { type: 'line' }>), b: v(0, 5000) });
    expect(area()).toBeCloseTo(80 * 50);
  });
  it('wyspa wysunięta na zewnątrz przestaje być otworem i wraca, gdy ją wsunąć', () => {
    const [, c] = add(box(0, 0, 100, 50), circle(30, 25, 10));
    hatch(80, 10);
    move(500, 0, c!.id);
    expect(area()).toBeCloseTo(5000);
    move(-460, 0, c!.id);
    expect(area()).toBeCloseTo(5000 - Math.PI * 100);
  });
});

describe('edycja obrysu komendami', () => {
  it('usunięcie wyspy wypełnia otwór, usunięcie boku zrywa powiązanie z komunikatem', () => {
    const [, , , , c] = add(line(0, 0, 100, 0), line(100, 0, 100, 50), line(100, 50, 0, 50), line(0, 50, 0, 0), circle(30, 25, 10));
    hatch(80, 10);
    sel.replace([c!.id]);
    type('E');
    expect(area()).toBeCloseTo(5000);
    expect(hatches()[0]!.assoc).toHaveLength(4);
    sel.replace([all()[0]!.id]);
    type('E');
    expect(area()).toBeCloseTo(5000);
    expect(hatches()[0]!.assoc).toBeUndefined();
    expect(log.at(-1)).toContain('straciło powiązanie');
  });
  it('usunięcie obrysu zewnętrznego nie przenosi kreskowania do wyspy', () => {
    const [r] = add(box(0, 0, 100, 50), circle(30, 25, 10));
    hatch(80, 10);
    const { loops } = hatches()[0]!;
    sel.replace([r!.id]);
    type('E');
    expect(hatches()[0]!.loops).toEqual(loops);
    expect(hatches()[0]!.assoc).toBeUndefined();
    expect(log.at(-1)).toContain('straciło powiązanie');
  });
  it('przesunięcie samego obrysu zewnętrznego zabiera kreskowanie, a wyspę zostawia', () => {
    const [r, c] = add(box(0, 0, 100, 50), circle(30, 25, 10));
    hatch(80, 10);
    move(500, 0, r!.id);
    expect(area()).toBeCloseTo(5000);
    expect(Math.min(...hatches()[0]!.loops[0]!.pts.map((p) => p.x))).toBeCloseTo(500);
    move(500, 0, c!.id);
    expect(area()).toBeCloseTo(5000 - Math.PI * 100);
  });
  it('zaokrąglenie narożnika dwóch linii dołącza nowy łuk do obrysu', () => {
    add(line(0, 0, 100, 0), line(100, 0, 100, 50), line(100, 50, 0, 50), line(0, 50, 0, 0));
    hatch(50, 25);
    type('F', 'R', '10');
    pick(v(50, 0)); pick(v(100, 25));
    expect(area()).toBeCloseTo(5000 - 100 + 25 * Math.PI);
    expect(hatches()[0]!.assoc).toHaveLength(5);
    // Kolejna zmiana też działa, bo łuk należy już do obrysu.
    move(0, 10, all().find((e) => e.type === 'line' && e.a.y === 50 && e.b.y === 50)!.id);
    expect(hatches()[0]!.assoc).toHaveLength(5);
  });
  it('utnij: kreskowanie trzyma się swojego pola, a nie większego sąsiada', () => {
    add(box(0, 0, 100, 50), line(50, -30, 50, 80), line(-20, 60, 120, 60));
    hatch(20, 25);
    type('TR');
    pick(v(50, 70));
    type('');
    expect(area()).toBeCloseTo(2500);
    expect(hatches()[0]!.assoc!.every((id) => doc.entities.has(id))).toBe(true);
  });
  it('rozbij i połącz: powiązanie przechodzi na nowe obiekty', () => {
    const [r] = add(box(0, 0, 100, 50));
    hatch(50, 25);
    sel.replace([r!.id]);
    type('X');
    expect(hatches()[0]!.assoc).toHaveLength(4);
    sel.replace(all().filter((e) => e.type === 'line').map((e) => e.id));
    type('J');
    expect(hatches()[0]!.assoc).toHaveLength(1);
    expect(area()).toBeCloseTo(5000);
  });
  it('przesunięcie samego kreskowania zrywa powiązanie, a zmiana wzoru nie', () => {
    add(box(0, 0, 100, 50));
    hatch(50, 25);
    set({ ...hatches()[0]!, scale: 3 });
    expect(hatches()[0]!.assoc).toHaveLength(1);
    move(5, 5, hatches()[0]!.id);
    expect(hatches()[0]!.assoc).toBeUndefined();
    const again = attached(doc, transform(hatches()[0]!, translation(v(-5, -5))))!;
    expect(again.assoc).toHaveLength(1);
    // Zatwierdzenie nie może pomylić ponownego powiązania z przesunięciem samego kreskowania.
    log = [];
    set(again);
    expect(hatches()[0]!.assoc).toHaveLength(1);
    expect(log).toEqual([]);
  });
  it('opcja „Powiązane” i kreskowanie wskazanych obiektów', () => {
    const [r] = add(box(0, 0, 100, 50));
    type('H', 'P', '50,25', '');
    expect(hatches()[0]!.assoc).toBeUndefined();
    type('H', 'P', 'O');
    sel.replace([r!.id]);
    type('', '');
    expect(hatches()[1]!.assoc).toEqual([r!.id]);
  });
});

describe('kopie, bloki i arkusze', () => {
  const setup = () => { const [r] = add(box(0, 0, 100, 50)); hatch(50, 25); return r!; };
  const stretch = (id: EntityId) => { const e = doc.entities.get(id) as Extract<Entity, { type: 'polyline' }>; set({ ...e, pts: e.pts.map((p, i) => (i === 1 || i === 2 ? { ...p, x: p.x + 100 } : p)) }); };
  it('kopia razem z obrysem trzyma się kopii, a kopia samego kreskowania jest wolna', () => {
    const r = setup();
    sel.replace([r.id, hatches()[0]!.id]);
    type('CO', '0,0', '0,100', '');
    sel.replace([hatches()[0]!.id]);
    type('CO', '0,0', '0,300', '');
    const [h0, h1, h2] = hatches();
    expect(h1!.assoc).toHaveLength(1);
    expect(h1!.assoc).not.toEqual(h0!.assoc);
    expect(h2!.assoc).toBeUndefined();
    stretch(h1!.assoc![0]!);
    expect(hatches().map((h) => Math.round(area(h)))).toEqual([5000, 10000, 5000]);
  });
  it('wklejenie, lustro i szyk zachowują powiązania', () => {
    const r = setup();
    sel.replace([r.id, hatches()[0]!.id]);
    copyToClipboard({ doc, selection: sel });
    type('PASTECLIP', '500,0');
    sel.replace([r.id, hatches()[0]!.id]);
    type('MI', '0,-10', '1,-10', 'N');
    for (const h of hatches()) expect(doc.entities.has(h.assoc![0]!)).toBe(true);
    expect(new Set(hatches().map((h) => h.assoc![0])).size).toBe(3);
  });
  it('w bloku: edycja w miejscu przelicza kreskowanie, a rozbicie odtwarza powiązanie', () => {
    const r = setup();
    type('B', 'Płyta');
    sel.replace([r.id, hatches()[0]!.id]);
    type('', '0,0');
    type('I', 'Płyta', '300,0', '');
    sel.replace([all()[0]!.id]);
    type('BEDIT');
    stretch(all().find((e) => e.type === 'polyline')!.id);
    expect(area()).toBeCloseTo(10000);
    type('BCLOSE', 'Z');
    const def = doc.blocks.get('Płyta')!.entities;
    const inside = def.find((e): e is HatchEnt => e.type === 'hatch')!;
    expect(area(inside)).toBeCloseTo(10000);
    expect(def.some((e) => e.id === inside.assoc![0])).toBe(true);
    sel.replace([all()[1]!.id]);
    type('X');
    stretch(hatches()[0]!.assoc![0]!);
    expect(area()).toBeCloseTo(15000);
  });
  it('obrysem może być blok: zmiana definicji odświeża kreskowanie obok', () => {
    const [r] = add(box(0, 0, 100, 50));
    type('B', 'Ramka');
    sel.replace([r!.id]);
    type('', '0,0');
    hatch(50, 25);
    expect(doc.entities.get(hatches()[0]!.assoc![0]!)!.type).toBe('insert');
    doc.transact('definicja', (tx) => tx.setBlock({ ...doc.blocks.get('Ramka')!, entities: [{ ...r!, pts: [v(0, 0), v(200, 0), v(200, 50), v(0, 50)] } as Entity] }));
    expect(area()).toBeCloseTo(10000);
    // Edycja w miejscu zdejmuje wstawienie na chwilę, a potem je oddaje.
    sel.replace([all().find((e) => e.type === 'insert')!.id]);
    type('BEDIT', 'BCLOSE', 'O');
    expect(hatches()[0]!.assoc!.map((id) => doc.entities.get(id)!.type)).toEqual(['insert']);
  });
  it('powielony arkusz ma własne powiązania', () => {
    const l = doc.transact('a', (tx) => addLayout(doc, tx));
    doc.activate(l.id);
    const [r] = add(box(50, 50, 40, 20));
    hatch(60, 60);
    const copy = doc.transact('k', (tx) => duplicateLayout(doc, tx, l.id))!;
    const h = [...doc.entitiesOf(copy.id).values()].find((e): e is HatchEnt => e.type === 'hatch')!;
    expect(h.assoc).toHaveLength(1);
    expect(h.assoc).not.toEqual([r!.id]);
    expect(doc.entitiesOf(copy.id).has(h.assoc![0]!)).toBe(true);
    expect(doc.entitiesOf(MODEL).size).toBe(0);
  });
});

describe('zapis i odporność', () => {
  it('powiązania przechodzą przez plik i działają po wczytaniu', () => {
    sampleDrawing(doc);
    const again = new Drawing();
    again.load(parse(save(doc)));
    expect(snapshot(again)).toEqual(snapshot(doc));
    const linked = [...again.entities.values()].filter((e): e is HatchEnt => e.type === 'hatch');
    expect(linked.every((h) => h.assoc!.length > 0)).toBe(true);
  });
  it('DXF: powiązania w modelu, w bloku i na arkuszu wracają i działają', () => {
    add(box(0, 0, 100, 50), circle(30, 25, 10));
    hatch(80, 10);
    const [r, h] = add(box(0, 200, 10, 10), { type: 'hatch', loops: [{ closed: true, pts: [v(0, 200), v(10, 200), v(10, 210), v(0, 210)] }], pattern: 'SOLID', scale: 1, angle: 0 });
    set({ ...(h as HatchEnt), assoc: [r!.id] });
    type('B', 'Znak');
    sel.replace([r!.id, h!.id]);
    type('', '0,200');
    const l = doc.transact('a', (tx) => addLayout(doc, tx));
    doc.activate(l.id);
    add(box(50, 50, 40, 20));
    hatch(60, 60);
    doc.activate(MODEL);
    const text = writeDxf(doc);
    expect(text.split('{ACAD_REACTORS')).toHaveLength(5);
    const again = new Drawing();
    again.load(readDxf(text));
    const [main] = [...again.entities.values()].filter((e): e is HatchEnt => e.type === 'hatch');
    expect(main!.assoc!.map((id) => again.entities.get(id)!.type).sort()).toEqual(['circle', 'polyline']);
    const def = again.blocks.get('Znak')!.entities;
    expect((def.find((e) => e.type === 'hatch') as HatchEnt).assoc).toEqual([def.find((e) => e.type === 'polyline')!.id]);
    const paper = [...again.entitiesOf(again.layoutList[0]!.id).values()];
    expect((paper.find((e) => e.type === 'hatch') as HatchEnt).assoc).toHaveLength(1);
    const c = [...again.entities.values()].find((e) => e.type === 'circle') as Extract<Entity, { type: 'circle' }>;
    again.transact('r', (tx) => tx.replace({ ...c, r: 20 }));
    expect(measure([...again.entities.values()].find((e) => e.type === 'hatch')!, again)!.area).toBeCloseTo(5000 - Math.PI * 400);
  });
  it('DXF: powiązanie, z którego nie wychodzi zapisany obrys, jest odrzucane', () => {
    const [r] = add(box(0, 0, 100, 50));
    hatch(50, 25);
    doc.transact('psuję', (tx) => { tx.replace({ ...hatches()[0]!, loops: [{ closed: true, pts: [v(500, 0), v(600, 0), v(600, 50)] }] }); tx.replace(r!); });
    const bad = { ...hatches()[0]!, assoc: [r!.id] };
    doc.load({ ...snapshot(doc), entities: [r!, bad] });
    const read = readDxf(writeDxf(doc));
    expect(read.entities.find((e): e is HatchEnt => e.type === 'hatch')!.assoc).toBeUndefined();
    expect(read.notes!.join()).toContain('Kreskowania (1) wczytano bez powiązania');
  });
  it('losowe zmiany nigdy nie zostawiają powiązań z nieistniejącymi obiektami, a undo wraca co do bajta', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let s = 11;
    const r = (n: number) => { s = (s * 1103515245 + 12345) % 2147483648; return s % n; };
    add(box(0, 0, 300, 200), line(100, -50, 120, 250), line(-50, 100, 350, 90), circle(200, 140, 30), circle(60, 50, 20), { type: 'ellipse', c: v(220, 50), major: v(40, 5), ratio: 0.5, t0: 0, t1: 2 * Math.PI });
    for (const [x, y] of [[10, 10], [60, 50], [290, 10], [150, 150], [200, 140]]) hatch(x!, y!);
    expect(hatches()).toHaveLength(5);
    const states = [state()];
    for (let k = 0; k < 150; k++) {
      const list = all();
      const e = list[r(list.length)]!;
      doc.transact(`k${k}`, (tx) => {
        const op = r(6);
        if (op < 4) tx.replace(transform(e, translation(v(r(60) - 30, r(60) - 30))));
        else if (op === 4) tx.add(line(r(300), r(200), r(300), r(200)));
        else if (list.length > 8) tx.erase(e.id);
      });
      for (const h of hatches()) for (const id of h.assoc ?? []) expect(doc.entities.has(id)).toBe(true);
      if (state() !== states.at(-1)) states.push(state());
    }
    for (let i = states.length - 1; i >= 0; i--) { expect(state()).toBe(states[i]); if (i) doc.undo(); }
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
