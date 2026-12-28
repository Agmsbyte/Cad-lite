import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { COMMANDS } from '../src/commands';
import { holdThickness } from '../src/commands/shell';
import { Drawing } from '../src/document/document';
import { describeHole } from '../src/document/features';
import { faceCount, faceTriangles } from '../src/document/faces';
import { ribSpec } from '../src/document/pocket';
import type { Shape, SolidEnt } from '../src/document/types';
import { I3, type Mat3D, type Vec3, shift3 } from '../src/geometry/mat3d';
import { CommandManager, Selection } from '../src/interaction/command';
import { View } from '../src/interaction/view';
import { parse, save, snapshot } from '../src/io/native';
import { runJob } from '../src/kernel/ops';
import type { HoleSpec, Job, JobResult, Placed } from '../src/kernel/protocol';

let oc: OpenCascadeInstance;
beforeAll(async () => { oc = await loadForNode(); }, 30000);
const one = (job: unknown): Shape => runJob(oc, job as Job).shapes![0]!;
const at = (s: Shape, m: Mat3D = I3): Placed => ({ brep: s.brep!, m, ...(s.features && { features: s.features }), ...(s.hollow && { hollow: s.hollow }) });
const box = (w: number, d: number, h: number) => one({ op: 'box', w, d, h });
const flat = (s: Shape, k: 'x' | 'y' | 'z', value: number) => Array.from({ length: faceCount(s) }, (_, i) => i).filter((i) => faceTriangles(s, i).flat().every((p) => Math.abs(p[k] - value) < 1e-6));
const hollow = (s: Shape, t: number, m = I3) => one({ op: 'shell', a: at(s, m), faces: flat(s, 'z', 30), t });
const again = (s: Shape, t: number, m = I3) => one({ op: 'reshell', a: at(s, m), t });
const hole = (s: Shape, spec: HoleSpec, p: Vec3, dir: Vec3, u?: Vec3) => one({ op: 'hole', a: at(s), spec, spots: [{ p, dir, ...(u && { u }) }] });
const fillet = (s: Shape, size: number, test: (e: readonly number[]) => boolean) => one({ op: 'fillet', a: at(s), edges: s.edges.filter(test), size });
const upright = (x: number, y: number) => (e: readonly number[]) => Math.abs(e[2]! - e.at(-1)!) > 1 && e.length === 6 && Math.abs(e[0]! - x) < 1e-6 && Math.abs(e[1]! - y) < 1e-6;
const names = (s: Shape) => (s.features ?? []).map((f) => `${f.id} ${describeHole(f, 1, ',')}`).sort();
const DOWN = { x: 0, y: 0, z: -1 }; const UP = { x: 0, y: 0, z: 1 }; const X = { x: 1, y: 0, z: 0 };
const disc = (r: number) => ({ closed: true as const, pts: [{ x: -r, y: 0, bulge: 1 }, { x: r, y: 0, bulge: 1 }] });
const BOX = 80 * 50 * 30; const open = (t: number) => BOX - (80 - 2 * t) * (50 - 2 * t) * (30 - t);
const rounded = (w: number, d: number, r: number) => w * d - (4 - Math.PI) * r * r;

