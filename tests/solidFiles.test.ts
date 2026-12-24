import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { Drawing } from '../src/document/document';
import { box3, meshSize, solidSize } from '../src/document/solid';
import { placedSolids } from '../src/document/space';
import type { Draft, Entity, SolidEnt } from '../src/document/types';
import { I3, shift3 } from '../src/geometry/mat3d';
import { v } from '../src/geometry/vec';
import { readDxf } from '../src/io/dxfRead';
import { writeDxf } from '../src/io/dxfWrite';
import { writeStl } from '../src/io/stl';
import { runJob } from '../src/kernel/ops';
import { boxShape } from './shapes';

let oc: OpenCascadeInstance;
beforeAll(async () => { oc = await loadForNode(); }, 30000);

const as = (d: Draft, id = 1) => ({ id, layer: '0', color: null, linetype: null, weight: null, ...d }) as SolidEnt;
const drawing = (...d: Draft[]) => { const doc = new Drawing(); doc.transact('t', (tx) => tx.addMany(d)); return doc; };
const load = (text: string) => { const data = readDxf(text); const doc = new Drawing(); doc.load(data); return { doc, notes: data.notes, all: [...doc.entities.values()] }; };
const solids = (list: Entity[]) => list.filter((e): e is SolidEnt => e.type === 'solid');
const dxf = (...rows: (string | number)[]) => ['0', 'SECTION', '2', 'ENTITIES', ...rows, '0', 'ENDSEC', '0', 'EOF', ''].join('\n');
const face = (p: number[][], hide = 0, layer = '0') => ['0', '3DFACE', '8', layer, '70', hide, ...p.flatMap((q, i) => [10 + i, q[0]!, 20 + i, q[1]!, 30 + i, q[2]!])];
const C = [[0, 0, 0], [2, 0, 0], [2, 3, 0], [0, 3, 0], [0, 0, 4], [2, 0, 4], [2, 3, 4], [0, 3, 4]];
const SIDES = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];

/** Objętość i zasięg z pliku STL, policzone niezależnie od programu. */
function readStl(b: Uint8Array) {
  const d = new DataView(b.buffer);
  const n = d.getUint32(80, true);
  let volume = 0;
  let max = -Infinity;
  for (let i = 0; i < n; i++) {
    const [p, q, r] = [0, 1, 2].map((k) => [0, 1, 2].map((c) => d.getFloat32(84 + i * 50 + 12 + k * 12 + c * 4, true))) as [number[], number[], number[]];
    volume += (p[0]! * (q[1]! * r[2]! - q[2]! * r[1]!) - p[1]! * (q[0]! * r[2]! - q[2]! * r[0]!) + p[2]! * (q[0]! * r[1]! - q[1]! * r[0]!)) / 6;
    max = Math.max(max, ...p, ...q, ...r);
  }
  return { n, volume, max, size: b.length };
}

describe('STL', () => {
  it('sześcian 1 m ma 1000 mm i 12 trójkątów, a lustro nie wywraca ścian na lewą stronę', () => {
    const shape = boxShape(1, 1, 1);
    const s = readStl(writeStl([as({ type: 'solid', shape, m: I3 })], 1000));
    expect(s).toMatchObject({ n: 12, max: 1000, size: 84 + 600 });
    expect(s.volume).toBeCloseTo(1e9, -2);
    expect(readStl(writeStl([as({ type: 'solid', shape, m: [-1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0] })], 1)).volume).toBeCloseTo(1);
  });
});

describe('DXF: eksport brył', () => {
  it('płyta z otworem i walec wracają jako siatki z tą samą objętością i krawędziami', () => {
    const plate = runJob(oc, { op: 'extrude', height: 20, profiles: [{ outer: { closed: true, pts: [v(0, 0), v(100, 0), v(100, 50), v(0, 50)] }, holes: [{ closed: true, pts: [{ x: 40, y: 25, bulge: 1 }, { x: 20, y: 25, bulge: 1 }] }] }] }).shapes![0]!;
    const doc = drawing({ type: 'solid', shape: plate, m: shift3(7, 0, 5) }, { type: 'solid', shape: runJob(oc, { op: 'cylinder', r: 5, h: 10 }).shapes![0]!, m: I3 });
    const back = solids(load(writeDxf(doc)).all);
    expect(back).toHaveLength(2);
    expect(box3(back[0]!)).toMatchObject({ minX: 7, maxX: 107, minZ: 5, maxZ: 25 });
    [plate, runJob(oc, { op: 'cylinder', r: 5, h: 10 }).shapes![0]!].forEach((s, i) => expect(meshSize(back[i]!.shape).volume / meshSize(s).volume).toBeCloseTo(1, 6));
    // Walec: same okręgi, bez szwu i bez podziału ścian na trójkąty.
    const upright = back[1]!.shape.edges.filter((e) => Math.abs(e[2]! - e[5]!) > 1);
    expect(upright).toHaveLength(0);
  });
  it('siatka większa niż 32 tys. wierzchołków dzieli się na części', () => {
    const n = 200;
    const pos: number[] = [];
    const idx: number[] = [];
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) pos.push(i, j, (i * j) % 7);
    for (let i = 0; i < n - 1; i++) for (let j = 0; j < n - 1; j++) { const a = i * n + j; idx.push(a, a + n, a + n + 1, a, a + n + 1, a + 1); }
    const text = writeDxf(drawing({ type: 'solid', shape: { pos, idx, edges: [] }, m: I3 }));
    const counts = [...text.matchAll(/\n *70\r?\n *64\r?\n *71\r?\n *(\d+)\r?\n *72\r?\n *(\d+)\r?\n/g)].map((m) => [Number(m[1]), Number(m[2])]);
    expect(counts.length).toBeGreaterThan(1);
    expect(counts.every(([a, b]) => a! < 32768 && b! < 32768)).toBe(true);
    expect(counts.reduce((s, [, b]) => s + b!, 0)).toBe(idx.length / 3);
    const handles = [...text.matchAll(/\n *5\r?\n([0-9A-F]+)\r?\n/g)].map((m) => m[1]);
    expect(new Set(handles).size).toBe(handles.length);
  });
});

