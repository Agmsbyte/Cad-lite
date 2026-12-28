import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { COMMANDS } from '../src/commands';
import { Drawing } from '../src/document/document';
import { describeHole } from '../src/document/features';
import { faceCount, faceTriangles } from '../src/document/faces';
import { ribSpec } from '../src/document/pocket';
import type { Shape, SolidEnt } from '../src/document/types';
import { I3, type Mat3D, type Vec3, shift3 } from '../src/geometry/mat3d';
import { v } from '../src/geometry/vec';
import { CommandManager, Selection } from '../src/interaction/command';
import { View } from '../src/interaction/view';
import { snapshot } from '../src/io/native';
import { runJob } from '../src/kernel/ops';
import type { HoleSpec, Job, JobResult, Placed } from '../src/kernel/protocol';

let oc: OpenCascadeInstance;
beforeAll(async () => { oc = await loadForNode(); }, 30000);
const one = (job: unknown): Shape => runJob(oc, job as Job).shapes![0]!;
const at = (s: Shape, m: Mat3D = I3): Placed => ({ brep: s.brep!, m, ...(s.features && { features: s.features }) });
const box = (w: number, d: number, h: number) => one({ op: 'box', w, d, h });
const cyl = (r: number, h: number) => one({ op: 'cylinder', r, h });
const union = (a: Shape, b: Shape, m: Mat3D) => one({ op: 'union', a: [at(a)], b: [at(b, m)] });
const fillet = (s: Shape, size: number, test: (e: readonly number[]) => boolean = () => true, op = 'fillet') => one({ op, a: at(s), edges: s.edges.filter(test), size });
const upright = (e: readonly number[]) => Math.abs(e[2]! - e.at(-1)!) > 1;
const level = (z: number) => (e: readonly number[]) => e.every((n, i) => i % 3 !== 2 || Math.abs(n - z) < 1e-6);
/** Płaskie ściany leżące w podanej płaszczyźnie. */
const flat = (s: Shape, k: 'x' | 'y' | 'z', value: number) => Array.from({ length: faceCount(s) }, (_, i) => i).filter((i) => faceTriangles(s, i).flat().every((p) => Math.abs(p[k] - value) < 1e-6));
const hollow = (s: Shape, faces: number[], t: number, m = I3) => one({ op: 'shell', a: at(s, m), faces, t });
const hole = (s: Shape, spec: HoleSpec, p: Vec3, dir: Vec3, u?: Vec3) => one({ op: 'hole', a: at(s), spec, spots: [{ p, dir, ...(u && { u }) }] });
const DOWN = { x: 0, y: 0, z: -1 }; const UP = { x: 0, y: 0, z: 1 }; const X = { x: 1, y: 0, z: 0 };
const rounded = (w: number, d: number, r: number) => w * d - (4 - Math.PI) * r * r;
const BOX = 80 * 50 * 30; const OPEN = BOX - 74 * 44 * 27;

