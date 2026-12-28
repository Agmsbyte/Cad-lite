import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { COMMANDS } from '../src/commands';
import { type BoltPlan, boltsOf, holdBolts } from '../src/commands/bolts';
import { Drawing } from '../src/document/document';
import { faceCount, faceTriangles } from '../src/document/faces';
import type { Feature, Shape, SolidEnt } from '../src/document/types';
import { I3, type Mat3D, type Vec3, shift3 } from '../src/geometry/mat3d';
import { CommandManager, Selection } from '../src/interaction/command';
import { View } from '../src/interaction/view';
import { snapshot } from '../src/io/native';
import { runJob } from '../src/kernel/ops';
import type { HoleSpec, Job, JobResult, Placed } from '../src/kernel/protocol';
import { boltFrom, boltStart } from '../src/ui/boltDialog';

let oc: OpenCascadeInstance;
beforeAll(async () => { oc = await loadForNode(); }, 30000);
const run = (job: unknown) => runJob(oc, job as Job).shapes!;
const one = (job: unknown): Shape => run(job)[0]!;
const at = (s: Shape, m: Mat3D = I3): Placed => ({ brep: s.brep!, m, ...(s.features && { features: s.features }), ...(s.hollow && { hollow: s.hollow }) });
const box = (w: number, d: number, h: number) => one({ op: 'box', w, d, h });
const flat = (s: Shape, k: 'x' | 'y' | 'z', value: number) => Array.from({ length: faceCount(s) }, (_, i) => i).filter((i) => faceTriangles(s, i).flat().every((p) => Math.abs(p[k] - value) < 1e-6));
const hollow = (s: Shape, t = 3, top = 30) => one({ op: 'shell', a: at(s), faces: flat(s, 'z', top), t });
const lidOf = (s: Shape, p: object = {}) => one({ op: 'lid', a: at(s), plate: 3, height: 5, width: 2, gap: 0.2, ...p });
const hole = (s: Shape, spec: HoleSpec, p: Vec3, dir: Vec3, u?: Vec3) => one({ op: 'hole', a: at(s), spec, spots: [{ p, dir, ...(u && { u }) }] });
const PLAN: BoltPlan = { size: 'M3', head: 'sink', post: 7, count: null };
const bolt = (s: Shape, l: Shape, plan: Partial<BoltPlan> = {}, ma = I3, mb = ma) => { const [a, b] = run({ op: 'bolt', a: at(s, ma), b: at(l, mb), ...boltsOf({ ...PLAN, ...plan }, 1) }); return { a: a!, b: b! }; };
const clash = (a: Shape, b: Shape) => { try { return one({ op: 'intersect', a: [at(a)], b: [at(b)] }).volume!; } catch (e) { expect((e as Error).message).toMatch(/części wspólnej/); return 0; } };
const taps = (s: Shape) => (s.features ?? []).filter((f) => f.thread); const posts = (s: Shape) => (s.features ?? []).filter((f) => f.kind === 'boss'); const holes = (s: Shape) => (s.features ?? []).filter((f) => f.kind === 'hole');
const spots = (l: readonly Feature[]) => l.map((f) => [f.at.x, f.at.y].map((x) => Math.round(x * 1000) / 1000).join()).sort();
const fillet = (s: Shape, size: number, test: (e: readonly number[]) => boolean) => one({ op: 'fillet', a: at(s), edges: s.edges.filter(test), size });
const upright = (e: readonly number[]) => Math.abs(e[2]! - e.at(-1)!) > 1;
const poly = (pts: [number, number][], height: number) => one({ op: 'extrude', profiles: [{ outer: { closed: true, pts: pts.map(([x, y]) => ({ x, y })) }, holes: [] }], height });

