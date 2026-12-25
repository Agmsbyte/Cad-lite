import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { describeHole, moveFeature } from '../src/document/features';
import { LOOKS, frameOf, sectionFrame } from '../src/document/looks';
import { SCREWS, THREADS, drillDepth, threadsFor } from '../src/document/screws';
import type { Feature, Projection, Shape } from '../src/document/types';
import { type Curve, lengthOf } from '../src/geometry/curves';
import { I3, type Mat3D, type Vec3, apply3, invert3, mul3, scale3, shift3 } from '../src/geometry/mat3d';
import { runJob } from '../src/kernel/ops';
import { KernelError, type HoleSpec, type Placed } from '../src/kernel/protocol';

let oc: OpenCascadeInstance;
beforeAll(async () => { oc = await loadForNode(); }, 30000);
const box = (w: number, d: number, h: number) => runJob(oc, { op: 'box', w, d, h }).shapes![0]!;
const cyl = (r: number, h: number) => runJob(oc, { op: 'cylinder', r, h }).shapes![0]!;
const at = (s: Shape, m: Mat3D = I3): Placed => ({ brep: s.brep!, m, ...(s.features && { features: s.features }) });
const DOWN: Vec3 = { x: 0, y: 0, z: -1 };
const p = (x: number, y: number, z = 0): Vec3 => ({ x, y, z });
const drill = (a: Placed, spec: HoleSpec, ...spots: { p: Vec3; dir?: Vec3 }[]) => runJob(oc, { op: 'hole', a, spec, spots: spots.map((s) => ({ p: s.p, dir: s.dir ?? DOWN })) }).shapes![0]!;
const V = (d: number, h: number) => (Math.PI * d * d * h) / 4;
const lost = (before: Shape, after: Shape) => before.volume! - after.volume!;
const near = (a: Vec3, b: Vec3) => { expect(a.x).toBeCloseTo(b.x, 6); expect(a.y).toBeCloseTo(b.y, 6); expect(a.z).toBeCloseTo(b.z, 6); };
const M8 = { name: 'M8', d: 8, core: 6.8 };

describe('tabele', () => {
  it('wartości z norm', () => {
    const s = (n: string) => SCREWS.find((x) => x.name === n)!;
    expect(s('M8')).toMatchObject({ pitch: 1.25, drill: 6.8, clear: [8.4, 9, 10], bore: [15, 8.6], sink: 17.9 });
    expect(s('M12')).toMatchObject({ pitch: 1.75, drill: 10.2, clear: [13, 13.5, 14.5] });
    expect(s('M2,5').drill).toBe(2.05);
    // Wiertło to średnica minus skok, zaokrąglone; pogłębienie mieści łeb i jest większe od otworu.
    for (const t of THREADS) expect([t.name, Math.abs(t.d - t.pitch - t.drill) <= 0.06]).toEqual([t.name, true]);
    for (const x of SCREWS) { expect(x.clear[0] < x.clear[1] && x.clear[1] < x.clear[2] && x.clear[0] > x.d).toBe(true); if (x.bore) expect(x.bore[0] > x.clear[2] && x.bore[1] > x.d).toBe(true); }
    expect(new Set(THREADS.map((t) => t.name)).size).toBe(THREADS.length);
    expect(drillDepth(16, 1.25)).toBe(23);
    expect(threadsFor(20, false).map((t) => t.name)).toEqual(['M20', 'M20×1,5']);
    expect(threadsFor(6.8, true).map((t) => t.name)).toEqual(['M8']);
    expect(threadsFor(19, false)).toEqual([]);
  });
});

