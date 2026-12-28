import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { COMMANDS } from '../src/commands';
import { type BoltPlan, boltsOf, holdBolts } from '../src/commands/bolts';
import { type LidPlan, holdLid } from '../src/commands/lid';
import { holdThickness } from '../src/commands/shell';
import { Drawing } from '../src/document/document';
import { faceCount, faceTriangles } from '../src/document/faces';
import type { Shape, SolidEnt } from '../src/document/types';
import { I3, type Mat3D, shift3 } from '../src/geometry/mat3d';
import { CommandManager, Selection } from '../src/interaction/command';
import { View } from '../src/interaction/view';
import { parse, save, snapshot } from '../src/io/native';
import { runJob } from '../src/kernel/ops';
import type { Job, JobResult, Placed } from '../src/kernel/protocol';

let oc: OpenCascadeInstance;
beforeAll(async () => { oc = await loadForNode(); }, 30000);
const run = (job: unknown) => runJob(oc, job as Job);
const one = (job: unknown): Shape => run(job).shapes![0]!;
const at = (s: Shape, m: Mat3D = I3): Placed => ({ brep: s.brep!, m, ...(s.features && { features: s.features }), ...(s.hollow && { hollow: s.hollow }), ...(s.cover && { cover: s.cover }) });
const flat = (s: Shape, z: number) => Array.from({ length: faceCount(s) }, (_, i) => i).filter((i) => faceTriangles(s, i).flat().every((p) => Math.abs(p.z - z) < 1e-6));
const box = () => one({ op: 'box', w: 80, d: 50, h: 30 });
const hollow = (t: number, s = box()) => one({ op: 'shell', a: at(s), faces: flat(s, 30), t });
const DIMS = { plate: 3, height: 5, width: 2, gap: 0.2 };
const lidOf = (s: Shape, p: Partial<LidPlan> = {}) => one({ op: 'lid', a: at(s), ...DIMS, ...p });
const PLAN: BoltPlan = { size: 'M3', head: 'sink', post: 7, count: null };
const bolt = (s: Shape, l: Shape, p: Partial<BoltPlan> = {}) => run({ op: 'bolt', a: at(s), b: at(l), ...boltsOf({ ...PLAN, ...p }, 1) }).shapes! as [Shape, Shape];
const refit = (s: Shape, l: Shape, job: object = {}) => { const r = run({ op: 'refit', a: at(s), lids: [at(l)], ...job }); const [a, b] = r.shapes!; return { a: a!, b: b!, r }; };
const clash = (a: Shape, b: Shape) => { try { return one({ op: 'intersect', a: [at(a)], b: [at(b)] }).volume!; } catch (e) { expect((e as Error).message).toMatch(/części wspólnej/); return 0; } };
const taps = (s: Shape) => (s.features ?? []).filter((f) => f.thread); const holes = (s: Shape) => (s.features ?? []).filter((f) => f.kind === 'hole' && !f.thread);
const spots = (s: Shape, l = taps(s)) => l.map((f) => [f.at.x, f.at.y].map((x) => x.toFixed(2)).join()).sort();
const close = (s: Shape, t: Shape) => expect(s.volume!).toBeCloseTo(t.volume!, 1);

