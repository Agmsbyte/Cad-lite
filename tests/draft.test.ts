import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { describeHole, moveFeature, sameBore } from '../src/document/features';
import type { Feature, Shape } from '../src/document/types';
import { insetAt, shapeAt } from '../src/document/pocket';
import type { Path } from '../src/geometry/curves';
import { I3, type Mat3D, shift3 } from '../src/geometry/mat3d';
import { runJob } from '../src/kernel/ops';
import type { HoleSpec, HoleSpot, Job, Placed } from '../src/kernel/protocol';

let oc: OpenCascadeInstance;
beforeAll(async () => { oc = await loadForNode(); }, 30000);
const at = (s: Shape, m: Mat3D = I3): Placed => ({ brep: s.brep!, m, ...(s.features && { features: s.features }) });
const one = (job: unknown): Shape => runJob(oc, job as Job).shapes![0]!;
const box = (w: number, d: number, h: number) => one({ op: 'box', w, d, h });
const UP = { x: 0, y: 0, z: 1 }; const DOWN = { x: 0, y: 0, z: -1 }; const U = { x: 1, y: 0, z: 0 };
const work = (s: Shape, spec: HoleSpec | undefined, spots: HoleSpot[], drop?: number[]) => one({ op: 'hole', a: at(s), ...(spec && { spec }), spots, ...(drop && { drop }) });
const path = (...pts: [number, number, number?][]): Path => ({ closed: true, pts: pts.map(([x, y, bulge]) => ({ x, y, ...(bulge && { bulge }) })) });
const disc = (r: number, x = 0, y = 0): Path => path([x - r, y, 1], [x + r, y, 1]);
const ELL = path([-4, -4], [26, -4], [26, 4], [4, 4], [4, 16], [-4, 16]);
const deg = (a: number) => (a * Math.PI) / 180;
const PLATE = 120000;
const boss = (loops: Path[], h: number, a: number, w = 30, d = 20): HoleSpec => ({ boss: true, d, depth: h, slot: { length: w, r: 0, loops, ...(a && { draft: deg(a) }) } });
const put = (s: Shape, spec: HoleSpec, x: number, y: number, id?: number, dir = spec.boss ? UP : DOWN) => work(s, spec, [{ p: { x, y, z: id ? 20 : 99 }, dir, u: U, ...(id && { id }) }]);
const text = (f: Feature) => describeHole(f, 1, ',');
const names = (s: Shape) => (s.features ?? []).map(text).sort();
/** Objętość kształtu, którego pole na wysokości t to a − p·δ + c·δ², gdzie δ = t·tg kąta. */
const tapered = (a: number, p: number, c: number, h: number, angle: number) => { const k = Math.tan(deg(angle)); return a * h - (p * k * h * h) / 2 + (c * k * k * h ** 3) / 3; };