describe('skorupa z samej bryły', () => {
  it('pudełko bez wieka, bez dwóch ścian, z położonej i powiększonej bryły', () => {
    const b = box(80, 50, 30); const s = hollow(b, flat(b, 'z', 30), 3); expect(s.volume!).toBeCloseTo(OPEN, 4); expect(faceCount(s)).toBe(11);
    expect(hollow(b, [...flat(b, 'z', 30), ...flat(b, 'x', 80)], 3).volume!).toBeCloseTo(BOX - 77 * 44 * 27, 4); expect(hollow(b, [...flat(b, 'z', 30), ...flat(b, 'z', 0)], 3).volume!).toBeCloseTo(BOX - 74 * 44 * 30, 4);
    const big: Mat3D = [0, 2, 0, -2, 0, 0, 0, 0, 2, 10, 20, 30]; expect(hollow(b, flat(b, 'z', 30), 6, big).volume!).toBeCloseTo(OPEN, 4);
  });
  it('walec, bryła stopniowana, wklęsły narożnik i pochylone ściany', () => {
    const c = cyl(20, 30); expect(hollow(c, flat(c, 'z', 30), 3).volume!).toBeCloseTo(Math.PI * (400 * 30 - 289 * 27), 3);
    const s = union(c, cyl(12, 30), shift3(0, 0, 30)); expect(hollow(s, flat(s, 'z', 60), 3).volume!).toBeCloseTo(Math.PI * (400 * 30 + 144 * 30 - 289 * 24 - 81 * 33), 3);
    const l = union(box(80, 50, 30), box(20, 50, 30), shift3(0, 0, 30)); expect(hollow(l, flat(l, 'z', 60), 3).volume!).toBeCloseTo(80 * 50 * 30 + 20 * 50 * 30 - 74 * 44 * 24 - 14 * 44 * 33, 3);
    const b = box(80, 50, 30); const d = one({ op: 'draft', a: at(b), faces: runJob(oc, { op: 'walls', a: at(b) } as Job).faces!, angle: Math.PI / 60 }); const k = Math.tan(Math.PI / 60); const g = 3 / Math.cos(Math.PI / 60); const inner = (z: number) => (80 - 2 * (z * k + g)) * (50 - 2 * (z * k + g)); expect(hollow(d, flat(d, 'z', 30), 3).volume!).toBeCloseTo(d.volume! - (27 / 6) * (inner(3) + 4 * inner(16.5) + inner(30)), 3);
  });
  it('zaokrąglenia naroży większe, równe i mniejsze od ścianki', () => {
    const b = box(80, 50, 30); for (const [r, t] of [[5, 3], [3, 3], [2, 3], [0.5, 3]] as const) { const s = fillet(b, r, upright); expect(hollow(s, flat(s, 'z', 30), t).volume!).toBeCloseTo(rounded(80, 50, r) * 30 - rounded(74, 44, Math.max(0, r - t)) * 27, 3); }
  });
  it('wszystkie krawędzie zaokrąglone mniejszym promieniem', () => { const all = fillet(box(80, 50, 30), 2); const s = hollow(all, flat(all, 'z', 30), 3); expect(s.volume!).toBeCloseTo(all.volume! - 74 * 44 * 27, 3); });
  it('naroża większe, a dno mniejsze od ścianki', () => {
    const low = fillet(fillet(box(80, 50, 30), 5, upright), 2, level(0)); expect(hollow(low, flat(low, 'z', 30), 3).volume!).toBeCloseTo(low.volume! - rounded(74, 44, 2) * 27, 3); const c = fillet(cyl(20, 30), 2, level(0)); expect(hollow(c, flat(c, 'z', 30), 3).volume!).toBeCloseTo(c.volume! - Math.PI * 289 * 27, 3);
  });
  it('ostre naroża z dnem zaokrąglonym większym promieniem', () => {
    // Ile ubywa z pudełka w×d po zaokrągleniu czterech krawędzi dna promieniem r, gdy naroża zostają ostre.
    const cut = (w: number, d: number, r: number) => 2 * (w + d) * r * r * (1 - Math.PI / 4) - 4 * r ** 3 * (5 / 3 - Math.PI / 2); const s = fillet(box(80, 50, 30), 5, level(0)); expect(s.volume!).toBeCloseTo(BOX - cut(80, 50, 5), 3); for (const t of [2, 4]) expect(hollow(s, flat(s, 'z', 30), t).volume!).toBeCloseTo(s.volume! - (80 - 2 * t) * (50 - 2 * t) * (30 - t) + cut(80 - 2 * t, 50 - 2 * t, 5 - t), 2);
    // Zaokrąglony brzeg otwieranej ściany: otwór ma jej prawdziwy obrys, a ścianka idzie za zaokrągleniem.
    const top = fillet(box(80, 50, 30), 6, level(30)); expect(hollow(top, flat(top, 'z', 30), 3).volume!).toBeCloseTo(top.volume! - 74 * 44 * 24 + cut(74, 44, 3) - 68 * 38 * 3, 2);
  });
  it('faza na brzegu otwieranej ściany', () => {
    const b = fillet(box(80, 50, 30), 1, level(30), 'chamfer'); expect(hollow(b, flat(b, 'z', 30), 3).volume!).toBeCloseTo(b.volume! - 74 * 44 * 27, 3); const c = fillet(cyl(20, 30), 5, level(30), 'chamfer'); const e = 5 + 3 * (Math.SQRT2 - 1); const [a, z] = [17, 17 - e]; expect(hollow(c, flat(c, 'z', 30), 3).volume!).toBeCloseTo(c.volume! - Math.PI * 289 * (27 - e) - ((Math.PI * e) / 3) * (a * a + a * z + z * z), 2);
  });
  it('ukośnie schodzące się fazy, ścięte wszystkie krawędzie i różne promienie w jednym narożu', () => {
    const cut = (w: number, d: number, c: number) => (w + d) * c * c - (4 / 3) * c ** 3; const b = fillet(box(60, 40, 21.5), 3.5, level(0), 'chamfer'); expect(hollow(b, flat(b, 'z', 21.5), 3).volume!).toBeCloseTo(b.volume! - 54 * 34 * 18.5 + cut(54, 34, 3.5 - 3 * (2 - Math.SQRT2)), 3); const all = fillet(box(80, 50, 30), 1, () => true, 'chamfer'); expect(hollow(all, flat(all, 'z', 30), 3).volume!).toBeCloseTo(all.volume! - 74 * 44 * 27, 3);
    const m = fillet(fillet(box(70, 50, 27.5), 1.5, upright), 2.5, level(0)); expect(hollow(m, flat(m, 'z', 27.5), 4).volume!).toBeCloseTo(m.volume! - 62 * 42 * 23.5, 3);
  });
  it('pochylone ściany z dnem zaokrąglonym większym promieniem i z dużymi fazami', () => {
    const tilt = (s: Shape, a: number) => one({ op: 'draft', a: at(s), faces: runJob(oc, { op: 'walls', a: at(s) } as Job).faces!, angle: (a * Math.PI) / 180 }); const b = tilt(box(60, 45, 34), 5); const s = fillet(b, 5.5, level(0)); const q = hollow(s, flat(s, 'z', 34), 3.5); expect(q.volume!).toBeLessThan(s.volume! * 0.6); const plain = hollow(b, flat(b, 'z', 34), 3.5); expect(q.volume!).toBeGreaterThan(plain.volume! - (b.volume! - s.volume!)); expect(q.volume!).toBeLessThan(plain.volume!);
    const c = fillet(fillet(tilt(box(60, 45, 36), 2), 3.5, upright, 'chamfer'), 5.5, level(0), 'chamfer'); expect(hollow(c, flat(c, 'z', 36), 4.5).volume!).toBeLessThan(c.volume! * 0.65);
  });
  it('fazy mniejsze i większe od ścianki', () => {
    const b = box(80, 50, 30); const small = fillet(b, 1, upright, 'chamfer'); expect(hollow(small, flat(small, 'z', 30), 3).volume!).toBeCloseTo(small.volume! - 74 * 44 * 27, 3); const c = 10 - 3 * (2 - Math.SQRT2); const big = fillet(b, 10, upright, 'chamfer'); expect(hollow(big, flat(big, 'z', 30), 3).volume!).toBeCloseTo(big.volume! - (74 * 44 - 2 * c * c) * 27, 3); const cone = fillet(cyl(20, 30), 1, level(0), 'chamfer'); expect(hollow(cone, flat(cone, 'z', 30), 3).volume!).toBeCloseTo(cone.volume! - Math.PI * 289 * 27, 3);
  });
});

