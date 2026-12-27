import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { COMMANDS } from '../src/commands';
import { Drawing } from '../src/document/document';
import { ribSpec } from '../src/document/pocket';
import { describeHole } from '../src/document/features';
import { faceCount, faceOf, faceRim, faceTriangles } from '../src/document/faces';
import type { Shape, SolidEnt } from '../src/document/types';
import { I3, type Mat3D, shift3 } from '../src/geometry/mat3d';
import { v } from '../src/geometry/vec';
import { Camera, hitFace } from '../src/interaction/camera';
import { CommandManager, Selection } from '../src/interaction/command';
import { View } from '../src/interaction/view';
import { snapshot } from '../src/io/native';
import { runJob } from '../src/kernel/ops';
import type { HoleSpec, Job, JobResult, Placed } from '../src/kernel/protocol';

let oc: OpenCascadeInstance;
beforeAll(async () => { oc = await loadForNode(); }, 30000);
const run = (job: unknown): JobResult => runJob(oc, job as Job);
const one = (job: unknown): Shape => run(job).shapes![0]!;
const at = (s: Shape, m: Mat3D = I3): Placed => ({ brep: s.brep!, m, ...(s.features && { features: s.features }) });
const box = (w: number, d: number, h: number) => one({ op: 'box', w, d, h });
const deg = (a: number) => (a * Math.PI) / 180;
/** Numer ściany, której środek trójkątów leży najbliżej punktu. */
const face = (s: Shape, x: number, y: number, z: number) => { let best = [-1, Infinity]; for (let i = 0; i < s.idx.length; i += 3) { const p = [0, 1, 2].map((k) => (s.pos[s.idx[i]! * 3 + k]! + s.pos[s.idx[i + 1]! * 3 + k]! + s.pos[s.idx[i + 2]! * 3 + k]!) / 3); const d = Math.hypot(p[0]! - x, p[1]! - y, p[2]! - z); if (d < best[1]!) best = [faceOf(s, i / 3), d]; } return best[0]!; };
const draft = (s: Shape, faces: number[], angle: number, base?: number, m = I3) => one({ op: 'draft', a: at(s, m), faces, angle: deg(angle), ...(base !== undefined && { base }) });
const sidesOf = (s: Shape, base?: number, m = I3) => run({ op: 'walls', a: at(s, m), ...(base !== undefined && { base }) }).faces!;
const frustum = (w: number, d: number, h: number, a: number) => { const k = Math.tan(deg(a)); return w * d * h - (w + d) * k * h * h + (4 * k * k * h ** 3) / 3; };

describe('ściany siatki', () => {
  it('każda ściana bryły ma swój numer, trójkąty i brzeg', () => {
    const s = box(40, 30, 10); expect(faceCount(s)).toBe(6); expect(new Set(Array.from({ length: s.idx.length / 3 }, (_, i) => faceOf(s, i))).size).toBe(6); const top = face(s, 20, 15, 10); expect(faceTriangles(s, top)).toHaveLength(2); const rim = faceRim(s, top); expect(rim).toHaveLength(4); expect(rim.flat().every((p) => Math.abs(p.z - 10) < 1e-9)).toBe(true); expect(faceCount(one({ op: 'cylinder', r: 5, h: 9 }))).toBe(3);
  });
  it('kursor trafia w najbliższą ścianę', () => {
    const e = { id: 1, type: 'solid', shape: box(40, 30, 10), m: shift3(100, 0, 0), layer: '0', color: null, linetype: null, weight: null } as SolidEnt; const cam = new Camera(); cam.width = 400; cam.height = 300; cam.target = { x: 120, y: 15, z: 5 }; cam.scale = 5; cam.tilt = Math.PI / 2; cam.turn = 0; const hit = hitFace(cam.ray(v(200, 150)), [e])!; expect(hit.e).toBe(e); expect(hit.i).toBe(face(e.shape, 20, 15, 10)); expect(hitFace(cam.ray(v(2, 2)), [e])).toBeNull();
  });
});

