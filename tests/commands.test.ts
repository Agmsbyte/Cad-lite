import { beforeEach, describe, expect, it } from 'vitest';
import { COMMANDS } from '../src/commands';
import { Drawing } from '../src/document/document';
import type { Draft, Entity } from '../src/document/types';
import { CommandManager, Selection, parseNumber, parsePoint } from '../src/interaction/command';
import { pickAt, pickBox } from '../src/interaction/pick';
import { constrain, findSnap, type SnapKind } from '../src/interaction/snap';
import { gripsOf } from '../src/interaction/grips';
import { View } from '../src/interaction/view';
import { TAU, type Vec, dist, v } from '../src/geometry/vec';
import { measure } from '../src/document/entity';

let doc: Drawing;
let sel: Selection;
let cad: CommandManager;
let log: string[];

beforeEach(() => {
  doc = new Drawing();
  sel = new Selection(doc);
  log = [];
  const view = new View();
  cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: (a) => log.push(`ui:${a}`), changed: () => {} }, COMMANDS);
});

const all = () => [...doc.entities.values()];
const of = <T extends Entity['type']>(t: T) => all().filter((e): e is Extract<Entity, { type: T }> => e.type === t);
/** Wpisuje kolejne wiersze jak użytkownik w linii komend. */
const type = (...rows: string[]) => rows.forEach((r) => cad.submit(r));
const add = (...d: Draft[]) => doc.transact('t', (tx) => tx.addMany(d));
const pick = (p: Vec) => { const ask = cad.ask!; const e = pickAt(doc, p, 0.5, ask.kind === 'pick' ? ask.accept : undefined); if (!e) throw new Error(`nic pod ${p.x},${p.y}`); cad.answer({ t: 'pick', e, p }); };
const line = (x1: number, y1: number, x2: number, y2: number): Draft => ({ type: 'line', a: v(x1, y1), b: v(x2, y2) });

describe('linia komend', () => {
  it('rozumie współrzędne bezwzględne, względne, biegunowe i samą długość', () => {
    expect(parsePoint('10,20', null)).toEqual({ x: 10, y: 20 });
    expect(parsePoint('1,5;2,5', null)).toEqual({ x: 1.5, y: 2.5 });
    expect(parsePoint('@5,-5', v(10, 10))).toEqual({ x: 15, y: 5 });
    expect(dist(parsePoint('@10<90', v(1, 1))!, v(1, 11))).toBeLessThan(1e-9);
    expect(dist(parsePoint('50', v(0, 0), v(3, 4))!, v(30, 40))).toBeLessThan(1e-9);
    expect(parsePoint('abc', v(0, 0), v(1, 1))).toBeNull();
    expect(parseNumber('2,5')).toBe(2.5);
    expect(parseNumber('2.5.1')).toBeNull();
  });
  it('nieznana komenda daje komunikat', () => { type('BZDURA'); expect(log[0]).toContain('BZDURA'); });
  it('Enter powtarza ostatnią komendę', () => { type('C', '0,0', '5', ''); expect(cad.active?.name).toBe('CIRCLE'); });
  it('komenda przezroczysta wraca do przerwanej', () => {
    type('L', '0,0', "'DIST", '0,0', '3,4');
    expect(log.at(-1)).toContain('Odległość 5');
    expect(cad.active?.name).toBe('LINE');
    type('10,0', '');
    expect(of('line')).toHaveLength(1);
  });
});