describe('wiercenie', () => {
  it('na wylot, na głębokość i z pogłębieniem', () => {
    const b = box(60, 40, 20);
    const through = drill(at(b), { d: 9, depth: null }, { p: p(20, 20) });
    expect(lost(b, through)).toBeCloseTo(V(9, 20), 3);
    const [f] = through.features!;
    expect(f).toMatchObject({ kind: 'hole', d: 9, depth: null }); near(f!.at, p(20, 20, 20)); near(f!.dir, DOWN);
    // Dno otworu nieprzelotowego jest stożkiem 120°, tak jak po wiertle.
    const blind = drill(at(b), { d: 10, depth: 12 }, { p: p(20, 20) });
    expect(lost(b, blind)).toBeCloseTo(V(10, 12) + V(10, 5 / Math.tan(Math.PI / 3)) / 3, 3);
    expect(blind.features![0]!.depth).toBeCloseTo(12, 6);
    const bore = drill(at(b), { d: 9, depth: null, head: { kind: 'bore', d: 15, depth: 8.6 } }, { p: p(20, 20) });
    expect(lost(b, bore)).toBeCloseTo(V(15, 8.6) + V(9, 11.4), 3);
    expect(bore.features![0]!.head).toMatchObject({ kind: 'bore', d: 15, depth: expect.closeTo(8.6, 9) });
    const sink = drill(at(b), { d: 9, depth: null, head: { kind: 'sink', d: 17.9, depth: 4.45 } }, { p: p(20, 20) });
    const cone = (Math.PI * 4.45 * (8.95 ** 2 + 8.95 * 4.5 + 4.5 ** 2)) / 3;
    expect(lost(b, sink)).toBeCloseTo(cone + V(9, 20 - 4.45), 3);
  });

  it('kilka naraz, z boku i w obróconej, przeskalowanej bryle', () => {
    const b = box(60, 40, 20);
    const four = drill(at(b), { d: 6.8, depth: null, thread: { ...M8, length: null } }, ...[[10, 10], [50, 10], [10, 30], [50, 30]].map(([x, y]) => ({ p: p(x!, y!) })));
    expect(four.features).toHaveLength(4);
    expect(lost(b, four)).toBeCloseTo(4 * V(6.8, 20), 2);
    expect(four.features!.every((f) => f.thread!.name === 'M8' && f.thread!.length === null)).toBe(true);
    // Z przodu: patrzymy w kierunku +y, więc wejście jest na ścianie y = 0.
    const side = drill(at(b), { d: 5, depth: 15 }, { p: p(30, -100, 10), dir: p(0, 1, 0) });
    near(side.features![0]!.at, p(30, 0, 10));
    // Bryła dwa razy większa i obrócona wokół z o 90°: cechy zostają w jej własnym układzie.
    const m = mul3(shift3(100, 0, 0), mul3([0, 1, 0, -1, 0, 0, 0, 0, 1, 0, 0, 0], scale3(2)));
    const big = drill(at(b, m), { d: 9, depth: 10 }, { p: p(100 - 40, 60) });
    const w = moveFeature(big.features![0]!, m);
    near(w.at, p(60, 60, 40)); expect(w.d).toBeCloseTo(9, 9); expect(w.depth).toBeCloseTo(10, 9);
    expect(big.features![0]!.d).toBeCloseTo(4.5, 9);
    near(apply3(mul3(invert3(m), m), 3, 4, 5), p(3, 4, 5));
  });

  it('w wałku głębokość liczy się od powierzchni na osi otworu', () => {
    const shaft = cyl(20, 100);
    const h = drill(at(shaft), { d: 8, depth: 10 }, { p: p(0, -50, 40), dir: p(0, 1, 0) });
    near(h.features![0]!.at, p(0, -20, 40)); expect(h.features![0]!.depth).toBeCloseTo(10, 6);
    expect(lost(shaft, h)).toBeGreaterThan(V(8, 9.5));
  });

  it('obok bryły nie wierci', () => {
    expect(() => drill(at(box(60, 40, 20)), { d: 9, depth: null }, { p: p(70, 20) })).toThrow(KernelError);
    expect(() => drill(at(box(60, 40, 20)), { d: 9, depth: 0 }, { p: p(20, 20) })).toThrow(KernelError);
  });
});