describe('skorupa z otworami i nadlewami', () => {
  it('otwór na wylot przechodzi przez ściankę i zostaje otworem', () => {
    const b = hole(box(80, 50, 30), { d: 8, depth: null }, { x: 20, y: 20, z: 99 }, DOWN); const s = hollow(b, flat(b, 'z', 30), 3); expect(s.volume!).toBeCloseTo(OPEN - Math.PI * 16 * 3, 3); expect(s.features).toHaveLength(1); expect(s.features![0]).toMatchObject({ id: b.features![0]!.id, d: 8, depth: null }); expect(one({ op: 'hole', a: at(s), spots: [], drop: [s.features![0]!.id!] }).volume!).toBeCloseTo(OPEN, 3);
    const side = hole(box(80, 50, 30), { d: 8, depth: null }, { x: -9, y: 25, z: 15 }, X); const t = hollow(side, flat(side, 'z', 30), 3); expect(t.volume!).toBeCloseTo(OPEN - Math.PI * 16 * 6, 3); expect(t.features).toHaveLength(1);
  });
  it('wokół otworu ślepego i kieszeni idzie ścianka', () => {
    const b = hole(box(80, 50, 30), { d: 6, depth: 8, flat: true }, { x: -9, y: 25, z: 15 }, X); const s = hollow(b, flat(b, 'z', 30), 3); expect(s.volume!).toBeCloseTo(OPEN - Math.PI * 9 * 8 + Math.PI * 36 * 8, 3); expect(s.features!.map((f) => describeHole(f, 1, ','))).toEqual(b.features!.map((f) => describeHole(f, 1, ',')));
    const tip = hole(box(80, 50, 30), { d: 6, depth: 8 }, { x: -9, y: 25, z: 15 }, X); const q = 6 / Math.sqrt(3); expect(hollow(tip, flat(tip, 'z', 30), 3).volume!).toBeCloseTo(OPEN - (tip.volume! - BOX) * -1 + Math.PI * 36 * (8 + 3 / Math.sqrt(3) - 3 + q / 3), 3);
    const p = hole(box(80, 50, 30), { d: 14, depth: 5, slot: { length: 20, r: 3 } }, { x: 40, y: 25, z: -9 }, UP, X); const t = hollow(p, flat(p, 'z', 30), 3); expect(t.volume!).toBeCloseTo(OPEN - rounded(20, 14, 3) * 5 + rounded(26, 20, 6) * 5, 3); expect(t.features).toHaveLength(1);
  });
  it('otwór ślepy z cienkim dnem nadal jest ślepy', () => {
    for (const spec of [{ d: 8, depth: 6, flat: true as const }, { d: 8, depth: 6 }, { d: 5, depth: 8, flat: true as const, head: { kind: 'bore' as const, d: 9, depth: 3 } }]) { const b = hole(box(80, 50, 30), spec, { x: 40, y: 25, z: -9 }, UP); const s = hollow(b, flat(b, 'z', 30), 1); expect(s.features!.map((f) => describeHole(f, 1, ','))).toEqual(b.features!.map((f) => describeHole(f, 1, ','))); }
  });
  it('nadlew i żebro na zewnątrz zostają pełne', () => {
    const disc = { closed: true as const, pts: [{ x: -4, y: 0, bulge: 1 }, { x: 4, y: 0, bulge: 1 }] }; const b = hole(box(80, 50, 30), { boss: true, d: 8, depth: 10, slot: { length: 8, r: 0, loops: [disc] } }, { x: 99, y: 25, z: 15 }, X, { x: 0, y: 1, z: 0 }); const s = hollow(b, flat(b, 'z', 30), 3); expect(s.volume!).toBeCloseTo(OPEN + Math.PI * 160, 3); expect(s.features!.map((f) => f.kind)).toEqual(['boss']);
    const l = union(box(80, 50, 30), box(20, 50, 30), shift3(0, 0, 30)); const r = hole(l, ribSpec(40, 5, [20, 0]), { x: 40, y: 25, z: 99 }, UP, X); const t = hollow(r, flat(r, 'z', 60), 3); expect(t.volume!).toBeCloseTo(hollow(l, flat(l, 'z', 60), 3).volume! + r.volume! - l.volume!, 3); expect(t.features).toHaveLength(1);
  });
  it('odmowy zostawiają bryłę w spokoju i mówią dlaczego', () => {
    const b = box(80, 50, 30); const top = flat(b, 'z', 30); expect(() => hollow(b, top, 25)).toThrow(/za gruba/); expect(() => hollow(b, top, 26)).toThrow(/za gruba/); expect(() => hollow(b, top, 0)).toThrow(/większa od zera/); expect(() => hollow(b, [], 3)).toThrow(/[Ww]skaż/); expect(() => hollow(b, [77], 3)).toThrow(/ścian/); expect(() => hollow(b, top, 3, [2, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0])).toThrow(/nierówno/); expect(() => hollow(b, [0, 1, 2, 3, 4, 5], 3)).toThrow();
    const thin = union(b, box(4, 50, 30), shift3(0, 0, 30)); expect(() => hollow(thin, flat(thin, 'x', 80), 3)).toThrow(/za gruba/);
    const disc = { closed: true as const, pts: [{ x: -6, y: 0, bulge: 1 }, { x: 6, y: 0, bulge: 1 }] }; const boss = hole(b, { boss: true, d: 12, depth: 10, slot: { length: 12, r: 0, loops: [disc] } }, { x: 40, y: 25, z: 99 }, UP, X); expect(() => hollow(boss, flat(boss, 'z', 30), 3)).toThrow(/stoi nadlew/); expect(() => hollow(boss, flat(boss, 'z', 40), 3)).toThrow(/samej bryły/);
    const s = one({ op: 'sphere', r: 20 }); expect(() => hollow(s, [0], 3)).toThrow();
  });
});

