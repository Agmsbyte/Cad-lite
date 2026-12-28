import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { COMMANDS } from '../src/commands';
import { type LidPlan, holdLid } from '../src/commands/lid';
import { Drawing } from '../src/document/document';
import { faceCount, faceTriangles } from '../src/document/faces';
import { ribSpec } from '../src/document/pocket';
import type { Shape, SolidEnt } from '../src/document/types';
import { I3, type Mat3D, type Vec3, shift3 } from '../src/geometry/mat3d';
import { CommandManager, Selection } from '../src/interaction/command';
import { View } from '../src/interaction/view';
import { snapshot } from '../src/io/native';
import { runJob } from '../src/kernel/ops';
import type { HoleSpec, Job, JobResult, Placed } from '../src/kernel/protocol';
import { LID, lidFrom } from '../src/ui/lidDialog';

let oc: OpenCascadeInstance;
beforeAll(async () => { oc = await loadForNode(); }, 30000);
const one = (job: unknown): Shape => runJob(oc, job as Job).shapes![0]!;
const at = (s: Shape, m: Mat3D = I3): Placed => ({ brep: s.brep!, m, ...(s.features && { features: s.features }), ...(s.hollow && { hollow: s.hollow }) });
const box = (w: number, d: number, h: number) => one({ op: 'box', w, d, h });
const flat = (s: Shape, k: 'x' | 'y' | 'z', value: number) => Array.from({ length: faceCount(s) }, (_, i) => i).filter((i) => faceTriangles(s, i).flat().every((p) => Math.abs(p[k] - value) < 1e-6));
const hollow = (s: Shape, t = 3, top = 30) => one({ op: 'shell', a: at(s), faces: flat(s, 'z', top), t });
const hole = (s: Shape, spec: HoleSpec, p: Vec3, dir: Vec3, u?: Vec3) => one({ op: 'hole', a: at(s), spec, spots: [{ p, dir, ...(u && { u }) }] });
const PLAN: LidPlan = { plate: 3, height: 5, width: 2, gap: 0.2 };
const lid = (s: Shape, plan: Partial<LidPlan> = {}, face?: number, m = I3) => one({ op: 'lid', a: at(s, m), ...PLAN, ...plan, ...(face !== undefined && { face }) });
const clash = (a: Shape, b: Shape) => { try { return one({ op: 'intersect', a: [at(a)], b: [at(b)] }).volume!; } catch (e) { expect((e as Error).message).toMatch(/części wspólnej/); return 0; } };
const span = (s: Shape, k: 0 | 1 | 2) => { const l = s.pos.filter((_, i) => i % 3 === k); return [Math.min(...l), Math.max(...l)]; };
const rounded = (w: number, d: number, r: number) => w * d - (4 - Math.PI) * r * r;
const fillet = (s: Shape, size: number, test: (e: readonly number[]) => boolean = () => true) => one({ op: 'fillet', a: at(s), edges: s.edges.filter(test), size });
const upright = (e: readonly number[]) => Math.abs(e[2]! - e.at(-1)!) > 1;
const UP = { x: 0, y: 0, z: 1 }; const X = { x: 1, y: 0, z: 0 };
const disc = (r: number) => ({ closed: true as const, pts: [{ x: -r, y: 0, bulge: 1 }, { x: r, y: 0, bulge: 1 }] });