describe('skręcanie pokrywy', () => {
  it('słupki w narożach z gwintem, a nad nimi otwory w pokrywie', () => {
    const s = hollow(box(80, 50, 30)); const l = lidOf(s); const { a, b } = bolt(s, l);
    expect(posts(a)).toHaveLength(4); for (const f of posts(a)) { expect(f.d).toBeCloseTo(7, 6); expect(f.depth).toBeCloseTo(27, 6); }
    const t = taps(a); expect(t).toHaveLength(4); for (const f of t) { expect(f.thread).toMatchObject({ name: 'M3' }); expect(f.thread!.length).toBeCloseTo(7.5, 6); expect(f.depth).toBeCloseTo(10, 6); expect(f.at.z).toBeCloseTo(30, 6); expect(f.dir.z).toBeCloseTo(-1, 9); }
    const c = 3 + (0.98 * 3.5) / Math.SQRT2; for (const f of t) { expect(Math.min(f.at.x, 80 - f.at.x)).toBeCloseTo(c, 3); expect(Math.min(f.at.y, 50 - f.at.y)).toBeCloseTo(c, 3); } expect(new Set(spots(t)).size).toBe(4);
    const h = holes(b); expect(h).toHaveLength(4); expect(spots(h)).toEqual(spots(t)); for (const f of h) { expect(f.d).toBeCloseTo(3.4, 6); expect(f.depth).toBeNull(); expect(f.head).toMatchObject({ kind: 'sink' }); expect(f.at.z).toBeCloseTo(33, 6); }
    expect(clash(a, b)).toBe(0); expect(a.hollow).toBeDefined(); expect(b.volume!).toBeLessThan(l.volume!);
    // Rant omija słupki z tym samym luzem, jaki ma przy ściance, a w narożu nie zostaje po nim okruch.
    for (const f of t) { let near = Infinity; for (let i = 0; i < b.pos.length; i += 3) if (b.pos[i + 2]! < 29.9) near = Math.min(near, Math.hypot(b.pos[i]! - f.at.x, b.pos[i + 1]! - f.at.y)); expect(near).toBeGreaterThan(3.69); expect(near).toBeLessThan(4.6); }
  });
  it('łeb walcowy, łeb na wierzchu i pokrywa bez rantu', () => {
    const s = hollow(box(80, 50, 30)); const thick = lidOf(s, { plate: 5 }); expect(holes(bolt(s, thick, { head: 'bore' }).b)[0]!.head).toMatchObject({ kind: 'bore' }); const { b } = bolt(s, lidOf(s, { height: 0 }), { head: '', size: 'M4', post: 9 }); expect(holes(b)[0]!.head).toBeUndefined(); expect(b.volume!).toBeCloseTo(12000 - 4 * Math.PI * 2.25 ** 2 * 3, 2);
  });
  it('zaokrąglone naroża, kształt L i ścianki pochylone', () => {
    const r = hollow(fillet(box(80, 50, 30), 8, upright)); const q = bolt(r, lidOf(r)); expect(taps(q.a)).toHaveLength(4); expect(clash(q.a, q.b)).toBe(0);
    const L = hollow(poly([[0, 0], [90, 0], [90, 40], [40, 40], [40, 80], [0, 80]], 30)); const w = bolt(L, lidOf(L)); expect(taps(w.a)).toHaveLength(5); expect(clash(w.a, w.b)).toBe(0);
    for (const down of [false, true]) { const b0 = box(80, 50, 30); const d = one({ op: 'draft', a: at(b0), faces: runJob(oc, { op: 'walls', a: at(b0) } as Job).faces!, angle: 0.05, ...(down && { base: flat(b0, 'z', 30)[0]! }) }); const s = hollow(d); const p = bolt(s, lidOf(s)); expect(taps(p.a)).toHaveLength(4); expect(clash(p.a, p.b)).toBe(0); const span = (x: Shape) => { const l = x.pos.filter((_, i) => i % 3 === 0); return Math.max(...l) - Math.min(...l); }; expect(span(p.a)).toBeCloseTo(span(s), 6); }
  }, 20000);
  it('okrągłe otwarcie: po obwodzie, tyle śrub, ile trzeba', () => {
    const s = hollow(one({ op: 'cylinder', r: 25, h: 30 })); const l = lidOf(s); for (const count of [null, 3, 6]) { const { a, b } = bolt(s, l, { count }); const t = taps(a); expect(t).toHaveLength(count ?? 4); for (const f of t) expect(Math.hypot(f.at.x, f.at.y)).toBeCloseTo(22 - (0.98 * 3.5) / Math.SQRT2, 3); expect(clash(a, b)).toBe(0); }
  }, 20000);
  it('pokrywa odsunięta na bok, bryły obrócone i powiększone, obudowa bez pamięci wnętrza', () => {
    const s = hollow(box(80, 50, 30)); const l = lidOf(s); const want = bolt(s, l); const aside = bolt(s, l, {}, I3, shift3(200, 0, 40)); expect(aside.b.volume!).toBeCloseTo(want.b.volume!, 4); expect(spots(holes(aside.b))).toEqual(spots(holes(want.b)));
    const big: Mat3D = [0, 2, 0, -2, 0, 0, 0, 0, 2, 5, 6, 7]; const g = bolt(s, l, { post: 14, size: 'M6' }, big); expect(posts(g.a)[0]!.d).toBeCloseTo(7, 6); expect(taps(g.a)[0]!.thread!.d).toBeCloseTo(3, 6);
    const { hollow: _, ...bare } = s; const p = bolt(bare, l); expect(p.a.volume!).toBeCloseTo(want.a.volume!, 4); expect(taps(p.a)).toHaveLength(4);
  }, 20000);
  it('duże zaokrąglenie dna i brzegu: słupek stoi, a na zewnątrz nic nie wystaje', () => {
    const low = (z: number) => (e: readonly number[]) => e.every((n, i) => i % 3 !== 2 || Math.abs(n - z) < 1e-6); const outside = (a: Shape, whole: Shape) => { try { return one({ op: 'subtract', a: [at(a)], b: [at(whole)] }).volume!; } catch { return 0; } };
    for (const [r, t, up] of [[6, 1.5, 0], [5, 2, 8]] as const) { let whole = box(86, 48, 30); if (up) whole = fillet(whole, up, upright); whole = fillet(whole, r, low(0)); const s = hollow(whole, t); const { a, b } = bolt(s, lidOf(s), { post: 8 }); expect(taps(a)).toHaveLength(4); expect(outside(a, whole)).toBeLessThan(1e-3); expect(clash(a, b)).toBe(0); }
    const top = fillet(one({ op: 'cylinder', r: 30, h: 30 }), 1, low(30)); const s = hollow(top, 1.5); const { a } = bolt(s, lidOf(s), { post: 9, head: '' }); expect(outside(a, top)).toBeLessThan(1e-3);
  }, 20000);
  it('pochylone ścianki: nic na zewnątrz i żadnych krawędzi-okruchów', () => {
    const make = (w: number, d: number, H: number, deg: number, down: boolean, r: number, t: number) => { const b = box(w, d, H); let s = one({ op: 'draft', a: at(b), faces: runJob(oc, { op: 'walls', a: at(b) } as Job).faces!, angle: (deg * Math.PI) / 180, ...(down && { base: flat(b, 'z', H)[0]! }) }); if (r) s = fillet(s, r, upright); return { whole: s, s: hollow(s, t, H) }; };
    const least = (x: Shape) => Math.min(...x.edges.map((e) => { let l = 0; for (let i = 3; i < e.length; i += 3) l += Math.hypot(e[i]! - e[i - 3]!, e[i + 1]! - e[i - 2]!, e[i + 2]! - e[i - 1]!); return l; }));
    for (const deg of [3, 5]) { const { whole, s } = make(101.5, 57, 24.5, deg, true, 0, 1.5); const { hollow: _, ...bare } = s; const { a } = bolt(bare, lidOf(s, { height: 0 }), { post: 6, head: '' }); let v = 0; try { v = one({ op: 'subtract', a: [at(a)], b: [at(whole)] }).volume!; } catch { /* nic nie wystaje */ } expect(v).toBeLessThan(1e-3); expect(least(a)).toBeGreaterThan(0.02); }
    for (const deg of [1, 3, 4]) { const { s } = make(86.5, 79, 28, deg, false, 9, 1); const { a } = bolt(s, lidOf(s, { height: 0, plate: 4.5 }), { size: 'M5', head: '', post: 11 }); expect(least(a)).toBeGreaterThan(0.02); expect(taps(a)).toHaveLength(4); }
  }, 25000);
  it('gotowe słupki, gwinty i otwory da się zmienić i usunąć', () => {
    for (const r of [0, 6]) {
      const b0 = box(80, 50, 30); const s = hollow(r ? fillet(b0, r, upright) : b0); const { a, b } = bolt(s, lidOf(s)); const edit = (x: Shape, job: object) => one({ op: 'hole', a: at(x), spots: [], ...job });
      const all = edit(a, { drop: [...posts(a), ...taps(a)].map((f) => f.id) }); expect(all.volume!).toBeCloseTo(s.volume!, 2); expect(all.features ?? []).toHaveLength(0); expect(all.hollow).toBeDefined();
      const f = posts(a)[1]!; const t = taps(a).find((x) => Math.hypot(x.at.x - f.at.x, x.at.y - f.at.y) < 1e-6)!; const less = edit(a, { drop: [f.id, t.id] }); expect(posts(less)).toHaveLength(3); expect(taps(less)).toHaveLength(3); expect(less.volume!).toBeCloseTo(s.volume! + ((a.volume! - s.volume!) * 3) / 4, 2);
      const { u, ...slot } = f.slot!; const wide = one({ op: 'hole', a: at(a), spec: { boss: true, d: 9, depth: f.depth, slot: { ...slot, length: 9, loops: [{ closed: true, pts: [{ x: -4.5, y: 0, bulge: 1 }, { x: 4.5, y: 0, bulge: 1 }] }] } }, spots: [{ p: f.at, dir: f.dir, u, id: f.id }] }); expect(posts(wide).map((x) => x.d).sort()).toEqual([7, 7, 7, 9]); expect(taps(wide)).toHaveLength(4); expect(wide.volume!).toBeGreaterThan(a.volume!);
      const h = holes(b)[0]!; expect(holes(one({ op: 'hole', a: at(b), spec: { d: 4.5, depth: null }, spots: [{ p: h.at, dir: h.dir, id: h.id }] })).map((x) => x.d).sort()).toEqual([3.4, 3.4, 3.4, 4.5]);
    }
  }, 20000);
  it('po zdjęciu słupków z zaokrąglonego dna wraca dawna skorupa', () => {
    const b = fillet(box(84, 74.5, 37), 3, upright); const s = hollow(fillet(b, 5, (e) => e.every((n, i) => i % 3 !== 2 || Math.abs(n) < 1e-6)), 2, 37); const { a } = bolt(s, lidOf(s, { height: 0 }), { size: 'M5', head: '', post: 11 }); const all = one({ op: 'hole', a: at(a), spots: [], drop: [...posts(a), ...taps(a)].map((f) => f.id) }); expect(all.volume!).toBeCloseTo(s.volume!, 1); expect(all.features ?? []).toHaveLength(0);
  }, 20000);
  it('wypukłe naroże tuż obok wklęsłego', () => {
    const s = hollow(fillet(poly([[0, 0], [57.5, 0], [57.5, 36], [40, 36], [40, 76.5], [0, 76.5]], 20), 4, upright), 3.5, 20); const { a } = bolt(s, lidOf(s, { height: 0, plate: 5 }), { size: 'M4', post: 15, head: '' }); expect(taps(a)).toHaveLength(5);
  });
  it('mówi, dlaczego się nie da', () => {
    const s = hollow(box(80, 50, 30)); const l = lidOf(s); expect(() => bolt(s, l, { size: 'M5', post: 11 })).toThrow(/nie schowa się/); expect(() => bolt(s, l, { head: 'bore' })).toThrow(/nie schowa się/); expect(() => bolt(s, l, { post: 45 })).toThrow(/nie mieszczą się/);
    expect(() => bolt(s, box(80, 50, 3))).toThrow(/nie leży/); const low = hollow(box(80, 50, 10), 3, 10); expect(() => bolt(low, lidOf(low, { height: 2 }), { size: 'M6', post: 13, head: '' })).toThrow(/za płytka/);
    const { a, b } = bolt(s, l); expect(() => bolt(a, b)).toThrow(/jest już/); const pierced = hole(s, { d: 5, depth: null }, { x: 7, y: 7, z: 99 }, { x: 0, y: 0, z: -1 }); expect(() => bolt(pierced, l)).toThrow(/otwór/); const holed = hole(l, { d: 5, depth: null }, { x: 7, y: 7, z: 99 }, { x: 0, y: 0, z: -1 }); expect(() => bolt(s, holed)).toThrow(/otwór/);
  }, 20000);
});