describe('zmiana grubości skorupy', () => {
it('słupek równy z brzegiem zostaje równy z brzegiem, a niższy zachowuje wysokość', () => {
    const b = one({ op: 'box', w: 80, d: 50, h: 30 }); const top = Array.from({ length: faceCount(b) }, (_, i) => i).filter((i) => faceTriangles(b, i).flat().every((p) => Math.abs(p.z - 30) < 1e-6)); const s = one({ op: 'shell', a: at(b), faces: top, t: 3 });
    const post = (a: Shape, x: number, depth: number) => one({ op: 'hole', a: at(a), spec: { boss: true, d: 8, depth, slot: { length: 8, r: 0, loops: [{ closed: true, pts: [{ x: -4, y: 0, bulge: 1 }, { x: 4, y: 0, bulge: 1 }] }] } }, spots: [{ p: { x, y: 25, z: 99 }, dir: { x: 0, y: 0, z: 1 }, u: { x: 1, y: 0, z: 0 } }] });
    const a = post(post(s, 20, 27), 60, 12); for (const t of [5, 2]) { const r = one({ op: 'reshell', a: at(a), t }); expect(Math.max(...r.pos.filter((_, i) => i % 3 === 2))).toBeCloseTo(30, 6); expect(r.features!.filter((f) => f.kind === 'boss').map((f) => f.depth!)).toEqual([expect.closeTo(30 - t, 6), expect.closeTo(12, 6)]); }
  }, 20000);
  it('cieńsza, grubsza i z powrotem, także na powiększonej bryle', () => {
    const s = hollow(box(80, 50, 30), 3); expect(s.hollow).toMatchObject({ t: 3 }); let q = s; for (const t of [2, 5, 1, 3]) { q = again(q, t); expect(q.volume!).toBeCloseTo(open(t), 3); expect(faceCount(q)).toBe(11); expect(q.hollow!.t).toBeCloseTo(t, 9); }
    const big: Mat3D = [0, 2, 0, -2, 0, 0, 0, 0, 2, 10, 20, 30]; expect(again(s, 4, big).volume!).toBeCloseTo(open(2), 3);
  });
  it.each([2, 4])('otwory, kieszeń i nadlew sprzed skorupy wychodzą tak samo, jak gdyby od razu miała %i mm', (t) => {
    let b = hole(box(80, 50, 30), { d: 8, depth: null }, { x: 20, y: 20, z: 99 }, DOWN); b = hole(b, { d: 6, depth: 8, flat: true }, { x: -9, y: 30, z: 15 }, X); b = hole(b, { d: 12, depth: 5, slot: { length: 18, r: 3 } }, { x: 55, y: 25, z: -9 }, UP, X); b = hole(b, { boss: true, d: 10, depth: 7, slot: { length: 10, r: 0, loops: [disc(5)] } }, { x: 99, y: 25, z: 15 }, X, { x: 0, y: 1, z: 0 });
    const [q, w] = [again(hollow(b, 3), t), hollow(b, t)]; expect(q.volume!).toBeCloseTo(w.volume!, 2); expect(names(q)).toEqual(names(w)); expect(faceCount(q)).toBe(faceCount(w));
  });
  it('okno przez obie ściany i otwór tylko w jednej zostają takie, jakie były', () => {
    let s = hollow(box(80, 50, 30), 3); s = hole(s, { d: 8, depth: null, slot: { length: 14, r: 0 } }, { x: 30, y: -9, z: 15 }, { x: 0, y: 1, z: 0 }, X); s = hole(s, { d: 6, depth: 5, flat: true }, { x: -9, y: 40, z: 15 }, X); const want = (t: number) => open(t) - 112 * 2 * t - Math.PI * 9 * t; expect(s.volume!).toBeCloseTo(want(3), 2); for (const t of [2, 4]) expect(again(s, t).volume!).toBeCloseTo(want(t), 2);
  });
  it('słupek z otworem, otwory w dnie, w boku i w brzegu dodane po skorupie jadą za ścianką', () => {
    let s = hollow(box(80, 50, 30), 3); s = hole(s, { boss: true, d: 10, depth: 15, slot: { length: 10, r: 0, loops: [disc(5)] } }, { x: 40, y: 25, z: 99 }, UP, X); s = hole(s, { d: 4, depth: 8, flat: true }, { x: 40, y: 25, z: 99 }, DOWN); s = hole(s, { d: 7, depth: null }, { x: 15, y: 15, z: 99 }, DOWN); s = hole(s, { d: 5, depth: null }, { x: -9, y: 12, z: 20 }, X); s = hole(s, { d: 1, depth: 6, flat: true }, { x: 60, y: 1, z: 99 }, DOWN);
    const want = (t: number) => open(t) + Math.PI * (25 * 15 - 4 * 8 - 12.25 * t - 6.25 * 2 * t - 0.25 * 6); expect(s.volume!).toBeCloseTo(want(3), 2); const before = names(s);
    for (const t of [2, 5]) { const q = again(s, t); expect(q.volume!).toBeCloseTo(want(t), 2); expect(names(q)).toEqual(before); expect(q.features!.find((f) => f.kind === 'boss')!.at.z).toBeCloseTo(t, 6); expect(again(q, 3).volume!).toBeCloseTo(want(3), 2); }
    expect(again(again(s, 6), 1.5).volume!).toBeCloseTo(want(1.5), 2);
  });
  it('żebro w środku dochodzi do przesuniętej ściany', () => {
    let s = hollow(box(80, 50, 30), 3); s = hole(s, ribSpec(25, 4, [20, 0]), { x: 15.5, y: 25, z: 99 }, UP, X); expect(s.features![0]!.slot!.length).toBeCloseTo(25, 6); for (const t of [2, 5]) { const q = again(s, t); const f = q.features![0]!; expect(f.slot!.length).toBeCloseTo(28 - t, 6); expect(f.at.z).toBeCloseTo(t, 6); expect(q.volume!).toBeCloseTo(open(t) + ((28 - t) * 20 * 4) / 2, 2); expect(again(again(q, 1), 4).features![0]!.slot!.length).toBeCloseTo(24, 6); }
  });
  it('zaokrąglenia zrobione po skorupie: zewnętrzne zostają, wewnętrzne znikają', () => {
    let s = hollow(box(80, 50, 30), 3); for (const [x, y] of [[0, 0], [80, 0], [80, 50], [0, 50]] as const) s = fillet(s, 4, upright(x, y)); expect(s.hollow!.soft).toBeUndefined(); const q = again(s, 2); expect(q.volume!).toBeCloseTo(rounded(80, 50, 4) * 30 - rounded(76, 46, 2) * 28, 2);
    let w = hollow(box(80, 50, 30), 3); w = fillet(w, 2, upright(3, 3)); expect(w.hollow!.soft).toBe(true); expect(again(w, 2).volume!).toBeCloseTo(open(2), 2); expect(again(w, 2).hollow!.soft).toBeUndefined();
  });
  it('mówi, dlaczego grubości nie da się zmienić', () => {
    const s = hollow(box(80, 50, 30), 3); const top = (e: readonly number[]) => e.length === 6 && e.every((n, i) => i % 3 !== 2 || Math.abs(n - 30) < 1e-6) && Math.abs(e[1]! - 3) < 1e-6 && Math.abs(e[4]! - 3) < 1e-6; const rim = fillet(s, 1, top); expect(rim.hollow).toEqual({ t: 3, fixed: 'rim' }); expect(() => again(rim, 2)).toThrow(/brzeg/);
    const leaned = one({ op: 'draft', a: at(s), faces: flat(s, 'x', 80), angle: 0.05 }); expect(leaned.hollow).toEqual({ t: 3, fixed: 'draft' }); expect(() => again(leaned, 2)).toThrow(/pochylon/); expect(one({ op: 'union', a: [at(s)], b: [at(box(10, 10, 10), shift3(80, 0, 0))] }).hollow).toBeUndefined();
    expect(() => again(s, 25)).toThrow(/za gruba/); expect(() => again(s, 0)).toThrow(/większa od zera/); expect(() => again(box(8, 8, 8), 1)).toThrow(/nie jest skorupą/);
  });
  it('usunięty i zmieniony otwór sprzed skorupy nie wraca', () => {
    const b = hole(box(80, 50, 30), { d: 6, depth: 8, flat: true }, { x: -9, y: 25, z: 15 }, X); const s = hollow(b, 3); const gone = one({ op: 'hole', a: at(s), spots: [], drop: [s.features![0]!.id!] }); expect(gone.hollow).toMatchObject({ around: [] }); expect(again(gone, 2).volume!).toBeCloseTo(open(2), 2);
  });
});