describe('pochylanie w silniku', () => {
  it('wszystkie boczne ściany od spodu, od wybranej podstawy i wskazane', () => {
    const s = box(40, 30, 10); const all = sidesOf(s); expect(all).toHaveLength(4); expect(draft(s, all, 5).volume!).toBeCloseTo(frustum(40, 30, 10, 5), 4); const top = face(s, 20, 15, 10); expect(sidesOf(s, top).sort()).toEqual([...all].sort()); const up = draft(s, all, 5, top); expect(up.volume!).toBeCloseTo(frustum(40, 30, 10, 5), 4); const z = (q: Shape, level: number) => Math.max(...q.edges.filter((e) => e.every((n, i) => i % 3 !== 2 || Math.abs(n - level) < 1e-6)).flat().filter((_, i) => i % 3 === 0)); expect(z(up, 10)).toBeCloseTo(40, 6); expect(z(up, 0)).toBeCloseTo(40 - 10 * Math.tan(deg(5)), 6);
    const x = face(s, 40, 15, 5); expect(draft(s, [x], 5).volume!).toBeCloseTo(12000 - (30 * 100 * Math.tan(deg(5))) / 2, 4);
  });
  it('bryła obrócona i podniesiona: podstawa to jej spód w rysunku', () => {
    const lying: Mat3D = [1, 0, 0, 0, 0, 1, 0, -1, 0, 5, 40, 12]; const s = box(40, 30, 10); const all = sidesOf(s, undefined, lying); expect(all).toHaveLength(4); expect(draft(s, all, 3, undefined, lying).volume!).toBeCloseTo(frustum(40, 10, 30, 3), 4);
  });
  it('walec, zaokrąglone naroża i bryła z otworem: otwory zostają proste', () => {
    const c = one({ op: 'cylinder', r: 10, h: 20 }); const k = 10 - 20 * Math.tan(deg(4)); expect(draft(c, sidesOf(c), 4).volume!).toBeCloseTo((Math.PI * 20 / 3) * (100 + 10 * k + k * k), 3);
    const h = one({ op: 'hole', a: at(box(40, 30, 10)), spec: { d: 8, depth: null } satisfies HoleSpec, spots: [{ p: { x: 20, y: 15, z: 99 }, dir: { x: 0, y: 0, z: -1 } }] }); expect(sidesOf(h)).toHaveLength(4); const t = draft(h, sidesOf(h), 5); expect(t.volume!).toBeCloseTo(frustum(40, 30, 10, 5) - Math.PI * 160, 3); expect(t.features).toHaveLength(1);
    const r = one({ op: 'fillet', a: at(box(40, 30, 10)), edges: box(40, 30, 10).edges.filter((e) => Math.abs(e[2]! - e.at(-1)!) > 5), size: 4 }); expect(sidesOf(r)).toHaveLength(8); expect(draft(r, sidesOf(r), 5).volume!).toBeLessThan(r.volume!); expect(draft(r, [face(r, 40, 15, 5)], 5).volume!).toBeCloseTo(draft(r, sidesOf(r), 5).volume!, 4);
  });
  it('nadlew i kieszeń pochylone razem z bryłą nadal da się zmieniać', () => {
    const U = { x: 1, y: 0, z: 0 }; const disc = { closed: true as const, pts: [{ x: -6, y: 0, bulge: 1 }, { x: 6, y: 0, bulge: 1 }] }; let s = one({ op: 'hole', a: at(box(60, 40, 10)), spec: { boss: true, d: 12, depth: 8, slot: { length: 12, r: 0, loops: [disc] } }, spots: [{ p: { x: 15, y: 20, z: 99 }, dir: { x: 0, y: 0, z: 1 }, u: U }] }); s = one({ op: 'hole', a: at(s), spec: { d: 14, depth: 6, slot: { length: 20, r: 3 } }, spots: [{ p: { x: 42, y: 20, z: 99 }, dir: { x: 0, y: 0, z: -1 }, u: U }] });
    expect(sidesOf(s)).toHaveLength(4); const every = [...sidesOf(s), face(s, 9, 20, 14), face(s, 21, 20, 14), face(s, 32, 20, 7), face(s, 52, 20, 7), face(s, 42, 13, 7), face(s, 42, 27, 7)]; const t = draft(s, [...new Set(every)], 2); const g = 10 * Math.tan(deg(2)); const n = (x: number) => String(Number(x.toFixed(2))).replace('.', ',');
    expect((t.features ?? []).map((f) => describeHole(f, 1, ',')).sort()).toEqual([`Kieszeń ${n(20 + 2 * g)}×${n(14 + 2 * g)}, R${n(3 + g)}, gł. 6, poch. 2°`, `Nadlew Ø${n(12 - 2 * g)}, wys. 8, poch. 2°`].sort()); const back = one({ op: 'hole', a: at(t), spots: [], drop: t.features!.map((f) => f.id!) }); expect(back.volume!).toBeCloseTo(frustum(60, 40, 10, 2), 2);
  });
  it('żebro zostaje żebrem: jego końce dochodzą do pochylonych ścian, a po zdjęciu zostaje sama pochylona bryła', () => {
    const l = one({ op: 'union', a: [at(box(100, 60, 10))], b: [at(box(10, 60, 40))] }); const both = one({ op: 'union', a: [at(l)], b: [at(one({ op: 'cylinder', r: 9, h: 25 }), shift3(70, 30, 10))] }); const U = { x: 1, y: 0, z: 0 };
    const rib = (s: Shape, x0: number, x1: number, y: number, h: [number, number]) => one({ op: 'hole', a: at(s), spec: ribSpec(x1 - x0, 5, h), spots: [{ p: { x: (x0 + x1) / 2, y, z: 99 }, dir: { x: 0, y: 0, z: 1 }, u: U }] }); let s = rib(both, 10, 70, 30, [25, 18]); s = rib(s, 10, 45, 10, [20, 0]); const bare = draft(both, sidesOf(both), 3); const k = 10 * Math.tan(deg(3));
    expect(sidesOf(s)).toHaveLength(sidesOf(both).length); const t = draft(s, sidesOf(s), 3); expect(t.features!.map((f) => f.id)).toEqual(s.features!.map((f) => f.id)); const lengths = t.features!.map((f) => f.slot!.length); expect(lengths[0]).toBeCloseTo(61 - 10 + k + k, 3); expect(lengths[1]).toBeCloseTo(35 + k, 3); expect(t.features!.every((f) => !f.slot!.draft)).toBe(true); expect(t.volume!).toBeGreaterThan(bare.volume!);
    const one1 = one({ op: 'hole', a: at(t), spots: [], drop: [t.features![0]!.id!] }); expect(one1.features).toHaveLength(1); expect(one({ op: 'hole', a: at(one1), spots: [], drop: [one1.features![0]!.id!] }).volume!).toBeCloseTo(bare.volume!, 2);
  });
  it('wskazany bok żebra pochyla całe żebro', () => {
    const l = one({ op: 'union', a: [at(box(100, 60, 10))], b: [at(box(10, 60, 40))] }); const s = one({ op: 'hole', a: at(l), spec: ribSpec(35, 6, [20, 20]), spots: [{ p: { x: 27.5, y: 30, z: 99 }, dir: { x: 0, y: 0, z: 1 }, u: { x: 1, y: 0, z: 0 } }] }); const t = draft(s, [face(s, 28, 33, 20)], 2); const g = 10 * Math.tan(deg(2)); expect(t.features).toHaveLength(1); expect(t.features![0]).toMatchObject({ id: s.features![0]!.id, d: expect.closeTo(6 - 2 * g, 6), slot: { draft: expect.closeTo(deg(2), 9), rib: { h: [20, 20] } } });
    expect(() => draft(s, [face(s, 28, 33, 20)], 40)).toThrow(/za duże/);
    const flat = (z: number) => Array.from({ length: faceCount(s) }, (_, i) => i).find((i) => faceTriangles(s, i).flat().every((p) => Math.abs(p.z - z) < 1e-9))!; const low = draft(s, [face(s, 28, 33, 20)], 2, flat(0)); expect(low.volume!).toBeCloseTo(t.volume!, 6); expect(low.features).toHaveLength(1); expect(() => draft(s, [face(s, 28, 33, 20)], 2, flat(10))).toThrow(/po drugiej stronie/); expect(() => draft(s, [face(s, 28, 33, 20)], 2, flat(40))).toThrow(/po drugiej stronie/);
  });
  it('odmowy', () => {
    const s = box(40, 30, 10); expect(() => draft(s, sidesOf(s), 60)).toThrow(/kąt|pochyl/i); expect(() => draft(s, [], 5)).toThrow(/[Ww]skaż/); expect(() => draft(s, [face(s, 20, 15, 10)], 5)).toThrow(/prostopad|nie da się/); expect(() => draft(s, sidesOf(s), 0)).toThrow(/[Kk]ąt/); expect(() => draft(s, [99], 5)).toThrow(/ścian/); expect(() => run({ op: 'draft', a: at(s, [2, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]), faces: [0], angle: 0.1 })).toThrow(/nierówno/);
    const ball = one({ op: 'sphere', r: 5 }); expect(sidesOf(ball)).toEqual([]); expect(() => draft(ball, [0], 5)).toThrow();
  });
});