describe('SKORUPA', () => {
  let doc: Drawing; let cad: CommandManager; let log: string[]; let shown: string[];
  const solve = (job: Job) => ({ done: (async (): Promise<JobResult> => runJob(oc, job))(), cancel: () => {} });
  const type = async (...rows: string[]) => { for (const r of rows) cad.submit(r); for (let i = 0; i < 200 && cad.ask?.kind === 'wait'; i++) await new Promise((x) => setTimeout(x, 4)); };
  const solids = () => [...doc.entities.values()].filter((e): e is SolidEnt => e.type === 'solid');
  const state = () => JSON.stringify(snapshot(doc));
  beforeEach(() => {
    doc = new Drawing(); log = []; shown = []; const view = new View(); view.width = 800; view.height = 600; view.scale = 5;
    cad = new CommandManager({ doc, view, selection: new Selection(doc), print: (m) => log.push(m), redraw: () => {}, ui: (n: string) => { shown.push(n); }, changed: () => {}, solve }, COMMANDS);
    doc.transact('t', (tx) => { tx.add({ type: 'solid', shape: box(80, 50, 30), m: I3 }); });
  });
  it('ściana wskazana w 3D, liczba zmienia grubość, jedno cofnięcie', async () => {
    const was = state(); await type('SKORUPA', '3'); expect(shown).toContain('space-open'); const [e] = solids(); const [top] = flat(e!.shape, 'z', 30); cad.answer({ t: 'face', e: e!, i: top! }); expect(cad.ask).toMatchObject({ kind: 'face', chosen: [{ id: e!.id, i: top }] }); expect(cad.ask!.prompt).toMatch(/grubość 3.*wybrano 1/); cad.answer({ t: 'face', e: e!, i: top! }); expect(cad.ask).toMatchObject({ chosen: [] }); cad.answer({ t: 'face', e: e!, i: top! }); await type(''); expect(cad.active).toBeNull(); expect(solids()[0]!.shape.volume!).toBeCloseTo(OPEN, 4); expect(log.at(-1)).toBe('Wydrążono bryłę: ścianka 3, zostało 27% materiału'); doc.undo(); expect(state()).toBe(was); await type('SHELL'); expect(cad.ask!.prompt).toContain('grubość 3'); await type('G', '2,5'); expect(cad.ask!.prompt).toContain('grubość 2,5'); cad.cancel(); expect(state()).toBe(was);
  });
  it('za gruba ścianka nie zmienia rysunku, a bez wskazania nic się nie dzieje', async () => { const was = state(); await type('SKORUPA', '26'); const [e] = solids(); cad.answer({ t: 'face', e: e!, i: flat(e!.shape, 'z', 30)[0]! }); await type(''); expect(state()).toBe(was); expect(log.at(-1)).toMatch(/za gruba/); await type('SKORUPA', ''); expect(state()).toBe(was); expect(cad.active).toBeNull(); expect(v(0, 0)).toBeTruthy(); });
});