describe('rysowanie', () => {
  it('LINE: ciąg, cofnięcie i zamknięcie w jednym kroku undo', () => {
    type('L', '0,0', '10,0', '10,10', '99,99', 'C', 'Z');
    expect(of('line')).toHaveLength(3);
    expect(of('line')[2]).toMatchObject({ a: { x: 10, y: 10 }, b: { x: 0, y: 0 } });
    doc.undo();
    expect(all()).toHaveLength(0);
  });
  it('LINE: Esc zostawia narysowane odcinki, a MOVE przywraca stan', () => {
    type('L', '0,0', '10,0');
    cad.cancel();
    expect(of('line')).toHaveLength(1);
    sel.replace([all()[0]!.id]);
    type('M', '0,0');
    cad.cancel();
    expect(of('line')[0]!.a).toEqual({ x: 0, y: 0 });
    doc.undo();
    expect(all()).toHaveLength(0);
  });
  it('okrąg: promień, średnica, 2 i 3 punkty', () => {
    type('C', '0,0', '5', 'C', '0,0', 'D', '8', 'C', '2', '0,0', '10,0', 'C', '3', '5,0', '0,5', '-5,0');
    expect(of('circle').map((c) => Math.round(c.r * 1e6) / 1e6)).toEqual([5, 4, 5, 5]);
  });
  it('polilinia z łukiem stycznym', () => {
    type('PL', '0,0', '10,0', 'K', '10,10', 'L', '0,10', 'Z');
    const [p] = of('polyline');
    expect(p!.closed).toBe(true);
    expect(p!.pts[1]!.bulge).toBeCloseTo(1);
    expect(measure(p!, doc)!.area).toBeCloseTo(100 + (Math.PI * 25) / 2);
  });
  it('prostokąt, wielokąt, łuk, elipsa, punkt, tekst', () => {
    type('REC', '0,0', '30,20', 'POL', '6', '0,0', '10,0', 'A', '5,0', '0,5', '-5,0', 'EL', '0,0', '10,0', '4', 'PO', '1,1', '', 'T', '0,0', '5', '0', 'Wał\\PØ20');
    expect(all().map((e) => e.type)).toEqual(['polyline', 'polyline', 'arc', 'ellipse', 'point', 'text']);
    expect(of('text')[0]!.text).toBe('Wał\nØ20');
    expect(of('polyline')[1]!.pts).toHaveLength(6);
  });
  it('kreskowanie wskazanego obszaru z wyspą', () => {
    add({ type: 'polyline', closed: true, pts: [v(0, 0), v(100, 0), v(100, 50), v(0, 50)] }, { type: 'circle', c: v(50, 25), r: 10 });
    type('H', '5,5', '');
    expect(measure(of('hatch')[0]!, doc)!.area).toBeCloseTo(5000 - Math.PI * 100);
    type('H', '500,500', '');
    expect(log.at(-1)).toContain('Nie znaleziono');
  });
  it('wymiary', () => {
    add(line(0, 0, 100, 0), line(0, 0, 0, 100), { type: 'circle', c: v(200, 0), r: 25 });
    type('DLI', '0,0', '100,0', '50,-20', 'DAL', '0,0', '30,40', '0,40');
    type('DRA'); pick(v(225, 0)); type('240,20');
    type('DAN'); pick(v(50, 0)); pick(v(0, 50)); type('20,20');
    expect(of('dim').map((d) => d.kind)).toEqual(['linear', 'aligned', 'radius', 'angular']);
    expect(of('dim')[0]!.angle).toBe(0);
  });
});

