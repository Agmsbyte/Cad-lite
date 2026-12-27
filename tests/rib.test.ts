import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { describeHole, moveFeature } from '../src/document/features';
import { ribSpec } from '../src/document/pocket';
import type { Feature, Shape } from '../src/document/types';
import { I3, type Mat3D, shift3 } from '../src/geometry/mat3d';
import { runJob } from '../src/kernel/ops';
import type { HoleSpec, HoleSpot, Job, Placed } from '../src/kernel/protocol';

let oc: OpenCascadeInstance;
beforeAll(async () => { oc = await loadForNode(); }, 30000);
const at = (s: Shape, m: Mat3D = I3): Placed => ({ brep: s.brep!, m, ...(s.features && { features: s.features }) });
const one = (job: unknown): Shape => runJob(oc, job as Job).shapes![0]!;
const box = (w: number, d: number, h: number) => one({ op: 'box', w, d, h });
const cyl = (r: number, h: number) => one({ op: 'cylinder', r, h });
const UP = { x: 0, y: 0, z: 1 }; const DOWN = { x: 0, y: 0, z: -1 };
const work = (s: Shape, spec: HoleSpec | undefined, spots: HoleSpot[], drop?: number[]) => one({ op: 'hole', a: at(s), ...(spec && { spec }), spots, ...(drop && { drop }) });
const deg = (a: number) => (a * Math.PI) / 180;
type P = [number, number];
/** Żebro grubości d od a do b, o wysokościach h na obu końcach. */
const rib = (s: Shape, a: P, b: P, d: number, h: P, angle = 0, id?: number, z = 99) => {
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]); const u = { x: (b[0] - a[0]) / l, y: (b[1] - a[1]) / l, z: 0 };
  return work(s, ribSpec(l, d, h, angle ? deg(angle) : undefined), [{ p: { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, z }, dir: UP, u, ...(id && { id }) }]);
};
const text = (f: Feature) => describeHole(f, 1, ',');
const names = (s: Shape) => (s.features ?? []).map(text).sort();
const L = () => one({ op: 'union', a: [at(box(80, 60, 10))], b: [at(box(10, 60, 50))] });
const clean = (s: Shape, was: Shape, id = 1) => { const back = work(s, undefined, [], [id]); expect(back.volume!).toBeCloseTo(was.volume!, 2); expect(back.edges).toHaveLength(was.edges!.length); expect((back.features ?? []).length).toBe((was.features ?? []).length); return back; };

