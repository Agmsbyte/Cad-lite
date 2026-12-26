import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { describeHole, moveFeature } from '../src/document/features';
import { KEYS, hubLap, keyFor } from '../src/document/keys';
import { LOOKS } from '../src/document/looks';
import { inPocket, pocketOutline } from '../src/document/pocket';
import type { Feature, Shape } from '../src/document/types';
import { lengthOf } from '../src/geometry/curves';
import { I3, type Mat3D, shift3 } from '../src/geometry/mat3d';
import { runJob } from '../src/kernel/ops';
import type { HoleSpec, HoleSpot, Placed } from '../src/kernel/protocol';

const DOWN = { x: 0, y: 0, z: -1 }; const U = { x: 1, y: 0, z: 0 };
const slot = (length: number, d: number, depth: number | null, r = d / 2, more = {}): HoleSpec => ({ d, depth, slot: { length, r, ...more } });

describe('wpusty według normy', () => {
  it('dobiera przekrój do średnicy wałka', () => {
    expect(keyFor(20)).toMatchObject({ b: 6, h: 6, t1: 3.5, t2: 2.8 }); expect(keyFor(22)).toMatchObject({ b: 6 }); expect(keyFor(22.1)).toMatchObject({ b: 8, t1: 4, t2: 3.3 });
    expect(keyFor(30)).toMatchObject({ b: 8 }); expect(keyFor(50)).toMatchObject({ b: 14, t1: 5.5 }); expect(keyFor(5)).toBeNull(); expect(keyFor(500)).toBeNull();
    // Rowki w wałku i piaście mieszczą razem wpust z niewielkim luzem.
    for (const k of KEYS) { expect(k.t1 + k.t2 - k.h).toBeGreaterThan(0); expect(k.t1 + k.t2 - k.h).toBeLessThan(0.5); }
  });
});

describe('opis i obrys', () => {
  const f = (s: HoleSpec): Feature => ({ kind: 'pocket', at: { x: 0, y: 0, z: 0 }, dir: DOWN, d: s.d, depth: s.depth, slot: { ...s.slot!, u: U } });
  it('opis mówi, co to jest', () => {
    expect(describeHole(f(slot(30, 8, 4)), 1, ',')).toBe('Rowek 8×30, gł. 4'); expect(describeHole(f(slot(30, 8, null)), 1, ',')).toBe('Otwór podłużny 8×30');
    expect(describeHole(f(slot(40, 20, 10.5, 5)), 1, ',')).toBe('Kieszeń 40×20, R5, gł. 10,5'); expect(describeHole(f(slot(40, 20, null, 0)), 1, ',')).toBe('Okno 40×20');
    expect(describeHole(f(slot(30, 8, 4, 4, { use: 'key' })), 1, ',')).toBe('Rowek pod wpust 8×30, gł. 4');
    expect(describeHole(f(slot(3.3 + hubLap(15, 8), 8, null, 0, { use: 'hub', bore: 15 })), 1, ',')).toBe('Rowek w piaście 8×3,3');
  });
  it('obrys i wnętrze obracają się razem z bryłą', () => {
    const g = f(slot(30, 8, 4)); const m: Mat3D = [0, 2, 0, -2, 0, 0, 0, 0, 2, 5, 6, 7]; const h = moveFeature(g, m);
    expect(h).toMatchObject({ d: 16, depth: 8, slot: { length: 60, r: 8, u: { x: 0, y: 1, z: 0 } } });
    expect(inPocket(g, { x: 14.9, y: 0, z: -1 })).toBe(true); expect(inPocket(g, { x: 14.9, y: 2, z: -1 })).toBe(false); expect(inPocket(g, { x: 0, y: 3.9, z: -3.9 })).toBe(true); expect(inPocket(g, { x: 0, y: 0, z: -4.1 })).toBe(false);
    expect(pocketOutline(g).reduce((n, c) => n + lengthOf(c), 0)).toBeCloseTo(44 + 8 * Math.PI, 9); expect(pocketOutline(f(slot(40, 20, 10, 5)))).toHaveLength(8); expect(pocketOutline(f(slot(40, 20, 10, 0)))).toHaveLength(4);
  });
});