describe('modyfikacje', () => {
  const select = (...n: number[]) => sel.replace(all().filter((_, i) => n.includes(i)).map((e) => e.id));

  it('przesuń, kopiuj, obróć, skaluj, lustro', () => {
    add(line(0, 0, 10, 0));
    select(0); type('M', '0,0', '5,5');
    expect(of('line')[0]!.a).toEqual({ x: 5, y: 5 });
    select(0); type('CO', '0,0', '0,10', '0,20', '');
    expect(all()).toHaveLength(3);
    select(0); type('RO', '5,5', '90');
    expect(dist(of('line')[0]!.b, v(5, 15))).toBeLessThan(1e-9);
    select(0); type('SC', '5,5', 'P', '2');
    expect(dist(of('line')[0]!.b, v(5, 25))).toBeLessThan(1e-9);
    select(0); type('MI', '0,0', '0,1', 'T');
    expect(of('line').some((l) => dist(l.b, v(-5, 25)) < 1e-9)).toBe(true);
    expect(all()).toHaveLength(3);
  });
  it('utnij: środek linii, okrąg i zamknięta polilinia', () => {
    add(line(0, 0, 100, 0), line(30, -10, 30, 10), line(60, -10, 60, 10));
    type('TR'); pick(v(45, 0)); type('');
    const h = of('line').filter((l) => l.a.y === 0 && l.b.y === 0);
    expect(h.map((l) => [l.a.x, l.b.x])).toEqual([[0, 30], [60, 100]]);

    add({ type: 'circle', c: v(300, 0), r: 10 }, line(300, -20, 300, 20));
    type('TR'); pick(v(310, 0)); type('');
    const [arc] = of('arc');
    expect(arc!.a0).toBeCloseTo(Math.PI / 2);
    expect(arc!.a1).toBeCloseTo((3 * Math.PI) / 2);

    add({ type: 'polyline', closed: true, pts: [v(400, 0), v(440, 0), v(440, 40), v(400, 40)] }, line(420, -10, 420, 50));
    type('TR'); pick(v(440, 20)); type('');
    const [p] = of('polyline');
    expect(p!.closed).toBe(false);
    expect(measure(p!, doc)!.length).toBeCloseTo(80);
  });
  it('utnij na początku obwodu okręgu', () => {
    add({ type: 'circle', c: v(0, 0), r: 10 }, line(-20, 5, 20, 5));
    type('TR'); pick(v(10, 0)); type('');
    expect(measure(of('arc')[0]!, doc)!.length).toBeCloseTo(10 * (Math.PI - 2 * Math.asin(0.5)));
  });
  it('wydłuż linię, łuk i polilinię', () => {
    add(line(0, 0, 10, 0), line(50, -20, 50, 90), { type: 'arc', c: v(50, 0), r: 20, a0: Math.PI, a1: 4 }, { type: 'polyline', closed: false, pts: [v(0, 30), v(10, 30), v(20, 40)] });
    type('EX'); pick(v(9, 0)); pick(v(19, 39)); type('');
    expect(of('line')[0]!.b.x).toBeCloseTo(30);
    expect(dist(of('polyline')[0]!.pts[2]!, v(50, 70))).toBeLessThan(1e-6);
  });
  it('odsuń prostokąt do środka i na zewnątrz', () => {
    add({ type: 'polyline', closed: true, pts: [v(0, 0), v(100, 0), v(100, 50), v(0, 50)] });
    type('O', '5'); pick(v(50, 0)); type('50,20'); pick(v(50, 0)); type('50,-20'); type('');
    expect(of('polyline').map((p) => Math.round(measure(p, doc)!.area!))).toEqual([5000, 3600, 6600]);
  });
  it('odsuń: punkt za narożnikiem oznacza stronę zewnętrzną', () => {
    add({ type: 'polyline', closed: true, pts: [v(0, 0), v(100, 0), v(100, 50), v(0, 50)] });
    type('O', '5'); pick(v(50, 0)); type('-3,-3', '');
    expect(measure(of('polyline')[1]!, doc)!.area).toBeCloseTo(6600);
  });
  it('zaokrąglij dwie linie i całą polilinię', () => {
    add(line(0, 0, 100, 0), line(0, 0, 0, 100));
    type('F', 'R', '10'); pick(v(50, 0)); pick(v(0, 50));
    expect(of('arc')[0]!.r).toBe(10);
    expect(dist(of('arc')[0]!.c, v(10, 10))).toBeLessThan(1e-9);
    expect(of('line').map((l) => Math.hypot(l.a.x - l.b.x, l.a.y - l.b.y))).toEqual([90, 90]);
    add({ type: 'polyline', closed: true, pts: [v(200, 0), v(300, 0), v(300, 50), v(200, 50)] });
    type('F', 'P'); pick(v(250, 0));
    expect(measure(of('polyline')[0]!, doc)!.area).toBeCloseTo(5000 - (4 - Math.PI) * 100);
  });
  it('fazuj', () => {
    add(line(0, 0, 100, 0), line(0, 0, 0, 100));
    type('CHA', 'D', '10'); pick(v(50, 0)); pick(v(0, 50));
    expect(of('line')).toHaveLength(3);
    expect(measure(of('line')[2]!, doc)!.length).toBeCloseTo(Math.SQRT2 * 10);
  });
  it('połącz i rozbij', () => {
    add(line(0, 0, 10, 0), line(10, 10, 10, 0), line(10, 10, 0, 0));
    select(0, 1, 2); type('J');
    expect(of('polyline')[0]).toMatchObject({ closed: true });
    select(0); type('X');
    expect(of('line')).toHaveLength(3);
  });
  it('szyk kołowy i prostokątny', () => {
    add({ type: 'circle', c: v(10, 0), r: 1 });
    select(0); type('AR', 'K', '0,0', '6', '360');
    expect(all()).toHaveLength(6);
    expect(dist(of('circle')[3]!.c, v(-10, 0))).toBeLessThan(1e-9);
    select(0); type('AR', 'P', '3', '2', '10', '5');
    expect(all()).toHaveLength(11);
  });
  it('blok: utworzenie, wstawienie ze skalą, undo', () => {
    add(line(0, 0, 10, 0), { type: 'circle', c: v(0, 0), r: 2 });
    type('B', 'Znak'); select(0, 1); type('', '0,0');
    expect(all().map((e) => e.type)).toEqual(['insert']);
    type('I', 'Znak', 'S', '2', '50,50', '');
    expect(doc.boxOf(of('insert')[1]!.id)!.maxX).toBeCloseTo(70);
    doc.undo(); doc.undo();
    expect(doc.blocks.size).toBe(0);
    expect(all().map((e) => e.type).sort()).toEqual(['circle', 'line']);
  });
  it('zablokowana warstwa chroni obiekty', () => {
    add(line(0, 0, 10, 0));
    doc.transact('l', (tx) => tx.setLayer({ ...doc.layers.get('0')!, locked: true }));
    select(0); type('E');
    type('');
    expect(all()).toHaveLength(1);
  });
});