describe('żebro w silniku', () => {
  it('trójkątne wzmocnienie między podstawą a ścianą', () => {
    const s0 = L(); const s = rib(s0, [10, 30], [60, 30], 6, [30, 0]); expect(s.volume! - s0.volume!).toBeCloseTo((50 * 30 / 2) * 6, 3); expect(names(s)).toEqual(['Żebro 6×50, wys. 30/0']); expect(s.features![0]).toMatchObject({ kind: 'boss', depth: 30, at: { x: expect.closeTo(35, 6), y: expect.closeTo(30, 6), z: expect.closeTo(10, 6) } }); clean(s, s0);
    const both = rib(s0, [10, 30], [60, 30], 6, [30, 12]); expect(both.volume! - s0.volume!).toBeCloseTo(50 * 21 * 6, 3); clean(both, s0);
  });
  it('koniec dochodzi do ściany, także gdy linia zaczyna się w niej albo trochę przed nią', () => {
    const s0 = L(); for (const x of [4, 9.9, 12.5]) { const s = rib(s0, [x, 30], [60, 30], 6, [20, 20]); expect(s.volume! - s0.volume!).toBeCloseTo(50 * 20 * 6, 3); expect(names(s)).toEqual(['Żebro 6×50, wys. 20']); clean(s, s0); }
    // Za daleko od ściany zostaje osobno.
    const s = rib(s0, [20, 30], [60, 30], 6, [20, 20]); expect(s.volume! - s0.volume!).toBeCloseTo(40 * 20 * 6, 3); clean(s, s0);
  });
  it('między okrągłym nadlewem z otworem a ścianą, prowadzone od środka nadlewu', () => {
    const base = one({ op: 'union', a: [at(L())], b: [at(cyl(9, 30), shift3(55, 30, 10))] }); const s0 = work(base, { d: 8, depth: null }, [{ p: { x: 55, y: 30, z: 99 }, dir: DOWN }]); const s = rib(s0, [55, 30], [10, 30], 5, [22, 22]);
    let gap = 0; const N = 500; for (let i = 0; i < N; i++) { const y = -2.5 + (5 * (i + 0.5)) / N; gap += (9 - Math.sqrt(81 - y * y)) * (5 / N); }
    expect(s.volume! - s0.volume!).toBeCloseTo((36 * 5 + gap) * 22, 2); expect(names(s)).toEqual(['Ø8', 'Żebro 5×36, wys. 22']); clean(s, s0, s.features!.find((f) => f.kind === 'boss')!.id);
  });
  it('nie zalewa otworu w nadlewie, przez który przechodzi', () => {
    const hub = (r: number, d: number) => work(one({ op: 'union', a: [at(box(120, 60, 10))], b: [at(cyl(r, 35), shift3(60, 30, 10))] }), { d, depth: null }, [{ p: { x: 60, y: 30, z: 99 }, dir: DOWN }]);
    // Otwór mniejszy od grubości żebra; linia od środka, a potem na wskroś całego nadlewu.
    const s0 = hub(8.5, 5); const s = rib(s0, [60, 30], [105, 30], 6.5, [10, 10]); expect(names(s)).toEqual(['Ø5', 'Żebro 6,5×36,5, wys. 10']); clean(s, s0, 2);
    const t = rib(s0, [15, 30], [105, 30], 6.5, [10, 10]); expect(names(t)).toEqual(['Ø5', 'Żebro 6,5×90, wys. 10']); expect(t.volume! - s.volume!).toBeCloseTo(s.volume! - s0.volume! + 6.5 * 10 * 0, 1); clean(t, s0, 2);
  });
  it('zmiana wymiarów i miejsca', () => {
    const s0 = L(); let s = rib(s0, [10, 30], [60, 30], 6, [30, 0]); s = rib(s, [10, 30], [60, 30], 8, [36, 4], 0, 1, 10); expect(s.volume! - s0.volume!).toBeCloseTo(50 * 20 * 8, 3); s = rib(s, [10, 15], [70, 15], 8, [36, 4], 0, 1, 10); expect(s.volume! - s0.volume!).toBeCloseTo(60 * 20 * 8, 3); expect(s.features![0]!.at.y).toBeCloseTo(15, 6); expect(s.features).toHaveLength(1); clean(s, s0);
  });
  it('z pochyleniem: zwęża się w górę po obu stronach i na wolnym końcu', () => {
    const s0 = L(); const s = rib(s0, [10, 30], [60, 30], 6, [20, 20], 3); const k = Math.tan(deg(3)); let sum = 0; const N = 2000; for (let i = 0; i < N; i++) { const t = (20 * (i + 0.5)) / N; sum += (6 - 2 * k * t) * (50 - k * t) * (20 / N); }
    expect(s.volume! - s0.volume!).toBeCloseTo(sum, 2); expect(names(s)).toEqual(['Żebro 6×50, wys. 20, poch. 3°']); clean(s, s0); expect(() => rib(s0, [10, 30], [60, 30], 6, [40, 40], 10)).toThrow(/[Pp]ochylenie/);
  });
  it('skrzyżowane żebra zdejmuje się osobno', () => {
    const s0 = box(100, 100, 10); const one1 = rib(s0, [10, 50], [90, 50], 6, [20, 20]); const s = rib(one1, [50, 10], [50, 90], 6, [20, 20]); expect(s.volume! - s0.volume!).toBeCloseTo((80 * 6 * 2 - 36) * 20, 3); expect(s.features).toHaveLength(2);
    const a = clean(s, one1, 2); expect(names(a)).toEqual(['Żebro 6×80, wys. 20']); const b = work(s, undefined, [], [1]); expect(b.volume! - s0.volume!).toBeCloseTo(80 * 6 * 20, 3); expect(b.features).toHaveLength(1); clean(b, s0, 2);
  });
  it('na wałku wzdłuż osi sięga do powierzchni', () => {
    const bar = one({ op: 'union', a: [{ brep: cyl(15, 100).brep!, m: [0, 0, -1, 0, 1, 0, 1, 0, 0, 0, 0, 0] }], b: [{ brep: cyl(30, 10).brep!, m: [0, 0, -1, 0, 1, 0, 1, 0, 0, 0, 0, 0] }] }); const s = rib(bar, [10, 0], [60, 0], 5, [15, 0]);
    let gap = 0; const N = 500; for (let i = 0; i < N; i++) { const y = -2.5 + (5 * (i + 0.5)) / N; gap += (15 - Math.sqrt(225 - y * y)) * (5 / N); }
    expect(s.volume! - bar.volume!).toBeCloseTo((50 * 15 / 2) * 5 + gap * 50, 1); expect(s.features![0]!.at.z).toBeCloseTo(15, 6); clean(s, bar);
  });
  it('kilka żeber wokół nadlewu naraz', () => {
    const s0 = one({ op: 'union', a: [at(box(120, 120, 10))], b: [at(cyl(15, 40), shift3(60, 60, 10))] }); const n = 5; const spots = Array.from({ length: n }, (_, i): HoleSpot => { const a = (i * 2 * Math.PI) / n; const u = { x: Math.cos(a), y: Math.sin(a), z: 0 }; return { p: { x: 60 + u.x * 30, y: 60 + u.y * 30, z: 99 }, dir: UP, u }; });
    const s = work(s0, ribSpec(30, 6, [30, 0]), spots); let gap = 0; const N = 800; for (let i = 0; i < N; i++) { const y = -3 + (6 * (i + 0.5)) / N; const g = 15 - Math.sqrt(225 - y * y); gap += (30 * g + (g * g) / 2) * (6 / N); }
    expect(s.volume! - s0.volume!).toBeCloseTo(n * (30 * 30 / 2 * 6 + gap), 1); expect(s.features).toHaveLength(n); expect(new Set(names(s)).size).toBe(1); let all = s; for (let id = 1; id <= n; id++) all = work(all, undefined, [], [id]); expect(all.volume!).toBeCloseTo(s0.volume!, 2); expect(all.edges).toHaveLength(s0.edges!.length);
  });
  it('odmowy: bez wysokości, nad otworem i poza bryłą', () => {
    const s0 = L(); expect(() => rib(s0, [10, 30], [60, 30], 6, [0, 0])).toThrow(/wysoko/); expect(() => rib(s0, [10, 30], [60, 30], 0, [9, 9])).toThrow(/[Gg]rubo/); const h = work(s0, { d: 8, depth: null }, [{ p: { x: 40, y: 32, z: 99 }, dir: DOWN }]); expect(() => rib(h, [10, 30], [60, 30], 6, [20, 0])).toThrow(/zakryłoby otwór/); expect(() => rib(s0, [10, 130], [60, 130], 6, [9, 9])).toThrow(/nie ma ściany/);
  });
  it('przeżywa inne operacje, a zakryte znika', () => {
    const s = rib(L(), [10, 30], [60, 30], 6, [30, 0]); const far = one({ op: 'subtract', a: [at(s)], b: [at(box(20, 20, 60), shift3(70, 50, -5))] }); expect(names(far)).toEqual(['Żebro 6×50, wys. 30/0']); const over = one({ op: 'union', a: [at(s)], b: [at(box(70, 20, 40), shift3(5, 20, 10))] }); expect(over.features ?? []).toEqual([]);
    const f = moveFeature(s.features![0]!, [2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0]); expect(f.slot!.rib!.h).toEqual([60, 0].map((x) => expect.closeTo(x, 9)));
  });
});