describe('DXF: import siatek', () => {
  it('sześć ścian 3DFACE to jedna bryła, a osobny klocek to druga', () => {
    const far = C.map(([x, y, z]) => [x! + 50, y!, z!]);
    const { all } = load(dxf(...SIDES.flatMap((s) => face(s.map((i) => C[i]!))), ...SIDES.flatMap((s) => face(s.map((i) => far[i]!)))));
    expect(all.map((e) => e.type)).toEqual(['solid', 'solid']);
    const [a] = solids(all);
    expect(solidSize(a!)).toMatchObject({ volume: 24 });
    expect(a!.shape.edges).toHaveLength(12);
    expect(box3(a!)).toMatchObject({ maxX: 2, maxY: 3, maxZ: 4 });
  });
  it('ściany na z = 0 pozostają rysunkiem 2D z ukrytymi krawędziami, a uniesione trzymają wysokość także po zapisie', () => {
    const flat = (z: number) => [...face([[0, 0, z], [2, 0, z], [2, 3, z], [0, 3, z]]), ...face([[4, 0, z], [6, 0, z], [6, 3, z], [4, 3, z]], 1)];
    expect(load(dxf(...flat(0))).all.map((e) => e.type)).toEqual(['polyline', 'line', 'line', 'line']);
    const { doc, all } = load(dxf(...flat(5), ...face([[9, 0, 0], [10, 0, 0], [10, 1, 0], [9, 1, 0]])));
    expect(all.map((e) => e.type)).toEqual(['solid', 'solid', 'polyline']);
    expect(load(writeDxf(doc)).all.filter((e) => e.type === 'solid').map((e) => box3(e as SolidEnt).minZ)).toEqual([5, 5]);
  });
  it('siatka M × N i obiekt MESH', () => {
    const vertex = (x: number, y: number, z: number) => ['0', 'VERTEX', '8', '0', '10', x, '20', y, '30', z, '70', 64];
    const grid = load(dxf('0', 'POLYLINE', '8', 'Teren', '70', 16, '71', 2, '72', 3, ...[0, 1].flatMap((i) => [0, 1, 2].flatMap((j) => vertex(i, j, i + j))), '0', 'SEQEND')).all;
    expect(grid).toHaveLength(1);
    expect(grid[0]).toMatchObject({ type: 'solid', layer: 'Teren' });
    expect((grid[0] as SolidEnt).shape).toMatchObject({ edges: { length: 7 }, idx: { length: 12 } });
    const mesh = load(dxf('0', 'MESH', '8', '0', '71', 2, '72', 0, '91', 0, '92', 8, ...C.flatMap(([x, y, z]) => [10, x!, 20, y!, 30, z!]), '93', 30, ...SIDES.flatMap((s) => [90, 4, ...s.flatMap((i) => [90, i])]), '94', 0, '95', 0, '90', 0)).all;
    expect(solidSize(mesh[0] as SolidEnt).volume).toBe(24);
  });
  it('siatka w bloku pojawia się w miejscu wstawienia', () => {
    const text = ['0', 'SECTION', '2', 'BLOCKS', '0', 'BLOCK', '8', '0', '2', 'Klocek', '70', 0, '10', 0, '20', 0, '30', 0, ...SIDES.flatMap((s) => face(s.map((i) => C[i]!))), '0', 'ENDBLK', '0', 'ENDSEC'].join('\n');
    const { doc } = load(`${text}\n${dxf('0', 'INSERT', '8', '0', '2', 'Klocek', '10', 100, '20', 0, '30', 0)}`);
    const placed = placedSolids(doc);
    expect(placed).toHaveLength(1);
    expect(box3(placed[0]!.solid)).toMatchObject({ minX: 100, maxX: 102, maxZ: 4 });
  });
  it('linia z wysokością zostaje linią, a program o tym mówi', () => {
    const { all, notes } = load(dxf('0', 'LINE', '8', '0', '39', 3, '10', 0, '20', 0, '11', 1, '21', 1));
    expect(all.map((e) => e.type)).toEqual(['line']);
    expect(notes!.join()).toMatch(/wysokością \(1\)/);
  });
  it('bryła ACIS jest pominięta z podpowiedzią o STEP', () => {
    const { all, notes } = load(dxf('0', '3DSOLID', '8', '0', '1', 'xyz', '0', 'LINE', '8', '0', '10', 0, '20', 0, '11', 1, '21', 1));
    expect(all).toHaveLength(1);
    expect(notes!.join()).toMatch(/STEP/);
  });
});