describe('POCHYL', () => {
  let doc: Drawing; let cad: CommandManager; let log: string[]; let shown: string[];
  const solve = (job: Job) => ({ done: (async (): Promise<JobResult> => runJob(oc, job))(), cancel: () => {} });
  const type = async (...rows: string[]) => { for (const r of rows) { for (let i = 0; i < 200 && cad.ask?.kind === 'wait'; i++) await new Promise((x) => setTimeout(x, 4)); cad.submit(r); } for (let i = 0; i < 200 && cad.ask?.kind === 'wait'; i++) await new Promise((x) => setTimeout(x, 4)); };
  const solids = () => [...doc.entities.values()].filter((e): e is SolidEnt => e.type === 'solid');
  const pick = (e: SolidEnt, i: number) => cad.answer({ t: 'face', e, i });
  beforeEach(() => {
    doc = new Drawing(); log = []; shown = []; const view = new View(); view.width = 800; view.height = 600; view.scale = 5;
    cad = new CommandManager({ doc, view, selection: new Selection(doc), print: (m) => log.push(m), redraw: () => {}, ui: (n: string) => { shown.push(n); }, changed: () => {}, solve }, COMMANDS);
    doc.transact('t', (tx) => { tx.add({ type: 'solid', shape: box(40, 30, 10), m: I3 }); });
  });
  it('wskazane ściany, liczba zmienia kąt, drugie kliknięcie odznacza', async () => {
    const was = JSON.stringify(snapshot(doc)); await type('POCHYL', '5'); expect(shown).toContain('space-open'); const [e] = solids(); const [a, b] = [face(e!.shape, 40, 15, 5), face(e!.shape, 0, 15, 5)]; pick(e!, a); pick(e!, b); pick(e!, b); expect(cad.ask).toMatchObject({ kind: 'face', chosen: [{ id: e!.id, i: a }] }); expect(cad.ask!.prompt).toContain('5°'); await type(''); expect(cad.active).toBeNull();
    expect(solids()[0]!.shape.volume!).toBeCloseTo(12000 - 1500 * Math.tan(deg(5)), 4); expect(log.at(-1)).toBe('Pochylono ściany: 1, kąt 5°'); doc.undo(); expect(JSON.stringify(snapshot(doc))).toBe(was); await type('POCHYL'); expect(cad.ask!.prompt).toContain('5°'); cad.cancel();
  });
  it('wszystkie boczne i inna podstawa', async () => {
    await type('POCHYL', '3', 'W'); expect((cad.ask as unknown as { chosen: unknown[] }).chosen).toHaveLength(4); const [e] = solids(); await type('P'); pick(e!, face(e!.shape, 20, 15, 10)); expect(cad.ask).toMatchObject({ kind: 'face', base: { id: e!.id } }); await type(''); expect(solids()[0]!.shape.volume!).toBeCloseTo(frustum(40, 30, 10, 3), 4); expect(log.at(-1)).toBe('Pochylono ściany: 4, kąt 3°');
  });
  it('za duży kąt zostawia bryłę bez zmian, a na arkuszu komenda odsyła do modelu', async () => { const was = JSON.stringify(snapshot(doc)); await type('POCHYL', '59', 'W', ''); expect(JSON.stringify(snapshot(doc))).toBe(was); expect(log.at(-1)).toMatch(/kąt/i); await type('POCHYL', '95'); expect(log.at(-1)).toContain('60'); cad.cancel(); });
});