let oc: OpenCascadeInstance;
beforeAll(async () => { oc = await loadForNode(); }, 30000);
const at = (s: Shape, m: Mat3D = I3): Placed => ({ brep: s.brep!, m, ...(s.features && { features: s.features }) });
const box = (w: number, d: number, h: number) => runJob(oc, { op: 'box', w, d, h }).shapes![0]!;
/** Wałek Ø2r leżący wzdłuż X, od x = 0 do x = h, z osią w y = 0, z = 0. */
const shaft = (r: number, h: number): Shape => { const c = runJob(oc, { op: 'cylinder', r, h }).shapes![0]!; return runJob(oc, { op: 'intersect', a: [at(c, [0, 0, -1, 0, 1, 0, 1, 0, 0, 0, 0, 0])], b: [at(box(4 * h, 4 * r, 4 * r), shift3(-h, -2 * r, -2 * r))] }).shapes![0]!; };
const mill = (s: Shape, spec: HoleSpec | undefined, spots: HoleSpot[], drop?: number[]) => runJob(oc, { op: 'hole', a: at(s), ...(spec && { spec }), spots, ...(drop && { drop }) }).shapes![0]!;
const area = (L: number, b: number, r: number) => L * b - (4 - Math.PI) * r * r;
const attempt = <T,>(what: string, f: () => T): T => { try { return f(); } catch (e) { throw new Error(`${what}: ${(e as Error).message}`); } };
const faces = (s: Shape) => s.edges.length;