describe('pokrywa idzie za skorupą', () => {
  it('pamięta swoje wymiary i rant', () => {
    const l = lidOf(hollow(3)); expect(l.cover).toMatchObject(DIMS); expect(l.cover!.area).toBeCloseTo(4000, 3); expect(l.cover!.at.z).toBeCloseTo(30, 6); expect(l.cover!.n.z).toBeCloseTo(1, 9); expect(typeof l.cover!.ring).toBe('string'); expect(lidOf(hollow(3), { height: 0 }).cover!.ring).toBeUndefined();
    const big: Mat3D = [2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0]; expect(one({ op: 'lid', a: at(hollow(3), big), plate: 6, height: 10, width: 4, gap: 0.4 }).cover).toMatchObject(DIMS);
  });
  it('zmiana grubości: taki sam wynik jak robiony od nowa', () => {
    const s = hollow(3); const l = lidOf(s); for (const t of [2, 4.5]) { const { a, b, r } = refit(s, l, { t }); const fresh = hollow(t); close(a, fresh); close(b, lidOf(fresh)); expect(clash(a, b)).toBe(0); expect(b.cover).toMatchObject(DIMS); expect(r.failed).toBeUndefined(); expect(r.notes ?? []).toEqual([]); }
  }, 20000);
  it('razem ze śrubami, także dwa razy pod rząd', () => {
    const s = hollow(3); const [a0, b0] = bolt(s, lidOf(s)); expect(b0.cover!.bolts!.posts).toHaveLength(8); expect(b0.cover!.bolts!.holes).toHaveLength(4); let [a, b] = [a0, b0];
    for (const t of [4, 2]) { ({ a, b } = refit(a, b, { t })); const f = hollow(t); const [x, y] = bolt(f, lidOf(f)); close(a, x); close(b, y); expect(taps(a)).toHaveLength(4); expect(spots(a)).toEqual(spots(x)); expect(spots(b, holes(b))).toEqual(spots(a)); expect(clash(a, b)).toBe(0); }
  }, 30000);
  it('to, co dorobiono na płycie i pod nią, zostaje', () => {
    const s = hollow(3); let l = lidOf(s); l = one({ op: 'hole', a: at(l), spec: { d: 10, depth: null }, spots: [{ p: { x: 40, y: 25, z: 99 }, dir: { x: 0, y: 0, z: -1 } }] }); l = one({ op: 'fillet', a: at(l), edges: l.edges.filter((e) => e.every((n, i) => i % 3 !== 2 || Math.abs(n - 33) < 1e-6) && e.length === 6), size: 1 }); expect(l.cover).toBeDefined();
    const { b, r } = refit(s, l, { t: 2 }); expect(holes(b).map((f) => f.d)).toEqual([10]); expect(r.notes ?? []).toEqual([]); const f = lidOf(hollow(2)); const less = lidOf(s).volume! - l.volume!; expect(b.volume!).toBeCloseTo(f.volume! - less, 1);
  }, 20000);
  it('nowe wymiary pokrywy: grubsza płyta trzyma otwory i śruby, a o utraconych zaokrągleniach mówi', () => {
    const s = hollow(3); let l = lidOf(s); l = one({ op: 'hole', a: at(l), spec: { d: 10, depth: null }, spots: [{ p: { x: 40, y: 25, z: 99 }, dir: { x: 0, y: 0, z: -1 } }] }); const [a, b] = bolt(s, l); const q = refit(a, b, { lid: { plate: 5, height: 8, width: 1.5, gap: 0.3 } }); expect(q.b.cover).toMatchObject({ plate: 5, height: 8, width: 1.5, gap: 0.3 }); expect(holes(q.b).map((f) => f.d).sort((x, y) => x - y)).toEqual([3.4, 3.4, 3.4, 3.4, 10].map((d) => expect.closeTo(d, 6))); expect(q.r.notes ?? []).toEqual([]); expect(clash(q.a, q.b)).toBe(0); close(q.a, a);
    const fresh = bolt(s, one({ op: 'hole', a: at(lidOf(s, { plate: 5, height: 8, width: 1.5, gap: 0.3 })), spec: { d: 10, depth: null }, spots: [{ p: { x: 40, y: 25, z: 99 }, dir: { x: 0, y: 0, z: -1 } }] }))[1]; close(q.b, fresh);
    const soft = one({ op: 'fillet', a: at(lidOf(s)), edges: lidOf(s).edges.filter((e) => e.every((n, i) => i % 3 !== 2 || Math.abs(n - 33) < 1e-6)), size: 1 }); expect(refit(s, soft, { lid: { ...DIMS, plate: 5 } }).r.notes).toEqual(['plate']); expect(refit(s, soft, { lid: { ...DIMS, gap: 0.5 } }).r.notes ?? []).toEqual([]);
  }, 30000);
  it('samo dopasowanie po zaokrągleniu krawędzi skorupy i po dostawieniu słupka', () => {
    const upright = (e: readonly number[]) => Math.abs(e[2]! - e.at(-1)!) > 25 && e.length === 6 && [0, 80].some((x) => Math.abs(e[0]! - x) < 1e-6) && [0, 50].some((y) => Math.abs(e[1]! - y) < 1e-6);
    const s = hollow(3); for (const bolted of [false, true]) { const [a, b] = bolted ? bolt(s, lidOf(s)) : [s, lidOf(s)]; const round = one({ op: 'fillet', a: at(a), edges: a.edges.filter(upright), size: 2.5 }); expect(round.volume!).toBeLessThan(a.volume! - 10); const q = refit(round, b); const f = one({ op: 'fillet', a: at(s), edges: s.edges.filter(upright), size: 2.5 }); const [x, y] = bolted ? bolt(f, lidOf(f)) : [f, lidOf(f)]; close(q.a, x); close(q.b, y); expect(q.r.notes ?? []).toEqual([]); expect(clash(q.a, q.b)).toBe(0); }
    const post = one({ op: 'hole', a: at(s), spec: { boss: true, d: 8, depth: 27, slot: { length: 8, r: 0, loops: [{ closed: true, pts: [{ x: -4, y: 0, bulge: 1 }, { x: 4, y: 0, bulge: 1 }] }] } }, spots: [{ p: { x: 6, y: 25, z: 99 }, dir: { x: 0, y: 0, z: 1 }, u: { x: 1, y: 0, z: 0 } }] }); const l = lidOf(s); expect(clash(post, l)).toBeGreaterThan(1); expect(clash(post, refit(post, l).b)).toBe(0);
  }, 30000);
  it('inne śruby i bez śrub', () => {
    const s = hollow(3); const l = lidOf(s); const [a, b] = bolt(s, l); const q = refit(a, b, { bolts: boltsOf({ size: 'M4', head: '', post: 9, count: null }, 1) }); expect(taps(q.a).map((f) => f.thread!.name)).toEqual(['M4', 'M4', 'M4', 'M4']); const [x, y] = bolt(s, l, { size: 'M4', head: '', post: 9 }); close(q.a, x); close(q.b, y);
    const none = refit(a, b, { bolts: null }); close(none.a, s); close(none.b, l); expect(none.b.cover!.bolts).toBeUndefined(); expect(none.a.features ?? []).toHaveLength(0);
  }, 30000);
  it('czego nie da się dopasować, zostaje, a skorupa i tak się zmienia', () => {
    const s = hollow(3); const l = lidOf(s, { width: 17 }); const { a, b, r } = refit(s, l, { t: 10 }); close(a, hollow(10)); expect(b.volume!).toBeCloseTo(l.volume!, 6); expect(r.failed).toMatchObject({ what: 'lid', why: expect.stringMatching(/za gruby/) }); expect(() => refit(s, lidOf(s), { lid: { ...DIMS, width: 25 } })).toThrow(/za gruby/);
    const [p, q] = bolt(s, lidOf(s)); const tap = taps(p)[0]!; const hand = one({ op: 'hole', a: at(p), spots: [], drop: [tap.id] }); const w = refit(hand, q, { t: 4 }); expect(w.r.notes).toEqual(['hand']); expect(taps(w.a)).toHaveLength(3); expect(clash(w.a, w.b)).toBe(0);
  }, 30000);
});