describe('SKRECANIE', () => {
  let doc: Drawing; let cad: CommandManager; let sel: Selection; let log: string[]; let shown: string[];
  const solve = (job: Job) => ({ done: (async (): Promise<JobResult> => runJob(oc, job))(), cancel: () => {} });
  const type = async (...rows: string[]) => { for (const r of rows) cad.submit(r); for (let i = 0; i < 600 && cad.ask?.kind === 'wait'; i++) await new Promise((x) => setTimeout(x, 4)); };
  const solids = () => [...doc.entities.values()].filter((e): e is SolidEnt => e.type === 'solid');
  const put = (shape: Shape, m = shift3(10, 0, 0)) => { doc.transact('t', (tx) => { tx.add({ type: 'solid', shape, m }); }); };
  beforeEach(() => { doc = new Drawing(); log = []; shown = []; sel = new Selection(doc); holdBolts(null); const view = new View(); view.width = 800; view.height = 600; view.scale = 5; cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: (n: string) => { shown.push(n); }, changed: () => {}, solve }, COMMANDS); });
  it('para skorupa i pokrywa: okno, wynik, cofanie jednym krokiem', async () => {
    const s = hollow(box(80, 50, 30)); put(s); put(lidOf(s)); const was = JSON.stringify(snapshot(doc)); const ids = solids().map((e) => e.id); await type('SKRECANIE'); expect(shown).toEqual(['bolt']); holdBolts(PLAN); await type('SKRECANIE'); expect(cad.active).toBeNull(); expect(solids().map((e) => e.id)).toEqual(ids); expect(taps(solids()[0]!.shape)).toHaveLength(4); expect(holes(solids()[1]!.shape)).toHaveLength(4); expect(log.at(-1)).toBe('Skręcono pokrywę: 4× M3, słupki Ø7. Pasują śruby M3×10'); doc.undo(); expect(JSON.stringify(snapshot(doc))).toBe(was);
  });
  it('bez pokrywy mówi, co zrobić, a przy kilku bryłach prosi o zaznaczenie', async () => {
    const s = hollow(box(80, 50, 30)); put(s); holdBolts(PLAN); await type('SKRECANIE'); expect(log.at(-1)).toMatch(/POKRYWA/); put(lidOf(s)); put(s, shift3(300, 0, 0)); put(lidOf(s), shift3(300, 0, 0)); holdBolts(PLAN); await type('SKRECANIE'); expect(cad.ask?.kind).toBe('select'); sel.replace([solids()[2]!.id, solids()[3]!.id]); await type(''); expect(cad.active).toBeNull(); expect(solids().map((e) => taps(e.shape).length)).toEqual([0, 0, 4, 0]);
  });
  it('okno: wymiary dobierają się do śruby', () => {
    const s = boltStart(false); expect(boltFrom(s)).toEqual({ size: 'M3', head: 'sink', post: 7, count: null }); expect(boltFrom({ ...s, post: '3' })).toMatchObject({ at: 'post' }); expect(boltFrom({ ...s, post: '7,5' })).toMatchObject({ post: 7.5 }); const r = boltStart(true); expect(boltFrom(r)).toMatchObject({ count: 4 }); expect(boltFrom({ ...r, count: '1' })).toMatchObject({ at: 'count' }); expect(boltFrom({ ...r, count: '2,5' })).toMatchObject({ at: 'count' });
  });
});