describe('otwory przeżywają dalszą pracę', () => {
  const plate = () => drill(at(box(60, 40, 20)), { d: 6.8, depth: null, thread: { ...M8, length: null } }, { p: p(10, 10) }, { p: p(50, 10) });
  const run = (op: 'union' | 'subtract' | 'intersect', a: Placed[], b: Placed[]) => runJob(oc, { op, a, b }).shapes![0]!;

  it('zaokrąglenie, odjęcie i dodanie w innym miejscu', () => {
    const s = plate();
    const edge = s.edges.findIndex((e) => e.length === 6 && e[0] === 0 && e[1] === 0 && e[3] === 0 && e[4] === 0);
    const soft = runJob(oc, { op: 'fillet', a: at(s), edges: [s.edges[edge]!], size: 3 }).shapes![0]!;
    expect(soft.features).toHaveLength(2);
    // Odcięty kawałek z jednym otworem zabiera go ze sobą.
    expect(run('subtract', [at(soft)], [at(box(20, 40, 20))]).features).toHaveLength(1);
    // Wynik operacji leży w układzie rysunku, a cechy razem z nim.
    const moved = run('union', [at(soft, shift3(100, 0, 0))], [at(box(10, 10, 10), shift3(155, 0, 20))]);
    expect(moved.features!.map((f) => f.at.x).sort((a, b) => a - b).map((x) => Math.round(x))).toEqual([110, 150]);
  });

  it('po frezowaniu od góry otwór zaczyna się niżej, a zakryty przestaje być przelotowy', () => {
    const s = plate();
    const low = run('subtract', [at(s)], [at(box(60, 40, 5), shift3(0, 0, 15))]);
    near(low.features!.find((f) => f.at.x < 30)!.at, p(10, 10, 15));
    const covered = run('union', [at(s)], [at(box(20, 20, 5), shift3(0, 0, -5))]);
    const f = covered.features!.find((x) => x.at.x < 30)!;
    expect(f.depth).toBeCloseTo(20, 6);
    expect(covered.features!.find((x) => x.at.x > 30)!.depth).toBeNull();
  });

  it('pogłębienie znika, gdy ścięto całą jego wysokość', () => {
    const s = drill(at(box(60, 40, 20)), { d: 9, depth: null, head: { kind: 'bore', d: 15, depth: 5 } }, { p: p(20, 20) });
    const part = run('subtract', [at(s)], [at(box(60, 40, 2), shift3(0, 0, 18))]).features![0]!;
    near(part.at, p(20, 20, 18)); expect(part.head!.depth).toBeCloseTo(3, 6);
    const none = run('subtract', [at(s)], [at(box(60, 40, 8), shift3(0, 0, 12))]).features![0]!;
    near(none.at, p(20, 20, 12)); expect(none.head).toBeUndefined();
  });

  const tapped = (o: Partial<HoleSpec> = {}) => drill(at(box(60, 40, 40)), { d: 6.8, depth: 23, thread: { ...M8, length: 16 }, ...o }, { p: p(20, 20) });
  const say = (s: Shape, k = 0) => describeHole(s.features![k]!, 1, ',');
  /** Okrągła krawędź na wysokości z o promieniu r wokół osi x, y. */
  const ring = (s: Shape, z: number, r: number, x = 20, y = 20) => s.edges.find((l) => l.length > 9 && l.every((q, k) => k % 3 !== 2 || Math.abs(q - z) < 1e-6) && Math.abs(Math.hypot(l[0]! - x, l[1]! - y) - r) < 1e-6)!;

  it('frezowanie skraca gwint razem z otworem, a zdjęcie całego gwintu zostawia zwykły otwór', () => {
    expect(say(run('subtract', [at(tapped())], [at(box(60, 40, 5), shift3(0, 0, 35))]))).toBe('M8×11/Ø6,8×18');
    expect(say(run('subtract', [at(tapped())], [at(box(60, 40, 17), shift3(0, 0, 23))]))).toBe('Ø6,8×6');
    const sunk = tapped({ d: 9, thread: undefined, head: { kind: 'sink', d: 17.9, depth: 4.45 } });
    const f = run('subtract', [at(sunk)], [at(box(60, 40, 2), shift3(0, 0, 38))]).features![0]!;
    near(f.at, p(20, 20, 38)); expect(f.head!.depth).toBeCloseTo(2.45, 6); expect(f.head!.d).toBeCloseTo(13.9, 6);
  });

  it('faza i zaokrąglenie krawędzi nie zmieniają głębokości, a cienka linia zaczyna się na fazie', () => {
    const s = tapped();
    for (const op of ['chamfer', 'fillet'] as const) {
      const soft = runJob(oc, { op, a: at(s), edges: [ring(s, 40, 3.4)], size: 1 }).shapes![0]!;
      expect([op, say(soft)]).toEqual([op, 'M8×16/Ø6,8×23']);
      near(soft.features![0]!.at, p(20, 20, 40));
      expect(soft.features![0]!.lead).toBeCloseTo(op === 'chamfer' ? 0.4 : 1 - Math.sqrt(1 - 0.16), 5);
    }
    const both = drill(at(box(60, 40, 20)), { d: 6.8, depth: null, thread: { ...M8, length: null } }, { p: p(20, 20) });
    const c = runJob(oc, { op: 'chamfer', a: at(both), edges: [ring(both, 20, 3.4), ring(both, 0, 3.4)], size: 1 }).shapes![0]!;
    expect(say(c)).toBe('M8'); expect(c.features![0]!.lead).toBeCloseTo(0.4, 6); expect(c.features![0]!.reach).toBeCloseTo(19.6, 6);
  });

  it('pogłębienie walcowe: gwint liczy się od jego dna', () => {
    const s = tapped({ depth: 28, head: { kind: 'bore', d: 15, depth: 8.6 }, thread: { ...M8, length: 12 } });
    expect(say(s)).toBe('M8×12/Ø6,8×28/Ø15×8,6');
    expect(say(run('subtract', [at(s)], [at(box(60, 40, 10), shift3(0, 0, 30))]))).toBe('M8×10,6/Ø6,8×18');
    // Gwint dłuższy niż miejsce pod pogłębieniem kończy się na dnie otworu.
    expect(say(tapped({ depth: 19, head: { kind: 'bore', d: 15, depth: 8.6 }, thread: { ...M8, length: 12 } }))).toBe('M8×10,4/Ø6,8×19/Ø15×8,6');
    const c = runJob(oc, { op: 'chamfer', a: at(s), edges: [ring(s, 40, 7.5)], size: 1 }).shapes![0]!;
    expect(say(c)).toBe('M8×12/Ø6,8×28/Ø15×8,6');
  });

  it('dołożona bryła nie wydłuża gwintu, a zakryte wejście zamienia otwór na nieprzelotowy od drugiej strony', () => {
    const s = plate();
    const longer = drill(at(run('union', [at(s)], [at(box(20, 20, 10), shift3(0, 0, -10))])), { d: 6.8, depth: null }, { p: p(10, 10) });
    const f = longer.features!.find((x) => x.at.x < 30 && x.thread)!;
    expect(f.depth).toBeNull(); expect(f.thread!.length).toBeCloseTo(20, 6);
    const lid = run('union', [at(s)], [at(box(20, 20, 5), shift3(0, 0, 20))]).features!.find((x) => x.at.x < 30)!;
    near(lid.at, p(10, 10, 0)); near(lid.dir, p(0, 0, 1)); expect(lid.depth).toBeCloseTo(20, 6);
  });

  it('sprawdzenie samych cech nie rusza kształtu', () => {
    const s = run('subtract', [at(box(60, 40, 20))], [at(cyl(3.4, 20), shift3(20, 20, 0))]);
    const thread = { ...M8, length: null };
    // Wskazana krawędź przy dnie otworu nieprzelotowego też znaczy otwór od wejścia.
    const blind = run('subtract', [at(box(60, 40, 20))], [at(cyl(3.4, 12), shift3(20, 20, 8))]);
    const ask = (x: Shape, f: Feature) => runJob(oc, { op: 'survey', a: { ...at(x), features: [f] } }).features!;
    expect(ask(s, { kind: 'hole', at: p(20, 20, 20), dir: DOWN, d: 6.8, depth: 20, thread })).toMatchObject([{ depth: null, thread }]);
    const [b] = ask(blind, { kind: 'hole', at: p(20, 20, 8), dir: p(0, 0, 1), d: 6.8, depth: 12, thread });
    near(b!.at, p(20, 20, 20)); near(b!.dir, DOWN); expect(b!.depth).toBeCloseTo(12, 6);
  });

  it('zasypany otwór znika z listy', () => {
    const s = plate();
    expect(run('union', [at(s)], [at(cyl(5, 20), shift3(10, 10, 0))]).features).toHaveLength(1);
  });

  it('walce bryły: promień, zakres i czy to otwór', () => {
    const s = run('union', [at(cyl(10, 50))], [at(cyl(20, 10))]);
    const h = drill(at(s), { d: 6, depth: 8 }, { p: p(0, 0) });
    const list = runJob(oc, { op: 'cylinders', a: at(h) }).cylinders!;
    expect(list.map((c) => [Math.round(c.r * 10) / 10, c.inner]).sort((a, b) => Number(a[0]) - Number(b[0]))).toEqual([[3, true], [10, false], [20, false]]);
    const ends = list.find((c) => c.r > 9 && c.r < 11)!;
    expect([ends.a.z, ends.b.z].sort((a, b) => a - b).map((z) => Math.round(z * 1e6) / 1e6)).toEqual([10, 50]);
  });
});