describe('komendy na parze skorupa i pokrywa', () => {
  let doc: Drawing; let cad: CommandManager; let sel: Selection; let log: string[]; let shown: string[];
  const solve = (job: Job) => ({ done: (async (): Promise<JobResult> => runJob(oc, job))(), cancel: () => {} });
  const type = async (...rows: string[]) => { for (const r of rows) { cad.submit(r); for (let i = 0; i < 2500 && cad.ask?.kind === 'wait'; i++) await new Promise((x) => setTimeout(x, 4)); } };
  const solids = () => [...doc.entities.values()].filter((e): e is SolidEnt => e.type === 'solid');
  beforeEach(async () => {
    doc = new Drawing(); log = []; shown = []; sel = new Selection(doc); holdBolts(null); holdLid(null); holdThickness(null); const view = new View(); view.width = 800; view.height = 600; view.scale = 5; cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: (n: string) => { shown.push(n); }, changed: () => {}, solve }, COMMANDS);
    doc.transact('t', (tx) => { tx.add({ type: 'solid', shape: hollow(3), m: shift3(10, 0, 0) }); }); holdLid(DIMS); await type('POKRYWA'); holdBolts(PLAN); await type('SKRECANIE');
  });
  it('grubość skorupy zmienia obie bryły jednym krokiem', async () => {
    const [s, l] = solids(); expect(l!.covers).toBe(s!.id); const was = JSON.stringify(snapshot(doc)); holdThickness({ solid: s!.id, t: 4 }); await type('SKORUPA'); expect(log.at(-1)).toBe('Zmieniono grubość ścianki: 3 → 4. Dopasowano pokrywę i śruby'); const [a, b] = solids(); expect(spots(a!.shape)).toEqual(spots(b!.shape, holes(b!.shape))); expect(clash(a!.shape, b!.shape)).toBe(0); doc.undo(); expect(JSON.stringify(snapshot(doc))).toBe(was);
  }, 20000);
  it('pokrywa odsunięta na bok też się zmienia i zostaje na boku', async () => {
    const [s, l] = solids(); doc.transact('m', (tx) => { tx.replace({ ...l!, m: shift3(200, 5, 40) }); }); holdThickness({ solid: s!.id, t: 2 }); await type('SKORUPA'); const [, b] = solids(); expect(b!.m).toEqual(shift3(200, 5, 40)); expect(b!.shape.volume!).not.toBeCloseTo(l!.shape.volume!, 0);
  }, 20000);
  it('POKRYWA i SKRECANIE na gotowej parze zmieniają ją, a nie dodają drugiej', async () => {
    shown.length = 0; await type('POKRYWA'); expect(shown).toEqual(['lid']); holdLid({ ...DIMS, plate: 4 }); await type('POKRYWA'); expect(solids()).toHaveLength(2); expect(solids()[1]!.shape.cover!.plate).toBeCloseTo(4, 9); expect(log.at(-1)).toMatch(/^Zmieniono pokrywę: płyta 4, rant 5×2, luz 0,2/);
    holdBolts({ size: 'M4', head: '', post: 9, count: null }); await type('SKRECANIE'); expect(taps(solids()[0]!.shape)[0]!.thread!.name).toBe('M4'); expect(taps(solids()[0]!.shape)).toHaveLength(4); expect(log.at(-1)).toMatch(/^Zmieniono śruby: 4× M4/); holdBolts('none'); await type('SKRECANIE'); expect(taps(solids()[0]!.shape)).toHaveLength(0); expect(log.at(-1)).toBe('Usunięto śruby, słupki i otwory pod nie'); expect(solids()[1]!.shape.cover!.bolts).toBeUndefined();
  }, 30000);
  it('skopiowana para trzyma się razem, a plik pamięta powiązanie', async () => {
    sel.replace(solids().map((e) => e.id)); await type('KOPIUJ', '0,0', '300,0', ''); if (cad.active) cad.cancel(); const all = solids(); expect(all).toHaveLength(4); expect(all[3]!.covers).toBe(all[2]!.id); expect(all[1]!.covers).toBe(all[0]!.id);
    const text = save(doc); expect(JSON.parse(text).version).toBe(25); const back = parse(text); const again = back.entities.filter((e): e is SolidEnt => e.type === 'solid'); expect(again[1]!.covers).toBe(again[0]!.id); expect(again[1]!.shape.cover).toEqual(all[1]!.shape.cover); const bad = JSON.parse(text); for (const x of bad.shapes) if (x.cover) x.cover.plate = -1; expect(parse(JSON.stringify(bad)).entities.filter((e) => e.type === 'solid')).toHaveLength(2);
    doc.transact('x', (tx) => { tx.erase(all[1]!.id); tx.erase(all[3]!.id); }); expect(JSON.parse(save(doc)).version).toBe(24);
  }, 20000);
});