describe('nadlew z pochylonymi ścianami', () => {
  it('zwęża się od podstawy, także w narożu wklęsłym, na łuku i wokół otwartego środka', () => {
    const s0 = box(100, 60, 20);
    for (const [loops, a, p, c, h, angle, w, d] of [[[ELL], 336, 100, 4, 8, 5, 30, 20], [[disc(10)], Math.PI * 100, 20 * Math.PI, Math.PI, 12, 3, 20, 20], [[disc(12), disc(5)], Math.PI * 119, 34 * Math.PI, 0, 7, 10, 24, 24]] as [Path[], number, number, number, number, number, number, number][]) {
      const s = put(s0, boss(loops, h, angle, w, d), 45, 30); expect(s.volume! - PLATE).toBeCloseTo(tapered(a, p, c, h, angle), 2); expect(s.features).toHaveLength(1); expect(s.features![0]!.slot!.draft).toBeCloseTo(deg(angle), 12); expect(text(s.features![0]!)).toMatch(new RegExp(`, wys\\. ${h}, poch\\. ${angle}°$`));
      const back = work(s, undefined, [], [1]); expect(back.volume!).toBeCloseTo(PLATE, 3); expect(back.edges).toHaveLength(12);
    }
  });
  it('zmiana kąta, wysokości i miejsca, także przy krawędzi płyty', () => {
    let s = put(box(100, 60, 20), boss([ELL], 8, 5), 45, 30); s = put(s, boss([ELL], 12, 2), 45, 30, 1); expect(s.volume! - PLATE).toBeCloseTo(tapered(336, 100, 4, 12, 2), 2); s = put(s, boss([ELL], 12, 2), 74, 30, 1); expect(s.volume! - PLATE).toBeCloseTo(tapered(336, 100, 4, 12, 2), 2);
    s = put(s, boss([ELL], 12, 0), 30, 20, 1); expect(s.volume! - PLATE).toBeCloseTo(336 * 12, 2); expect(names(s)).toEqual(['Nadlew z obrysu 30×20, wys. 12']); const back = work(s, undefined, [], [1]); expect(back.volume!).toBeCloseTo(PLATE, 3); expect(back.edges).toHaveLength(12);
  });
  it('otwór w czole jedzie razem z nadlewem', () => {
    const drill = (s: Shape, x: number, y: number) => work(s, { d: 6, depth: null }, [{ p: { x, y, z: 99 }, dir: DOWN }]); const cone = (h: number, a: number) => tapered(Math.PI * 100, 20 * Math.PI, Math.PI, h, a);
    let s = drill(put(box(100, 60, 20), boss([disc(10)], 8, 5, 20, 20), 40, 30), 40, 30); expect(s.volume!).toBeCloseTo(PLATE + cone(8, 5) - Math.PI * 9 * 28, 2); s = put(s, boss([disc(10)], 14, 3, 20, 20), 60, 32, 1); expect(s.volume!).toBeCloseTo(PLATE + cone(14, 3) - Math.PI * 9 * 34, 2); expect(names(s)).toEqual(['Nadlew Ø20, wys. 14, poch. 3°', 'Ø6']);
  });
  it('na wałku ściany idą w dół aż do powierzchni', () => {
    const shaft = one({ op: 'intersect', a: [{ brep: one({ op: 'cylinder', r: 15, h: 100 }).brep!, m: [0, 0, -1, 0, 1, 0, 1, 0, 0, 0, 0, 0] }], b: [at(box(90, 60, 60), shift3(0, -30, -30))] }); const s = put(shaft, boss([disc(5)], 6, 5, 10, 10), 45, 0);
    expect(s.volume! - shaft.volume!).toBeGreaterThan(tapered(Math.PI * 25, 10 * Math.PI, Math.PI, 6, 5)); expect(s.features).toHaveLength(1); const back = work(s, undefined, [], [1]); expect(back.volume!).toBeCloseTo(shaft.volume!, 2); expect(back.edges).toHaveLength(shaft.edges!.length);
  });
  it('odmowy: zbyt stromo na taką wysokość i zły kąt', () => {
    expect(() => put(box(100, 60, 20), boss([ELL], 12, 30), 45, 30)).toThrow(/[Pp]ochylenie/); expect(() => put(box(100, 60, 20), boss([disc(10)], 12, 45, 20, 20), 45, 30)).toThrow(/[Pp]ochylenie/); expect(() => put(box(100, 60, 20), boss([ELL], 5, 95), 45, 30)).toThrow(/[Kk]ąt/); expect(() => put(box(100, 60, 20), boss([ELL], 5, -3), 45, 30)).toThrow(/[Kk]ąt/);
  });
  it('ścięty z góry jest niższy, a zakryty znika', () => {
    const s = put(box(100, 60, 20), boss([disc(10)], 12, 3, 20, 20), 45, 30); const cut = one({ op: 'subtract', a: [at(s)], b: [at(box(200, 200, 50), shift3(-50, -50, 27))] }); expect(names(cut)).toEqual(['Nadlew Ø20, wys. 7, poch. 3°']); const flat = work(cut, undefined, [], [1]); expect(flat.volume!).toBeCloseTo(PLATE, 3);
    const over = one({ op: 'union', a: [at(s)], b: [at(box(60, 40, 20), shift3(20, 10, 20))] }); expect(over.features ?? []).toEqual([]);
  });
});

