import { beforeEach, describe, expect, it } from 'vitest';
import { COMMANDS } from '../src/commands';
import { Drawing } from '../src/document/document';
import { boundsOf, transform } from '../src/document/entity';
import { box3, meshSize, solidSize, topCurves } from '../src/document/solid';
import { type Draft, type Entity, type SolidEnt } from '../src/document/types';
import { mirroring, rotation, scaling } from '../src/geometry/mat';
import { I3, type Mat3D, apply3, det3, lift, mul3, shift3 } from '../src/geometry/mat3d';
import { v } from '../src/geometry/vec';
import { CommandManager, Selection } from '../src/interaction/command';
import { pickAt, pickBox } from '../src/interaction/pick';
import { findSnap } from '../src/interaction/snap';
import { View } from '../src/interaction/view';
import { parse, save, snapshot } from '../src/io/native';
import { display } from '../src/render/display';
import { boxShape, cylinderShape } from './shapes';

let doc: Drawing;
let sel: Selection;
let cad: CommandManager;
const type = (...rows: string[]) => rows.forEach((r) => cad.submit(r));
const solids = () => [...doc.entities.values()].filter((e): e is SolidEnt => e.type === 'solid').sort((a, b) => a.id - b.id);
const add = (...d: Draft[]): Entity[] => doc.transact('t', (tx) => tx.addMany(d));
const box = (m: Mat3D = I3): Draft => ({ type: 'solid', shape: boxShape(10, 20, 30), m });
const as = (d: Draft) => ({ id: 1, layer: '0', color: null, linetype: null, weight: null, ...d }) as SolidEnt;

beforeEach(() => {
  doc = new Drawing();
  sel = new Selection(doc);
  const view = new View();
  view.width = view.height = 1000;
  cad = new CommandManager({ doc, view, selection: sel, print: () => {}, redraw: () => {}, ui: () => {}, changed: () => {} }, COMMANDS);
});

describe('macierz w przestrzeni', () => {
  it('przekształcenie płaskie skaluje wysokość, a lustro jej nie odwraca', () => {
    expect(apply3(lift(scaling(2)), 1, 1, 5)).toEqual({ x: 2, y: 2, z: 10 });
    expect(apply3(lift(mirroring(v(0, 0), v(0, 1))), 1, 1, 5)).toMatchObject({ x: -1, y: 1, z: 5 });
    expect(det3(lift(mirroring(v(0, 0), v(0, 1))))).toBeCloseTo(-1);
    const m = mul3(shift3(1, 2, 3), lift(rotation(Math.PI / 2)));
    const p = apply3(m, 1, 0, 0);
    expect([p.x, p.y, p.z].map((x) => Math.round(x * 1e9) / 1e9)).toEqual([1, 3, 3]);
  });
});

describe('bryła z góry', () => {
  it('prostopadłościan to cztery linie, stojący walec to okrąg, a leżący to prostokąt', () => {
    expect(topCurves(as(box()))).toHaveLength(4);
    const up = topCurves(as({ type: 'solid', shape: cylinderShape(5, 20), m: shift3(100, 0, 0) }));
    expect(up).toHaveLength(1);
    expect(up[0]).toMatchObject({ t: 'arc' });
    expect((up[0] as { r: number }).r).toBeCloseTo(5);
    expect((up[0] as { c: { x: number } }).c.x).toBeCloseTo(100);
    // Obrót wokół osi x kładzie walec na płaszczyźnie.
    const lying = as({ type: 'solid', shape: cylinderShape(5, 20), m: [1, 0, 0, 0, 0, 1, 0, -1, 0, 0, 0, 0] });
    const b = boundsOf(lying, doc);
    expect([b.maxX - b.minX, b.maxY - b.minY].map((x) => Math.round(x))).toEqual([10, 20]);
    const long = topCurves(lying).filter((c) => c.t === 'seg' && Math.abs(c.a.x - c.b.x) < 1e-9 && Math.abs(Math.abs(c.a.y - c.b.y) - 20) < 1e-9);
    expect(long.map((c) => Math.round((c as { a: { x: number } }).a.x)).sort((p, q) => p - q)).toEqual([-5, 5]);
  });
  it('przyciąganie, wskazanie i okno zaznaczenia działają jak dla innych obiektów', () => {
    const [b] = add(box());
    expect(findSnap(doc, v(10.2, 19.9), 10, { modes: new Set(['end']) })?.p).toMatchObject({ x: 10, y: 20 });
    expect(pickAt(doc, v(5, 0.1), 0.5)?.id).toBe(b!.id);
    expect(pickAt(doc, v(5, 10), 0.5)).toBeNull();
    expect(pickBox(doc, { minX: -1, minY: -1, maxX: 11, maxY: 21 }, 'window')).toHaveLength(1);
  });
});