describe('frezowanie', () => {
  it('rowek i kieszeń w płycie, na głębokość i na wylot', () => {
    const p = box(100, 60, 20);
    for (const [L, b, r, t] of [[30, 8, 4, 5], [40, 24, 6, 12], [40, 24, 0, 12], [30, 8, 4, null]] as const) {
      const s = mill(p, slot(L, b, t, r), [{ p: { x: 50, y: 30, z: 99 }, dir: DOWN, u: U }]);
      expect(s.volume!).toBeCloseTo(p.volume! - area(L, b, r) * (t ?? 20), 4);
      expect(s.features).toHaveLength(1); expect(s.features![0]).toMatchObject({ kind: 'pocket', d: b, depth: t, at: { x: 50, y: 30, z: expect.closeTo(20, 6) }, slot: { length: L, r } });
      // Usunięcie oddaje płytę z sześcioma ścianami.
      const back = attempt(`${L}×${b} R${r} ${t}`, () => mill(s, undefined, [], [s.features![0]!.id!])); expect(back.volume!).toBeCloseTo(p.volume!, 6); expect(faces(back)).toBe(faces(p)); expect(back.features).toBeUndefined();
    }
  });

  it('pod kątem i otwarta z boku', () => {
    const p = box(100, 60, 20); const k = Math.SQRT1_2;
    const s = mill(p, slot(40, 10, 5), [{ p: { x: 50, y: 30, z: 99 }, dir: DOWN, u: { x: k, y: k, z: 0 } }]); expect(s.volume!).toBeCloseTo(p.volume! - area(40, 10, 5) * 5, 4);
    // Rowek wychodzi za brzeg płyty: połowa jego długości jest w powietrzu.
    const open = mill(p, slot(40, 10, 5), [{ p: { x: 95, y: 30, z: 99 }, dir: DOWN, u: U }]); expect(open.volume!).toBeCloseTo(p.volume! - (20 * 10 + 25 * Math.PI / 2) * 5, 3); expect(open.features).toHaveLength(1);
    const back = mill(open, undefined, [], [open.features![0]!.id!]); expect(back.volume!).toBeCloseTo(p.volume!, 4); expect(faces(back)).toBe(faces(p));
  });

  it('rowek pod wpust w wałku: głębokość liczy się od tworzącej', () => {
    const s0 = shaft(15, 100); const key = keyFor(30)!;
    const s = mill(s0, slot(40, key.b, key.t1, key.b / 2, { use: 'key' }), [{ p: { x: 50, y: 0, z: 99 }, dir: DOWN, u: U }]);
    expect(s.features![0]).toMatchObject({ kind: 'pocket', depth: expect.closeTo(4, 6), at: { z: expect.closeTo(15, 6) } });
    // Objętość: przekrój rowka w wałku liczony całką po szerokości.
    const n = 4000; let v = 0; for (let i = 0; i < n; i++) { const y = -4 + (8 * (i + 0.5)) / n; const L = 32 + 2 * Math.sqrt(16 - y * y); v += (Math.sqrt(225 - y * y) - 11) * L * (8 / n); }
    expect(s0.volume! - s.volume!).toBeCloseTo(v, 1);
    const back = mill(s, undefined, [], [s.features![0]!.id!]); expect(back.volume!).toBeCloseTo(s0.volume!, 4); expect(faces(back)).toBe(faces(s0));
    // Otwarty na końcu wałka też da się usunąć.
    const end = mill(s0, slot(40, 8, 4), [{ p: { x: 90, y: 0, z: 99 }, dir: DOWN, u: U }]); expect(end.features).toHaveLength(1);
    const whole = mill(end, undefined, [], [end.features![0]!.id!]); expect(whole.volume!).toBeCloseTo(s0.volume!, 3);
  });

  it('rowek w piaście', () => {
    const disc = runJob(oc, { op: 'subtract', a: [at(runJob(oc, { op: 'cylinder', r: 40, h: 25 }).shapes![0]!)], b: [at(runJob(oc, { op: 'cylinder', r: 15, h: 60 }).shapes![0]!, shift3(0, 0, -10))] }).shapes![0]!;
    const lap = hubLap(15, 8); const L = 3.3 + lap;
    const s = mill(disc, { d: 8, depth: null, slot: { length: L, r: 0, use: 'hub', bore: 15 } }, [{ p: { x: 15 + (3.3 - lap) / 2, y: 0, z: 99 }, dir: DOWN, u: U }]);
    const n = 4000; let cut = 0; for (let i = 0; i < n; i++) { const y = -4 + (8 * (i + 0.5)) / n; cut += (18.3 - Math.sqrt(225 - y * y)) * (8 / n); }
    expect(disc.volume! - s.volume!).toBeCloseTo(cut * 25, 2); expect(s.features).toHaveLength(1);
    const back = mill(s, undefined, [], [s.features![0]!.id!]); expect(back.volume!).toBeCloseTo(disc.volume!, 3);
  });

  it('zmiana i przesunięcie zostawiają numer, a inne otwory zostają', () => {
    const p = box(100, 60, 20); const s = mill(p, { d: 6, depth: null }, [{ p: { x: 15, y: 15, z: 99 }, dir: DOWN }]);
    const a = mill(s, slot(30, 8, 5), [{ p: { x: 60, y: 30, z: 99 }, dir: DOWN, u: U }]); const id = a.features!.find((f) => f.kind === 'pocket')!.id!;
    const b = mill(a, slot(36, 10, 7), [{ id, p: { x: 55, y: 35, z: 20 }, dir: DOWN, u: { x: 0, y: 1, z: 0 } }]);
    expect(b.volume!).toBeCloseTo(p.volume! - Math.PI * 9 * 20 - area(36, 10, 5) * 7, 3);
    expect(b.features!.map((f) => [f.kind, f.id])).toEqual([['hole', 1], ['pocket', id]]);
  });

  it('otwór w dnie kieszeni: usunięcie kieszeni zostawia otwór, a usunięcie otworu kieszeń', () => {
    const p = box(100, 60, 20); const a = mill(p, slot(40, 24, 8, 6), [{ p: { x: 50, y: 30, z: 99 }, dir: DOWN, u: U }]); const s = mill(a, { d: 6, depth: null }, [{ p: { x: 50, y: 30, z: 99 }, dir: DOWN }]);
    expect(s.features!.map((f) => f.kind)).toEqual(['pocket', 'hole']); expect(s.features![1]!.at.z).toBeCloseTo(12, 6);
    const hole = mill(s, undefined, [], [s.features![0]!.id!]); expect(hole.volume!).toBeCloseTo(p.volume! - Math.PI * 9 * 20, 3); expect(hole.features!.map((f) => f.kind)).toEqual(['hole']);
    const pocket = mill(s, undefined, [], [s.features![1]!.id!]); expect(pocket.volume!).toBeCloseTo(a.volume!, 4);
  });

  it('przeżywa inne operacje i znika, gdy ją zakryto', () => {
    const p = mill(box(100, 60, 20), slot(30, 8, 8), [{ p: { x: 50, y: 30, z: 99 }, dir: DOWN, u: U }]);
    // Zebranie 3 mm z góry skraca głębokość.
    const lower = runJob(oc, { op: 'subtract', a: [at(p)], b: [at(box(200, 200, 50), shift3(-50, -50, 17))] }).shapes![0]!;
    expect(lower.features![0]).toMatchObject({ depth: expect.closeTo(5, 6), at: { z: expect.closeTo(17, 6) } });
    const covered = runJob(oc, { op: 'union', a: [at(p)], b: [at(box(60, 30, 30), shift3(20, 15, 5))] }).shapes![0]!; expect(covered.features ?? []).toEqual([]);
  });

  it('odmowy', () => {
    const p = box(100, 60, 20);
    expect(() => mill(p, slot(5, 8, 5), [{ p: { x: 50, y: 30, z: 99 }, dir: DOWN, u: U }])).toThrow(/dłuższy/); expect(() => mill(p, slot(40, 20, 5, 11), [{ p: { x: 50, y: 30, z: 99 }, dir: DOWN, u: U }])).toThrow(/Promień/);
    expect(() => mill(p, slot(30, 8, 5), [{ p: { x: 150, y: 30, z: 99 }, dir: DOWN, u: U }])).toThrow(/nie ma materiału/);
  });

  it('rowek na brzegu krążka, także w miejscu szwu walca: zmiana, usunięcie i następne cięcia', () => {
    const disc = runJob(oc, { op: 'subtract', a: [{ brep: runJob(oc, { op: 'cylinder', r: 45, h: 25 }).shapes![0]!.brep!, m: shift3(50, 30, 0) }], b: [{ brep: runJob(oc, { op: 'cylinder', r: 12, h: 80 }).shapes![0]!.brep!, m: shift3(50, 30, -20) }] }).shapes![0]!; const down = { x: 0, y: 0, z: -1 }; const v0 = disc.volume!;
    for (const [x, y, d, length, r, u] of [[91.13, 31, 14, 37, 7, { x: 0, y: 1, z: 0 }], [93, 36.84, 5.8, 27.6, 0, { x: 0, y: 1, z: 0 }], [88, 30, 10, 40, 5, { x: 1, y: 0, z: 0 }], [12, 30, 10, 40, 5, { x: 1, y: 0, z: 0 }], [66.39, 38.34, 14.55, 22.55, 7.275, { x: 0, y: 1, z: 0 }]] as const) {
      const spec = (depth: number) => ({ d, depth, slot: { length, r } }); const spot = [{ p: { x, y, z: 99 }, dir: down, u }]; const once = (depth: number) => mill(disc, spec(depth), spot); const s = once(6); const f = s.features![0]!; const per = (v0 - s.volume!) / 6;
      for (const depth of [6.5, 8, 4]) { const next = mill(s, spec(depth), [{ id: f.id!, p: f.at, dir: f.dir, u: f.slot!.u }]); expect(next.volume!).toBeCloseTo(v0 - per * depth, 1); expect(next.features).toHaveLength(1); expect(next.edges!.length).toBeLessThanOrEqual(once(depth).edges!.length); }
      // Po usunięciu bryła wygląda jak nowa i daje się dalej ciąć: rowkiem, inną bryłą i przekrojem.
      const back = mill(s, undefined, [], [f.id!]); expect(back.volume!).toBeCloseTo(v0, 2); expect(back.edges).toHaveLength(disc.edges!.length); expect(mill(back, spec(9), spot).volume!).toBeCloseTo(v0 - per * 9, 1);
      const block = { brep: runJob(oc, { op: 'box', w: 60, d: 20, h: 10 }).shapes![0]!.brep!, m: shift3(x - 30, 20, 18) }; const both = (q: Shape, op: string) => runJob(oc, { op, a: [at(q)], b: [block] } as never).shapes!.reduce((sum, z) => sum + z.volume!, 0); for (const op of ['subtract', 'union', 'intersect']) expect(both(back, op)).toBeCloseTo(both(disc, op), 1);
      const section = (q: Shape) => runJob(oc, { op: 'project', a: [at(q)], frame: { right: { x: 1, y: 0, z: 0 }, up: { x: 0, y: 0, z: 1 }, back: { x: 0, y: -1, z: 0 } }, cut: { x: 0, y: 34, z: 0 } }).projection!; expect(section(back).cuts!.flatMap((c) => c.loops).length).toBe(section(disc).cuts!.flatMap((c) => c.loops).length); expect(section(back).visible.length).toBe(section(disc).visible.length);
    }
  });
  it('po usunięciu rowka na wylot przez wałek rzuty są takie jak przedtem', () => {
    const lying: Mat3D = [0, 0, -1, 0, 1, 0, 1, 0, 0, 0, 30, 0];
    const bar = runJob(oc, { op: 'intersect', a: [{ brep: runJob(oc, { op: 'cylinder', r: 15, h: 100 }).shapes![0]!.brep!, m: lying }], b: [{ brep: runJob(oc, { op: 'box', w: 90, d: 60, h: 40 }).shapes![0]!.brep!, m: shift3(0, 0, -20) }] }).shapes![0]!;
    const cut = mill(bar, { d: 12, depth: null, slot: { length: 37, r: 3 } }, [{ p: { x: 45, y: 30, z: 200 }, dir: { x: 0, y: 0, z: -1 }, u: { x: 1, y: 0, z: 0 } }]);
    const back = mill(cut, undefined, [], [cut.features![0]!.id!]);
    const lines = (s: Shape, look: 'top' | 'front' | 'left') => { const n = (v: number) => v.toFixed(3).replace(/^-(0\.000)$/, '$1'); const p = runJob(oc, { op: 'project', a: [at(s)], frame: LOOKS[look] }).projection!; return [p.visible, p.hidden].map((l) => l.map((c) => (c.t === 'seg' ? [c.a, c.b].map((q) => `${n(q.x)} ${n(q.y)}`).sort().join('/') : `${n(c.c.x)} ${n(c.c.y)} ${n(c.r)}`)).sort()); };
    for (const look of ['top', 'front', 'left'] as const) expect(lines(back, look)).toEqual(lines(bar, look));
  });

  it('na rzucie rowek ma prawdziwe łuki, także na wałku', () => {
    const s = mill(shaft(15, 100), slot(40, 8, 4), [{ p: { x: 50, y: 0, z: 99 }, dir: DOWN, u: U }]);
    const v = runJob(oc, { op: 'project', a: [at(s)], frame: LOOKS.top }).projection!.visible; const arcs = v.filter((c) => c.t === 'arc');
    expect(arcs.map((c) => (c.t === 'arc' ? [Math.round(c.c.x * 1e6) / 1e6, Math.round(c.r * 1e6) / 1e6] : [])).sort((a, b) => a[0]! - b[0]!)).toEqual([[34, 4], [66, 4]]);
  });
});