describe('żebro w przekroju', () => {
  const area = (p: { cuts?: readonly { loops: readonly { pts: readonly { x: number; y: number }[] }[] }[] }) => p.cuts!.reduce((sum, c) => sum + c.loops.reduce((q, l, i) => q + (i ? -1 : 1) * Math.abs(l.pts.reduce((a, v, k) => { const n = l.pts[(k + 1) % l.pts.length]!; return a + (v.x * n.y - n.x * v.y) / 2; }, 0)), 0), 0);
  const FRONT = { right: { x: 1, y: 0, z: 0 }, up: { x: 0, y: 0, z: 1 }, back: { x: 0, y: -1, z: 0 } }; const SIDE = { right: { x: 0, y: -1, z: 0 }, up: { x: 0, y: 0, z: 1 }, back: { x: -1, y: 0, z: 0 } };
  const cut = (s: Shape, frame: typeof FRONT, p: { x: number; y: number; z: number }, only = false) => runJob(oc, { op: 'project', a: [at(s)], frame, cut: p, ...(only && { only: true }) } as Job).projection!;
  it('wzdłuż nie ma kreskowania, ale widać granicę ze ścianą i podstawą; w poprzek jest zwykłym materiałem', () => {
    const s = rib(L(), [10, 30], [60, 30], 6, [30, 0]);
    for (const y of [30, 28]) { const p = cut(s, FRONT, { x: 0, y, z: 0 }); expect(area(p)).toBeCloseTo(80 * 10 + 10 * 40, 4); const has = (x0: number, z0: number, x1: number, z1: number) => p.visible.some((c) => c.t === 'seg' && [[c.a, c.b], [c.b, c.a]].some(([a, b]) => Math.hypot(a!.x - x0, a!.y - z0) < 1e-4 && Math.hypot(b!.x - x1, b!.y - z1) < 1e-4)); expect(has(10, 40, 60, 10)).toBe(true); expect(p.visible.some((c) => c.t === 'seg' && Math.abs(c.a.x - 10) < 1e-6 && Math.abs(c.b.x - 10) < 1e-6 && Math.min(c.a.y, c.b.y) < 10 + 1e-6)).toBe(true); expect(p.visible.some((c) => c.t === 'seg' && Math.abs(c.a.y - 10) < 1e-6 && Math.abs(c.b.y - 10) < 1e-6 && Math.min(c.a.x, c.b.x) < 10 + 1e-6)).toBe(true); }
    expect(area(cut(s, FRONT, { x: 0, y: 40, z: 0 }))).toBeCloseTo(1200, 4); expect(area(cut(s, SIDE, { x: 35, y: 0, z: 0 }))).toBeCloseTo(600 + 6 * 15, 4); expect(area(cut(s, FRONT, { x: 0, y: 30, z: 0 }, true))).toBeCloseTo(1200, 4);
  });
  it('obrócona i przesunięta bryła, kilka żeber', () => {
    let s = rib(L(), [10, 30], [60, 30], 6, [30, 0]); s = rib(s, [70, 5], [70, 55], 4, [12, 12]); const m: Mat3D = [0, 1, 0, -1, 0, 0, 0, 0, 1, 100, 20, 5]; const p = runJob(oc, { op: 'project', a: [at(s, m)], frame: SIDE, cut: { x: 70, y: 0, z: 0 } } as Job).projection!; expect(area(p)).toBeCloseTo(1200 + 4 * 12, 4);
  });
});