describe('edycja', () => {
  const size = (e: SolidEnt) => { const b = box3(e); return [b.maxX - b.minX, b.maxY - b.minY, b.maxZ - b.minZ].map((x) => Math.round(x * 1e6) / 1e6); };
  it('przesunięcie, obrót, skala, lustro i kopia zmieniają tylko położenie, a undo wraca', () => {
    const [b] = add(box()) as [SolidEnt];
    const before = JSON.stringify(snapshot(doc));
    const steps: [string[], (e: SolidEnt) => void][] = [
      [['M', '0,0', '5,7'], (e) => expect(box3(e)).toMatchObject({ minX: 5, minY: 7, minZ: 0, maxZ: 30 })],
      [['RO', '0,0', '90'], (e) => expect(size(e)).toEqual([20, 10, 30])],
      [['SC', '0,0', 'P', '2'], (e) => { expect(size(e)).toEqual([40, 20, 60]); expect(solidSize(e).volume).toBeCloseTo(48000); expect(solidSize(e).area).toBeCloseTo(8800); }],
      [['MI', '0,0', '0,10', 'T'], (e) => { expect(size(e)).toEqual([40, 20, 60]); expect(solidSize(e).volume).toBeCloseTo(48000); }],
    ];
    for (const [rows, check] of steps) { sel.replace([solids()[0]!.id]); type(...rows); expect(solids()).toHaveLength(1); check(solids()[0]!); expect(solids()[0]!.shape).toBe(b.shape); }
    sel.replace([solids()[0]!.id]);
    type('CO', '0,0', '100,0', '');
    expect(solids()).toHaveLength(2);
    expect(solids()[1]!.shape).toBe(b.shape);
    for (let i = 0; i < 5; i++) doc.undo();
    expect(JSON.stringify(snapshot(doc))).toBe(before);
  });
  it('w bloku: wstawienie przesuwa bryłę, a rozbicie ją oddaje', () => {
    const [b] = add(box());
    type('B', 'Klocek');
    sel.replace([b!.id]);
    type('', '0,0');
    type('I', 'Klocek', '100,0', '');
    expect(solids()).toHaveLength(0);
    expect(boundsOf([...doc.entities.values()][1]!, doc)).toMatchObject({ minX: 100, maxX: 110, maxY: 20 });
    sel.replace([[...doc.entities.values()][1]!.id]);
    type('X');
    expect(box3(solids()[0]!)).toMatchObject({ minX: 100, maxZ: 30 });
  });
  it('widok 3D pomija bryły z bloku w rysunku płaskim, bo rysuje je osobno', () => {
    doc.transact('b', (tx) => { tx.setBlock({ name: 'Mieszany', base: v(0, 0), entities: [as(box()), { ...as({ type: 'line', a: v(0, 0), b: v(9, 9) }), id: 2 } as unknown as Entity] }); tx.add({ type: 'insert', block: 'Mieszany', p: v(0, 0), sx: 1, sy: 1, rot: 0 }); });
    const count = (flat: boolean) => { let n = 0; for (const e of doc.entities.values()) display(e, doc, { px: 0.1, flat }, { line: () => { n++; }, fill: () => {} }); return n; };
    expect(count(false)).toBe(5);
    expect(count(true)).toBe(1);
  });
  it('objętość z siatki zgadza się bez danych z silnika', () => {
    expect(meshSize(boxShape(10, 20, 30))).toEqual({ volume: 6000, area: 2200 });
    const e = transform(as({ type: 'solid', shape: cylinderShape(5, 10, 400), m: I3 }), scaling(2));
    expect(solidSize(e).volume / (2000 * Math.PI)).toBeCloseTo(1, 3);
  });
});

describe('plik', () => {
  it('kopie zapisują wspólny kształt raz i po wczytaniu nadal go dzielą', () => {
    const shape = boxShape(10, 20, 30);
    add({ type: 'solid', shape, m: I3 }, { type: 'solid', shape, m: shift3(50, 0, 0) }, { type: 'line', a: v(0, 0), b: v(1, 1) });
    const text = save(doc);
    const raw = JSON.parse(text) as { version: number; shapes: unknown[] };
    expect(raw).toMatchObject({ version: 3 });
    expect(raw.shapes).toHaveLength(1);
    const again = new Drawing();
    again.load(parse(text));
    expect(snapshot(again)).toEqual(snapshot(doc));
    const [a, b] = [...again.entities.values()] as SolidEnt[];
    expect(a!.shape).toBe(b!.shape);
  });
  it('rysunek bez brył zapisuje się po staremu, w wersji 2', () => {
    add({ type: 'line', a: v(0, 0), b: v(1, 1) });
    expect(save(doc)).toBe(JSON.stringify({ format: 'cad-lite', version: 2, ...snapshot(doc) }));
  });
  it('uszkodzona siatka nie trafia do rysunku', () => {
    add(box(), { type: 'line', a: v(0, 0), b: v(1, 1) });
    const good = JSON.parse(save(doc)) as { shapes: Record<string, unknown>[]; entities: Record<string, unknown>[] };
    const spoil: ((x: typeof good) => void)[] = [
      (x) => { (x.shapes[0]!['idx'] as number[])[0] = 999; }, (x) => { (x.shapes[0]!['idx'] as number[])[0] = -1; }, (x) => { (x.shapes[0]!['idx'] as number[])[0] = 0.5; },
      (x) => { (x.shapes[0]!['pos'] as unknown[])[4] = null; }, (x) => { (x.shapes[0]!['pos'] as unknown[]).pop(); }, (x) => { x.shapes = []; },
      (x) => { x.entities[0]!['shape'] = 7; }, (x) => { x.entities[0]!['m'] = [1, 0, 0]; }, (x) => { (x.shapes[0]!['edges'] as unknown[])[0] = 'x'; },
    ];
    for (const f of spoil) {
      const x = structuredClone(good);
      f(x);
      expect(parse(JSON.stringify(x)).entities.map((e) => e.type), f.toString()).toEqual(['line']);
    }
  });
});