describe('pokrywa', () => {
  it('płyta z obrysem brzegu i rant z luzem, na swoim miejscu', () => {
    const s = hollow(box(80, 50, 30)); const q = lid(s); expect(q.volume!).toBeCloseTo(80 * 50 * 3 + (73.6 * 43.6 - 69.6 * 39.6) * 5, 3); expect(span(q, 2)).toEqual([expect.closeTo(25, 6), expect.closeTo(33, 6)]); expect(clash(s, q)).toBe(0); expect(q.features).toBeUndefined(); expect(q.hollow).toBeUndefined();
    expect(lid(s, { height: 0 }).volume!).toBeCloseTo(12000, 4); expect(lid(s, { gap: 0 }).volume!).toBeCloseTo(12000 + (74 * 44 - 70 * 40) * 5, 3); const big: Mat3D = [0, 2, 0, -2, 0, 0, 0, 0, 2, 5, 6, 7]; expect(lid(s, { plate: 6, height: 10, width: 4, gap: 0.4 }, undefined, big).volume!).toBeCloseTo(q.volume!, 3);
  });
  it('zaokrąglone naroża, zaokrąglony brzeg i walec', () => {
    const r = hollow(fillet(box(80, 50, 30), 5, upright)); expect(lid(r).volume!).toBeCloseTo(rounded(80, 50, 5) * 3 + (rounded(73.6, 43.6, 1.8) - 69.6 * 39.6) * 5, 2); const all = hollow(fillet(box(80, 50, 30), 2)); const q = lid(all); expect(q.volume!).toBeCloseTo(76 * 46 * 3 + (73.6 * 43.6 - 69.6 * 39.6) * 5, 2); expect(clash(all, q)).toBe(0);
    const c = hollow(one({ op: 'cylinder', r: 20, h: 30 })); expect(lid(c).volume!).toBeCloseTo(Math.PI * (400 * 3 + (16.8 ** 2 - 14.8 ** 2) * 5), 2);
  });
  it('omija słupek i żebro, które sięgają pod pokrywę, a niskich nie zauważa', () => {
    const s = hollow(box(80, 50, 30)); const plain = lid(s).volume!; const post = (h: number) => hole(s, { boss: true, d: 8, depth: h, slot: { length: 8, r: 0, loops: [disc(4)] } }, { x: 8, y: 8, z: 99 }, UP, X); expect(lid(post(15)).volume!).toBeCloseTo(plain, 3); const high = post(26); const q = lid(high); expect(q.volume!).toBeLessThan(plain - 20); expect(q.volume!).toBeGreaterThan(plain - 120); expect(clash(high, q)).toBe(0);
    const rib = hole(s, ribSpec(20, 4, [26, 26]), { x: 12.5, y: 25, z: 99 }, UP, X); const w = lid(rib); expect(clash(rib, w)).toBe(0); expect(w.volume!).toBeLessThan(plain); const touching = post(22); expect(lid(touching).volume!).toBeLessThan(plain - 20); expect(lid(touching, { gap: 0 }).volume!).toBeCloseTo(12000 + (74 * 44 - 70 * 40) * 5, 2); const mid = hole(s, { boss: true, d: 8, depth: 26, slot: { length: 8, r: 0, loops: [disc(4)] } }, { x: 40, y: 25, z: 99 }, UP, X); expect(lid(mid).volume!).toBeCloseTo(plain, 2);
  });
  it('okrągłe otwarcie i słupek: rant leży pod płytą, a luz jest dookoła', () => {
    const c = hollow(one({ op: 'cylinder', r: 20, h: 30 })); const q = lid(c); expect(clash(c, q)).toBe(0); expect(span(q, 2)).toEqual([expect.closeTo(25, 6), expect.closeTo(33, 6)]);
    // Słupek kończy się dokładnie tam, gdzie rant: styk bez luzu to też kolizja.
    const p = hole(hollow(box(80, 50, 30)), { boss: true, d: 8, depth: 22, slot: { length: 8, r: 0, loops: [disc(4)] } }, { x: 8, y: 8, z: 99 }, UP, X); const w = lid(p); let near = Infinity; for (let i = 0; i < w.pos.length; i += 3) if (w.pos[i + 2]! < 29.9) near = Math.min(near, Math.hypot(w.pos[i]! - 8, w.pos[i + 1]! - 8)); expect(near).toBeGreaterThan(4.19);
  });
  it('zaokrąglone naroża pochylonej skorupy', () => {
    const b = box(80, 50, 30); for (const base of [undefined, flat(b, 'z', 30)[0]!]) { const d = one({ op: 'draft', a: at(b), faces: runJob(oc, { op: 'walls', a: at(b) } as Job).faces!, angle: 0.06, ...(base !== undefined && { base }) }); const s = hollow(fillet(d, 5, upright), 2); const q = lid(s); expect(clash(s, q)).toBe(0); expect(q.volume!).toBeGreaterThan(10000); expect(q.volume!).toBeLessThan(15000); }
  });
  it('naroża otwarcia, które są elipsami, przy każdym kącie', () => {
    for (const deg of [1, 2, 3, 4, 5]) { const b = box(55.5, 50.5, 30); const d = one({ op: 'draft', a: at(b), faces: runJob(oc, { op: 'walls', a: at(b) } as Job).faces!, angle: deg * Math.PI / 180, base: flat(b, 'z', 30)[0]! }); const s = hollow(fillet(d, 3.5, upright), 2.5); const q = lid(s, { height: 4, width: 3, gap: 0.5 }); expect(clash(s, q)).toBe(0); const [w, h] = [span(q, 0), span(q, 1)]; expect(w[1]! - w[0]!).toBeCloseTo(55.5, 4); expect(h[1]! - h[0]!).toBeCloseTo(50.5, 4); const ring = q.volume! - (55.5 * 50.5 - (4 - Math.PI) * 3.5 ** 2) * 3; expect(ring).toBeGreaterThan(1900); expect(ring).toBeLessThan(2160); }
  }, 20000);
  it('ścianki pochylone w obie strony', () => {
    const b = box(80, 50, 30); for (const base of [undefined, flat(b, 'z', 30)[0]!]) { const d = one({ op: 'draft', a: at(b), faces: runJob(oc, { op: 'walls', a: at(b) } as Job).faces!, angle: 0.08, ...(base !== undefined && { base }) }); const s = hollow(d); const q = lid(s); expect(clash(s, q)).toBe(0); expect(q.volume!).toBeGreaterThan(10000); }
  });
  it('na wskazanym brzegu bryły, która nie pamięta wnętrza, i przy zaokrąglonej krawędzi otwarcia', () => {
    const { hollow: _, ...s } = hollow(box(80, 50, 30)); const rim = flat(s, 'z', 30)[0]!; expect(lid(s, {}, rim).volume!).toBeCloseTo(lid(hollow(box(80, 50, 30))).volume!, 3); const soft = fillet(s, 1, (e) => e.every((n, i) => i % 3 !== 2 || Math.abs(n - 30) < 1e-6) && Math.min(e[0]!, e[3]!) > 2 && Math.min(e[1]!, e[4]!) > 2 && Math.max(e[0]!, e[3]!) < 78 && Math.max(e[1]!, e[4]!) < 48); const q = lid(soft, {}, flat(soft, 'z', 30)[0]!); expect(q.volume!).toBeCloseTo(12000 + (73.6 * 43.6 - 69.6 * 39.6) * 5, 2);
  });
  it('słupek tuż przy pochylonej ściance, bez luzu', () => {
    for (const deg of [3, 4, 5]) { const b = box(81.5, 51.5, 24); const d = one({ op: 'draft', a: at(b), faces: runJob(oc, { op: 'walls', a: at(b) } as Job).faces!, angle: deg * Math.PI / 180, base: flat(b, 'z', 24)[0]! }); const p = hole(hollow(fillet(d, 5.5, upright), 3, 24), { boss: true, d: 8, depth: 17.5, slot: { length: 8, r: 0, loops: [disc(4)] } }, { x: 8.5, y: 11, z: 99 }, UP, X); const q = lid(p, { plate: 4.5, height: 5, width: 2, gap: 0 }); expect(clash(p, q)).toBeLessThan(1e-3); expect(q.volume!).toBeGreaterThan(20900); expect(q.volume!).toBeLessThan(21100); }
  }, 20000);
  it('bez luzu przy pochylonych ściankach i bez krawędzi-okruchów w narożach', () => {
    for (const deg of [1, 2, 3]) { const b = box(84, 57.5, 21.5); const d = one({ op: 'draft', a: at(b), faces: runJob(oc, { op: 'walls', a: at(b) } as Job).faces!, angle: deg * Math.PI / 180 }); const s = hollow(fillet(d, 4, upright), 2, 21.5); const q = lid(s, { plate: 1.5, height: 1.5, width: 1, gap: 0 }); /* Ściany leżą dokładnie na sobie, więc zamiast części wspólnej liczy się szerokość otwarcia. */ const a = deg * Math.PI / 180; const low = Array.from({ length: q.pos.length / 3 }, (_, i) => i * 3).filter((i) => q.pos[i + 2]! < 21.4).map((i) => q.pos[i]!); expect(Math.max(...low) - Math.min(...low)).toBeCloseTo(84 - 2 * (21.5 * Math.tan(a) + 2 / Math.cos(a)), 3); const long = (e: readonly number[]) => { let l = 0; for (let i = 3; i < e.length; i += 3) l += Math.hypot(e[i]! - e[i - 3]!, e[i + 1]! - e[i - 2]!, e[i + 2]! - e[i - 1]!); return l; }; expect(Math.min(...q.edges.map(long))).toBeGreaterThan(0.5); expect(q.edges).toHaveLength(72); }
  }, 20000);
  it('przejście węższe niż dwa ranty', () => {
    const s = hollow(box(80, 50, 30)); const rib = hole(s, ribSpec(68, 4, [26, 26]), { x: 37, y: 25, z: 99 }, UP, X); const { hollow: _, ...bare } = rib; expect(() => lid(bare, { width: 2.8 }, flat(bare, 'z', 30)[0]!)).toThrow(/za gruby/);
  });
  it('mówi, dlaczego się nie da', () => {
    const tall = hole(hollow(box(80, 50, 30)), { boss: true, d: 8, depth: 40, slot: { length: 8, r: 0, loops: [disc(4)] } }, { x: 40, y: 25, z: 99 }, UP, X); expect(() => lid(tall)).toThrow(/wystaje ponad brzeg/); expect(() => lid(tall, { height: 0 })).toThrow(/wystaje ponad brzeg/);
    const s = hollow(box(80, 50, 30)); expect(() => lid(s, { height: 27.5 })).toThrow(/wyższy niż wnętrze/); expect(() => lid(s, { width: 22 })).toThrow(/za gruby/); expect(() => lid(s, { plate: 0 })).toThrow(/większa od zera/); expect(() => lid(s, { gap: -1 })).toThrow(/[Ll]uz/); expect(() => lid(s, {}, flat(s, 'z', 0)[0]!)).toThrow(/nie ma otwarcia/); expect(() => lid(s, {}, 99)).toThrow(/ścian/); expect(() => lid(box(9, 9, 9))).toThrow(/[Ww]skaż/);
    const cut = one({ op: 'subtract', a: [at(s)], b: [at(box(10, 10, 10), shift3(30, -5, 24))] }); expect(() => lid(cut, {}, flat(cut, 'z', 30)[0]!)).toThrow(/przerwany/);
  });
});

