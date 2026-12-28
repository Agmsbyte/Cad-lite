import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { faceCount } from '../src/document/faces';
import type { Shape } from '../src/document/types';
import { I3, type Mat3D, type Vec3 } from '../src/geometry/mat3d';
import { runJob } from '../src/kernel/ops';
import type { HoleSpec, Job, Placed } from '../src/kernel/protocol';

let oc: OpenCascadeInstance;
beforeAll(async () => { oc = await loadForNode(); }, 30000);
const one = (job: unknown): Shape => runJob(oc, job as Job).shapes![0]!;
const at = (s: Shape, m: Mat3D = I3): Placed => ({ brep: s.brep!, m, ...(s.features && { features: s.features }) });
/** Walec leżący wzdłuż x, ze szwem na samym dole. */
const lie = (x: number): Mat3D => [0, 0, -1, 0, 1, 0, 1, 0, 0, x, 30, 0];
const shaft = () => one({ op: 'union', a: [at(one({ op: 'cylinder', r: 21, h: 100 }), lie(0))], b: [at(one({ op: 'cylinder', r: 12, h: 60 }), lie(60))] });
const hole = (s: Shape, spec: HoleSpec, p: Vec3, dir: Vec3 = { x: 0, y: 0, z: -1 }) => one({ op: 'hole', a: at(s), spec, spots: [{ p, dir, u: { x: 1, y: 0, z: 0 } }] });
const clear = (s: Shape) => one({ op: 'hole', a: at(s), spots: [], drop: s.features!.map((f) => f.id!) });

describe('usunięty otwór nie zostawia śladu na szwie walca', () => {
  it.each([['na wylot', { d: 5, depth: null }], ['z pogłębieniem', { d: 5, depth: null, head: { kind: 'bore', d: 9, depth: 3 } }], ['okno', { d: 8, depth: null, slot: { length: 14, r: 2 } }]] as [string, HoleSpec][])('%s', (_, spec) => {
    const s = shaft(); const back = clear(hole(s, spec, { x: 50, y: 30, z: 99 })); expect(faceCount(back)).toBe(faceCount(s)); expect(back.edges).toHaveLength(s.edges.length); expect(back.volume! / s.volume!).toBeCloseTo(1, 5); expect(back.features).toBeUndefined();
  });
  it('dwa naraz, w tym jeden wiercony od strony szwu', () => {
    const s = shaft(); const two = hole(hole(s, { d: 5, depth: null }, { x: 30, y: 30, z: 99 }), { d: 6, depth: 9 }, { x: 70, y: 30, z: -99 }, { x: 0, y: 0, z: 1 }); const back = clear(two); expect(faceCount(back)).toBe(faceCount(s)); expect(back.edges).toHaveLength(s.edges.length);
  });
  it('na walcu z pochyloną ścianą', () => {
    const c = one({ op: 'cylinder', r: 20, h: 40 }); const s = one({ op: 'draft', a: at(c), faces: runJob(oc, { op: 'walls', a: at(c) } as Job).faces!, angle: 0.06 }); for (const dir of [{ x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }]) { const back = clear(hole(s, { d: 6, depth: null }, { x: -99 * dir.x, y: -99 * dir.y, z: 18 }, dir)); expect(faceCount(back)).toBe(faceCount(s)); expect(back.edges).toHaveLength(s.edges.length); expect(back.volume! / s.volume!).toBeCloseTo(1, 5); }
  });
  it('przesunięty otwór też nie', () => {
    const s = hole(shaft(), { d: 5, depth: null }, { x: 50, y: 30, z: 99 }); const moved = one({ op: 'hole', a: at(s), spec: { d: 5, depth: null }, spots: [{ p: { x: 30, y: 30, z: 21 }, dir: { x: 0, y: 0, z: -1 }, id: s.features![0]!.id! }] }); expect(faceCount(moved)).toBe(faceCount(s)); expect(moved.edges.length).toBe(s.edges.length);
  });
});