describe('opis otworu', () => {
  const f = (o: Partial<Feature>): Feature => ({ kind: 'hole', at: p(0, 0), dir: DOWN, d: 6.8, depth: null, ...o });
  it('według ISO 15786', () => {
    const t = (o: Partial<Feature>, mm = 1) => describeHole(f(o), mm, ',');
    expect(t({ d: 9 })).toBe('Ø9');
    expect(t({ d: 9, depth: 20 })).toBe('Ø9×20');
    expect(t({ thread: { ...M8, length: null } })).toBe('M8');
    expect(t({ depth: 23, thread: { ...M8, length: 16 } })).toBe('M8×16/Ø6,8×23');
    expect(t({ thread: { ...M8, length: 16 } })).toBe('M8×16/Ø6,8');
    expect(t({ depth: 20, thread: { ...M8, length: null } })).toBe('M8×20');
    expect(t({ d: 9, head: { kind: 'bore', d: 15, depth: 8.6 } })).toBe('Ø9/Ø15×8,6');
    expect(t({ d: 9, head: { kind: 'sink', d: 17.9, depth: 4.45 } })).toBe('Ø9/Ø17,9×90°');
    expect(t({ depth: 28.6, thread: { ...M8, length: null }, head: { kind: 'bore', d: 15, depth: 8.6 } })).toBe('M8×20/Ø6,8×28,6/Ø15×8,6');
    expect(t({ depth: 20, thread: { ...M8, length: null }, head: { kind: 'sink', d: 10, depth: 1.6 } })).toBe('M8×20/Ø10×90°');
    expect(t({ kind: 'stud', d: 20, depth: 60, thread: { name: 'M20', d: 20, core: 17.3, length: 30 } })).toBe('M20×30');
    // Rysunek w centymetrach: rozmiary i tak są w milimetrach.
    expect(t({ d: 0.9, depth: 2 }, 10)).toBe('Ø9×20');
    expect(describeHole(f({ d: 6.8 }), 1, '.')).toBe('Ø6.8');
  });
});