describe('POKRYWA', () => {
  let doc: Drawing; let cad: CommandManager; let sel: Selection; let log: string[]; let shown: string[];
  const solve = (job: Job) => ({ done: (async (): Promise<JobResult> => runJob(oc, job))(), cancel: () => {} });
  const type = async (...rows: string[]) => { for (const r of rows) cad.submit(r); for (let i = 0; i < 400 && cad.ask?.kind === 'wait'; i++) await new Promise((x) => setTimeout(x, 4)); };
  const solids = () => [...doc.entities.values()].filter((e): e is SolidEnt => e.type === 'solid');
  beforeEach(() => {
    doc = new Drawing(); log = []; shown = []; sel = new Selection(doc); holdLid(null); const view = new View(); view.width = 800; view.height = 600; view.scale = 5;
    cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: (n: string) => { shown.push(n); }, changed: () => {}, solve }, COMMANDS); doc.transact('t', (tx) => { tx.add({ type: 'solid', shape: hollow(box(80, 50, 30)), m: shift3(10, 0, 0) }); });
  });
  it('jedna skorupa z jednym otwarciem: okno, a potem pokrywa bez pytania', async () => {
    const was = JSON.stringify(snapshot(doc)); await type('POKRYWA'); expect(shown).toEqual(['lid']); expect(cad.active).toBeNull(); holdLid(PLAN); await type('POKRYWA'); expect(cad.active).toBeNull(); const [s, q] = solids(); expect(solids()).toHaveLength(2); expect(q!.m).toEqual(s!.m); expect(q!.layer).toBe(s!.layer); expect(q!.shape.volume!).toBeCloseTo(14264, 3); expect(log.at(-1)).toBe('Dodano pokrywę: płyta 3, rant 5×2, luz 0,2'); expect([...sel.ids]).toEqual([q!.id]); doc.undo(); expect(JSON.stringify(snapshot(doc))).toBe(was);
    holdLid({ ...PLAN, height: 0 }); await type('POKRYWA'); expect(log.at(-1)).toBe('Dodano pokrywę: płyta 3, bez rantu');
  });
  it('przy kilku skorupach pyta o brzeg w widoku 3D', async () => {
    doc.transact('b', (tx) => { tx.add({ type: 'solid', shape: hollow(box(40, 40, 30)), m: shift3(200, 0, 0) }); }); holdLid(PLAN); await type('POKRYWA'); expect(shown).toContain('space-open'); expect(cad.ask?.kind).toBe('face'); const e = solids()[1]!; cad.answer({ t: 'face', e, i: flat(e.shape, 'z', 0)[0]! }); await type(); expect(log.at(-1)).toMatch(/nie ma otwarcia/); expect(cad.ask?.kind).toBe('face'); cad.answer({ t: 'face', e, i: flat(e.shape, 'z', 30)[0]! }); await type(); expect(solids()).toHaveLength(3); expect(solids()[2]!.m).toEqual(e.m); expect(cad.active).toBeNull();
    sel.replace([e.id]); holdLid({ ...PLAN, plate: 4 }); await type('POKRYWA'); expect(solids()).toHaveLength(3); expect(solids()[2]!.shape.cover!.plate).toBeCloseTo(4, 9);
  });
  it('okno sprawdza wymiary', () => {
    expect(lidFrom(LID)).toEqual({ plate: 3, height: 5, width: 2, gap: 0.2 }); expect(lidFrom({ ...LID, plate: '0' })).toMatchObject({ at: 'plate' }); expect(lidFrom({ ...LID, height: '-1' })).toMatchObject({ at: 'height' }); expect(lidFrom({ ...LID, height: '0', width: '' })).toEqual({ plate: 3, height: 0, width: 0, gap: 0 }); expect(lidFrom({ ...LID, width: '0' })).toMatchObject({ at: 'width' }); expect(lidFrom({ ...LID, gap: 'x' })).toMatchObject({ at: 'gap' }); expect(lidFrom({ ...LID, gap: '0,15' })).toMatchObject({ gap: 0.15 });
  });
});