describe('SKORUPA na gotowej skorupie', () => {
  let doc: Drawing; let cad: CommandManager; let sel: Selection; let log: string[]; let shown: string[];
  const solve = (job: Job) => ({ done: (async (): Promise<JobResult> => runJob(oc, job))(), cancel: () => {} });
  const type = async (...rows: string[]) => { for (const r of rows) cad.submit(r); for (let i = 0; i < 400 && cad.ask?.kind === 'wait'; i++) await new Promise((x) => setTimeout(x, 4)); };
  const solid = () => [...doc.entities.values()].find((e): e is SolidEnt => e.type === 'solid')!;
  const state = () => JSON.stringify(snapshot(doc));
  beforeEach(() => {
    doc = new Drawing(); log = []; shown = []; sel = new Selection(doc); holdThickness(null); const view = new View(); view.width = 800; view.height = 600; view.scale = 5;
    cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: (n: string) => { shown.push(n); }, changed: () => {}, solve }, COMMANDS); doc.transact('t', (tx) => { tx.add({ type: 'solid', shape: hollow(box(80, 50, 30), 3), m: I3 }); });
  });
  it('pyta od razu o nową grubość, a pole w panelu zmienia ją bez pytania', async () => {
    const was = state(); await type('SKORUPA'); expect(cad.ask).toMatchObject({ kind: 'number', def: '3' }); expect(shown).toEqual([]); await type('2'); expect(cad.active).toBeNull(); expect(solid().shape.volume!).toBeCloseTo(open(2), 3); expect(log.at(-1)).toBe('Zmieniono grubość ścianki: 3 → 2'); doc.undo(); expect(state()).toBe(was);
    holdThickness({ solid: solid().id, t: 4.5 }); await type('SKORUPA'); expect(cad.active).toBeNull(); expect(solid().shape.volume!).toBeCloseTo(open(4.5), 3); expect(log.at(-1)).toBe('Zmieniono grubość ścianki: 3 → 4,5'); await type('SKORUPA', ''); expect(log.at(-1)).not.toContain('Zmieniono grubość ścianki: 4,5 →'); expect(solid().shape.volume!).toBeCloseTo(open(4.5), 3);
  });
  it('przy kilku bryłach wskazanie ściany skorupy pyta o grubość, a zwykłej bryły ją wydrąża', async () => {
    doc.transact('b', (tx) => { tx.add({ type: 'solid', shape: box(40, 40, 30), m: shift3(200, 0, 0) }); }); await type('SKORUPA'); expect(cad.ask?.kind).toBe('face'); cad.answer({ t: 'face', e: solid(), i: 0 }); expect(cad.ask).toMatchObject({ kind: 'number', def: '3' }); await type('2'); expect(solid().shape.volume!).toBeCloseTo(open(2), 3); sel.replace([solid().id]); await type('SKORUPA'); expect(cad.ask).toMatchObject({ kind: 'number', def: '2' }); cad.cancel();
  });
  it('za gruba zostawia rysunek bez zmian; plik pamięta wnętrze', async () => {
    const was = state(); await type('SKORUPA', '26'); expect(state()).toBe(was); expect(log.at(-1)).toMatch(/za gruba/); const raw = save(doc); expect(JSON.parse(raw).version).toBe(24); const back = new Drawing(); back.load(parse(raw)); expect(JSON.stringify(snapshot(back))).toBe(was); const s = [...back.entities.values()].find((e): e is SolidEnt => e.type === 'solid')!; expect(again(s.shape, 2).volume!).toBeCloseTo(open(2), 3);
    for (const patch of [{ t: 0 }, { t: 'x' }, { core: 5 }, { gates: [1] }, { gates: [] }, { around: ['a'] }, { fixed: 'x' }]) { const bad = JSON.parse(raw); bad.shapes[0].hollow = { ...bad.shapes[0].hollow, ...patch }; expect(parse(JSON.stringify(bad)).entities.some((e) => e.type === 'solid')).toBe(false); }
  });
});