describe('gwint na rzutach', () => {
  const view = (s: Shape, look: keyof typeof LOOKS): Projection => runJob(oc, { op: 'project', a: [at(s)], frame: LOOKS[look] }).projection!;
  const cut = (s: Shape, y: number): Projection => { const frame = sectionFrame(LOOKS.top, { x: 0, y: 1 }); return runJob(oc, { op: 'project', a: [at(s)], frame, cut: p(0, y, 0) }).projection!; };
  const arcs = (l: readonly Curve[], r: number) => l.filter((c) => c.t === 'arc' && Math.abs(c.r - r) < 1e-6);
  const sum = (l: readonly Curve[]) => l.reduce((n, c) => n + lengthOf(c), 0);
  const tapped = (length: number | null, depth: number | null) => drill(at(box(60, 40, 20)), { d: 6.8, depth, thread: { ...M8, length } }, { p: p(20, 20) });

  it('od strony wejścia: gruby okrąg rdzenia i cienkie 3/4 okręgu', () => {
    const t = view(tapped(null, null), 'top');
    expect(arcs(t.visible, 3.4)).toHaveLength(1);
    const thin = arcs(t.threads!.visible, 4);
    expect(sum(thin)).toBeCloseTo(4 * Math.PI * 1.5, 6);
    expect(t.threads!.hidden).toEqual([]);
    // Przerwa jest w prawej górnej ćwiartce.
    const c = thin[0] as Extract<Curve, { t: 'arc' }>;
    const covers = (deg: number) => { const a = (((deg * Math.PI) / 180 - c.a0) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI); return a <= c.sweep + 1e-9; };
    expect([45, 135, 225, 315].map(covers)).toEqual([false, true, true, true]);
  });

  it('od spodu otwór przelotowy widać tak samo, a nieprzelotowy jest niewidoczny', () => {
    expect(sum(view(tapped(null, null), 'bottom').threads!.visible)).toBeCloseTo(6 * Math.PI, 6);
    const blind = view(tapped(8, 14), 'bottom').threads!;
    expect(blind.visible).toEqual([]); expect(sum(blind.hidden)).toBeCloseTo(6 * Math.PI, 6);
    // Gwint krótszy od otworu przelotowego od spodu też jest schowany.
    expect(view(tapped(8, null), 'bottom').threads!.visible).toEqual([]);
  });

  it('z boku linie są niewidoczne, a na przekroju cienkie i widoczne, z grubą linią końca gwintu', () => {
    const side = view(tapped(8, 14), 'front');
    expect(side.threads!.visible).toEqual([]);
    expect(side.threads!.hidden.filter((c) => c.t === 'seg').map((c) => Math.round(lengthOf(c) * 1e6) / 1e6)).toEqual([8, 8]);
    const s = cut(tapped(8, 14), 20);
    const lines = s.threads!.visible.filter((c): c is Extract<Curve, { t: 'seg' }> => c.t === 'seg');
    expect(lines.map((c) => Math.round(Math.abs(c.a.x - 20) * 1e6) / 1e6)).toEqual([4, 4]);
    for (const c of lines) expect([c.a.y, c.b.y].sort((a, b) => a - b).map((y) => Math.round(y * 1e6) / 1e6)).toEqual([12, 20]);
    expect(s.threads!.hidden).toEqual([]);
    const end = s.visible.filter((c) => c.t === 'seg' && Math.abs(c.a.y - 12) < 1e-6 && Math.abs(c.b.y - 12) < 1e-6);
    expect(sum(end)).toBeCloseTo(8, 5);
  });

  it('przeskalowana bryła ma gwint na całej długości, a faza przycina cienką linię', () => {
    const s = drill(at(box(30, 20, 10), scale3(2)), { d: 6.8, depth: null, thread: { ...M8, length: null } }, { p: p(20, 20) });
    const frame = sectionFrame(LOOKS.top, { x: 0, y: 1 });
    const look = (x: Shape, m: Mat3D) => runJob(oc, { op: 'project', a: [at(x, m)], frame, cut: p(0, 20, 0) }).projection!.threads!.visible.filter((c) => c.t === 'seg').map((c) => Math.round(lengthOf(c) * 1e6) / 1e6);
    expect(look(s, scale3(2))).toEqual([20, 20]);
    const t = tapped(null, null);
    const top = t.edges.find((l) => l.length > 9 && l.every((q, k) => k % 3 !== 2 || Math.abs(q - 20) < 1e-6))!;
    const soft = runJob(oc, { op: 'chamfer', a: at(t), edges: [top], size: 1 }).shapes![0]!;
    expect(look(soft, I3)).toEqual([19.6, 19.6]);
  });

  it('przekrój obok otworu go nie pokazuje, a przez płytę przed nim zostawia ukryty', () => {
    const s = tapped(null, null);
    expect(cut(s, 30).threads).toEqual({ visible: [], hidden: [] });
    const behind = cut(s, 5);
    expect(behind.threads!.visible).toEqual([]);
    expect(behind.threads!.hidden.length).toBe(2);
    const front = cut(s, 35);
    expect(front.threads!.visible.length + front.threads!.hidden.length).toBe(0);
  });

  it('gwint zewnętrzny widać z boku mimo że leży pod powierzchnią', () => {
    const shaft: Shape = { ...cyl(10, 60), features: [{ kind: 'stud', at: p(0, 0, 60), dir: DOWN, d: 20, depth: 60, thread: { name: 'M20', d: 20, core: 17.3, length: 25 } }] };
    const f = view(shaft, 'front');
    const lines = f.threads!.visible.filter((c): c is Extract<Curve, { t: 'seg' }> => c.t === 'seg');
    expect(lines.map((c) => Math.round(Math.abs(c.a.x) * 100) / 100)).toEqual([8.65, 8.65]);
    expect(f.threads!.hidden).toEqual([]);
    expect(sum(f.visible.filter((c) => c.t === 'seg' && Math.abs(c.a.y - 35) < 1e-6 && Math.abs(c.b.y - 35) < 1e-6))).toBeCloseTo(20, 5);
    expect(sum(view(shaft, 'top').threads!.visible)).toBeCloseTo(8.65 * 1.5 * Math.PI, 5);
    expect(view(shaft, 'iso').threads).toEqual({ visible: [], hidden: [] });
    // Tuleja nasunięta na połowę gwintu zasłania tę połowę.
    const tube = runJob(oc, { op: 'subtract', a: [at(cyl(15, 15))], b: [at(cyl(10, 15))] }).shapes![0]!;
    const both = runJob(oc, { op: 'project', a: [at(shaft), at(tube, shift3(0, 0, 45))], frame: LOOKS.front }).projection!.threads!;
    expect(sum(both.visible)).toBeCloseTo(20, 1); expect(sum(both.hidden)).toBeCloseTo(30, 1);
  });

  it('bryły bez gwintów nie dostają pustych pól', () => {
    expect('threads' in view(box(10, 10, 10), 'top')).toBe(false);
    expect(frameOf({ look: 'top' })).toBe(LOOKS.top);
  });
});