describe('przyciąganie i wybór', () => {
  const modes = new Set<SnapKind>(['end', 'mid', 'cen', 'int', 'per', 'tan', 'qua', 'nod', 'nea']);
  it('znajduje punkty charakterystyczne przy każdej skali', () => {
    add(line(0, 0, 100, 0), line(50, -50, 50, 80), { type: 'circle', c: v(200, 0), r: 30 });
    const at = (x: number, y: number, base?: Vec) => findSnap(doc, v(x, y), 1, { modes, ...(base && { base }) });
    expect(at(3, 2)).toEqual({ kind: 'end', p: { x: 0, y: 0 } });
    expect(at(200, 3)).toMatchObject({ kind: 'cen', p: { x: 200, y: 0 } });
    expect(at(230, 2)?.kind).toBe('qua');
    expect(at(75, 4)?.kind).toBe('nea');
    expect(at(22, 3, v(20, 40))).toMatchObject({ kind: 'per', p: { x: 20, y: 0 } });
    expect(at(75, 40)).toBeNull();
    expect(findSnap(doc, v(0.003, 0.002), 1000, { modes })?.kind).toBe('end');
    add(line(40, 30, 90, 70));
    expect(at(50, 38)).toMatchObject({ kind: 'int', p: { x: 50 } });
  });
  it('wybór oknem i przecięciem', () => {
    add(line(0, 0, 10, 0), line(5, 0, 50, 0), { type: 'circle', c: v(5, 5), r: 100 });
    const box = { minX: -1, minY: -1, maxX: 20, maxY: 20 };
    expect(pickBox(doc, box, 'window')).toHaveLength(1);
    expect(pickBox(doc, box, 'crossing')).toHaveLength(2);
  });
  it('ortho i kierunki biegunowe', () => {
    expect(constrain(v(0, 0), v(10, 3), 1, { ortho: true, polar: false, step: TAU / 8 }).p).toEqual({ x: 10, y: 0 });
    const g = constrain(v(0, 0), v(100, 98), 1, { ortho: false, polar: true, step: TAU / 8 });
    expect(g.p.x).toBeCloseTo(g.p.y);
    expect(constrain(v(0, 0), v(100, 50), 1, { ortho: false, polar: true, step: TAU / 8 }).angle).toBeNull();
  });
  it('uchwyty zmieniają geometrię', () => {
    add(line(0, 0, 10, 0), { type: 'circle', c: v(0, 0), r: 5 }, { type: 'polyline', closed: true, pts: [v(0, 0), v(10, 0), v(10, 10), v(0, 10)] });
    const [l, c, p] = all();
    expect(gripsOf(l!)[2]!.move(v(20, 5))).toMatchObject({ b: { x: 20, y: 5 } });
    expect(gripsOf(c!)[1]!.move(v(8, 0))).toMatchObject({ r: 8 });
    const side = gripsOf(p!).find((g) => g.shape === 'side')!;
    expect(measure(side.move(v(5, -10)), doc)!.area).toBeCloseTo(200);
  });
});