describe('kieszeń z pochylonymi ścianami', () => {
  const rect = (l: number, d: number, r: number, h: number, a: number): HoleSpec => ({ d, depth: h, slot: { length: l, r, ...(a && { draft: deg(a) }) } });
  it('prostokąt z promieniem, rowek i dowolny obrys z wyspą zwężają się w głąb', () => {
    const s0 = box(100, 60, 20); const round = 4 - Math.PI;
    for (const [spec, a, p, c] of [[rect(40, 20, 4, 10, 5), 800 - round * 16, 120 - round * 8, 4 - round], [rect(40, 12, 6, 8, 3), 480 - round * 36, 104 - round * 12, 4 - round], [{ d: 20, depth: 9, slot: { length: 30, r: 0, loops: [ELL], draft: deg(4) } }, 336, 100, 4]] as [HoleSpec, number, number, number][]) {
      const s = put(s0, spec, 45, 30); expect(PLATE - s.volume!).toBeCloseTo(tapered(a, p, c, spec.depth!, (spec.slot!.draft! * 180) / Math.PI), 2); expect(names(s)[0]).toMatch(/poch\. \d°$/); const back = work(s, undefined, [], [1]); expect(back.volume!).toBeCloseTo(PLATE, 3); expect(back.edges).toHaveLength(12);
      const deeper = put(s, { ...spec, depth: 12 }, 45, 30, 1); expect(PLATE - deeper.volume!).toBeCloseTo(tapered(a, p, c, 12, (spec.slot!.draft! * 180) / Math.PI), 2);
    }
  });
  it('nad wejściem frezuje prosto, więc nie nacina wyższej ściany obok', () => {
    const step = one({ op: 'union', a: [at(box(100, 60, 20))], b: [at(box(30, 60, 60))] }); const s = put(step, rect(40, 20, 0, 10, 10), 52, 30); expect(step.volume! - s.volume!).toBeCloseTo(tapered(800, 120, 4, 10, 10), 2);
  });
  it('na wylot nie ma od czego liczyć, więc pochylenia nie bierze', () => { expect(() => put(box(100, 60, 20), { d: 20, depth: null, slot: { length: 40, r: 0, draft: deg(3) } }, 45, 30)).toThrow(/na wylot/); });
  it('zebrana z góry warstwa skraca kieszeń, a dalej daje się ją zmienić', () => {
    const s = put(box(100, 60, 20), rect(40, 20, 4, 10, 5), 45, 30); const less = one({ op: 'subtract', a: [at(s)], b: [at(box(200, 200, 50), shift3(-50, -50, 17))] }); const f = less.features![0]!; const k = 3 * Math.tan(deg(5)); expect(f.depth).toBeCloseTo(7, 6); expect([f.slot!.length, f.d, f.slot!.r]).toEqual([40 - 2 * k, 20 - 2 * k, 4 - k].map((x) => expect.closeTo(x, 6)));
    const back = work(less, undefined, [], [1]); expect(back.volume!).toBeCloseTo(102000, 3);
  });
});

it('kąt nie zależy od skali i liczy się jako część kształtu', () => {
  const f = put(box(100, 60, 20), boss([ELL], 8, 5), 45, 30).features![0]!; const big = moveFeature(f, [2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0]); expect(big.slot!.draft).toBe(f.slot!.draft); expect(big.depth).toBeCloseTo(16, 9);
  expect(sameBore(f, { d: f.d, depth: f.depth, slot: f.slot! })).toBe(true); expect(sameBore(f, { d: f.d, depth: f.depth, slot: { ...f.slot!, draft: deg(4) } })).toBe(false); const { draft: _, ...plain } = f.slot!; expect(sameBore(f, { d: f.d, depth: f.depth, slot: plain })).toBe(false);
});

describe('zwężanie obrysu', () => {
  it('długi i wąski obrys z łukami, także z wyspą i rysowany w drugą stronę', () => {
    for (const w of [2, 3, 4, 5, 6, 7]) for (const s of [1, -1]) { const [x, y] = [100 - w / 2, (w / 2) * s]; const pts = [{ x: -x, y: -y }, { x, y: -y, bulge: s }, { x, y }, { x: -x, y, bulge: s }]; const f = { kind: 'boss', at: { x: 0, y: 0, z: 0 }, dir: { x: 0, y: 0, z: 1 }, d: w, depth: 10, slot: { u: { x: 1, y: 0, z: 0 }, length: 200, r: 0, draft: Math.atan(0.05), loops: [{ closed: true, pts }] } } as unknown as Feature; const g = shapeAt(f, 10)!; expect(g.d).toBeCloseTo(w - 1, 6); expect(g.slot!.length).toBeCloseTo(199, 6); expect(insetAt(f, 10)).toBeCloseTo(0.5, 9); }
    const ring = { kind: 'boss', at: { x: 0, y: 0, z: 0 }, dir: { x: 0, y: 0, z: 1 }, d: 60, depth: 10, slot: { u: { x: 1, y: 0, z: 0 }, length: 60, r: 0, draft: Math.atan(0.1), loops: [{ closed: true, pts: [{ x: -30, y: 0, bulge: 1 }, { x: 30, y: 0, bulge: 1 }] }, { closed: true, pts: [{ x: -28, y: 0, bulge: 1 }, { x: 28, y: 0, bulge: 1 }] }] } } as unknown as Feature; const g = shapeAt(ring, 5)!; expect(g.d).toBeCloseTo(59, 6); expect((g.slot!.loops![1] as Path).pts[0]!.x).toBeCloseTo(-28.5, 6);
  });
});
