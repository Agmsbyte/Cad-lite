import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { describeHole, withIds } from '../src/document/features';
import { LOOKS, sectionFrame } from '../src/document/looks';
import type { Feature, Shape } from '../src/document/types';
import { type Curve, lengthOf } from '../src/geometry/curves';
import { I3, type Mat3D, type Vec3, shift3 } from '../src/geometry/mat3d';
import { runJob } from '../src/kernel/ops';
import { type HoleSpec, KernelError, type Placed } from '../src/kernel/protocol';

let oc: OpenCascadeInstance;
beforeAll(async () => { oc = await loadForNode(); }, 30000);
const box = (w: number, d: number, h: number) => runJob(oc, { op: 'box', w, d, h }).shapes![0]!;
const cyl = (r: number, h: number) => runJob(oc, { op: 'cylinder', r, h }).shapes![0]!;
const at = (s: Shape, m: Mat3D = I3): Placed => ({ brep: s.brep!, m, ...(s.features && { features: s.features }) });
const p = (x: number, y: number, z = 0): Vec3 => ({ x, y, z });
const DOWN = p(0, 0, -1);
const M8 = { name: 'M8', d: 8, core: 6.8 };
const tapped: HoleSpec = { d: 6.8, depth: null, thread: { ...M8, length: null } };
const drill = (s: Shape, spec: HoleSpec, ...spots: { p: Vec3; dir?: Vec3 }[]) => runJob(oc, { op: 'hole', a: at(s), spec, spots: spots.map((x) => ({ p: x.p, dir: x.dir ?? DOWN })) }).shapes![0]!;
const drop = (s: Shape, ...ids: number[]) => runJob(oc, { op: 'hole', a: at(s), spots: [], drop: ids }).shapes![0]!;
const change = (s: Shape, id: number, spec: HoleSpec, to?: Vec3) => { const f = s.features!.find((x) => x.id === id)!; return runJob(oc, { op: 'hole', a: at(s), spec, spots: [{ id, p: to ?? f.at, dir: f.dir }] }).shapes![0]!; };
const run = (op: 'union' | 'subtract', a: Placed[], b: Placed[]) => runJob(oc, { op, a, b }).shapes![0]!;
const say = (f: Feature) => describeHole(f, 1, ',');
const V = (d: number, h: number) => (Math.PI * d * d * h) / 4;
/** Bryła wygląda dokładnie tak jak przed wierceniem. */
const same = (a: Shape, b: Shape, name = '') => { expect([name, a.edges.length]).toEqual([name, b.edges.length]); expect(Math.abs(a.volume! / b.volume! - 1)).toBeLessThan(1e-6); expect(Math.abs(a.area! / b.area! - 1)).toBeLessThan(1e-6); };
const ring = (s: Shape, z: number, r: number, x: number, y: number) => s.edges.find((l) => l.length > 9 && l.every((q, k) => k % 3 !== 2 || Math.abs(q - z) < 1e-6) && Math.abs(Math.hypot(l[0]! - x, l[1]! - y) - r) < 1e-6)!;

describe('numery otworów', () => {
  it('każdy ma swój i zachowuje go po innych operacjach', () => {
    const s = drill(box(60, 40, 20), tapped, { p: p(10, 10) }, { p: p(50, 10) }, { p: p(10, 30) });
    expect(s.features!.map((f) => f.id)).toEqual([1, 2, 3]);
    const cut = run('subtract', [at(s)], [at(box(20, 20, 20))]);
    expect(cut.features!.map((f) => [f.id, f.at.x, f.at.y])).toEqual([[2, 50, 10], [3, 10, 30]]);
    expect(drill(cut, tapped, { p: p(30, 20) }).features!.map((f) => f.id)).toEqual([2, 3, 4]);
    // Dwie bryły z tymi samymi numerami: druga dostaje nowe.
    const both = run('union', [at(s)], [at(s, shift3(60, 0, 0))]);
    expect(new Set(both.features!.map((f) => f.id)).size).toBe(6);
    expect(both.features!.filter((f) => f.at.x < 60).map((f) => f.id)).toEqual([1, 2, 3]);
  });

  it('bryła z pliku bez numerów dostaje je po kolei', () => {
    const f = { kind: 'hole', at: p(0, 0), dir: DOWN, d: 5, depth: null } as const;
    expect(withIds([f, { ...f, id: 1 }, f]).map((x) => x.id)).toEqual([2, 1, 3]);
    const list = withIds([f, { ...f, id: 1 }]);
    expect(withIds(list)).toBe(list);
  });
});

describe('usuwanie', () => {
  it('każdy rodzaj otworu znika bez śladu', () => {
    const b = box(60, 40, 20);
    const specs: [string, HoleSpec][] = [['na wylot', { d: 9, depth: null }], ['ślepy', { d: 9, depth: 12 }], ['gwint', { ...tapped, depth: 14 }], ['pod łeb', { d: 9, depth: null, head: { kind: 'bore', d: 15, depth: 8.6 } }], ['stożek', { d: 9, depth: 15, head: { kind: 'sink', d: 17.9, depth: 4.45 } }]];
    for (const [name, spec] of specs) { const s = drop(drill(b, spec, { p: p(20, 20) }), 1); same(s, b, name); expect(s.features).toBeUndefined(); }
  });

  it('razem z fazą albo zaokrągleniem z obu stron', () => {
    const b = box(60, 40, 20);
    const s = drill(b, { d: 9, depth: null }, { p: p(20, 20) });
    for (const op of ['chamfer', 'fillet'] as const) same(drop(runJob(oc, { op, a: at(s), edges: [ring(s, 20, 4.5, 20, 20), ring(s, 0, 4.5, 20, 20)], size: 1 }).shapes![0]!, 1), b, op);
  });

  it('na powierzchni wałka z każdej strony, także na szwie walca', () => {
    const shaft = cyl(20, 100);
    for (const [name, dir] of [['przód', p(0, 1)], ['tył', p(0, -1)], ['lewa', p(1, 0)], ['prawa', p(-1, 0)]] as const) for (const depth of [10, null]) {
      const s = drill(shaft, { d: 8, depth }, { p: p(0, 0, 40), dir });
      expect(s.volume!).toBeLessThan(shaft.volume! - 400);
      same(drop(s, 1), shaft, `${name} ${depth}`);
    }
  });

  it('jeden z kilku zostawia pozostałe, a wszystkie naraz też się da', () => {
    const b = box(60, 40, 20);
    const s = drill(b, tapped, { p: p(10, 10) }, { p: p(50, 10) }, { p: p(10, 30) });
    const less = drop(s, 2);
    expect(less.features!.map((f) => f.id)).toEqual([1, 3]);
    expect(less.volume!).toBeCloseTo(b.volume! - 2 * V(6.8, 20), 2);
    same(drop(s, 1, 2, 3), b);
  });

  it('otwory, które się krzyżują, usuwa się osobno', () => {
    const b = box(60, 40, 20);
    const only = drill(b, { d: 6, depth: null }, { p: p(20, 0, 10), dir: p(0, 1) });
    const [down, across] = [drill(b, { d: 9, depth: null }, { p: p(20, 20) }), only];
    const s = drill(down, { d: 6, depth: null }, { p: p(20, 0, 10), dir: p(0, 1) });
    expect(s.features).toHaveLength(2);
    same(drop(s, 1), across, 'pionowy'); same(drop(s, 2), down, 'poprzeczny'); same(drop(s, 1, 2), b, 'oba');
    // Ten sam promień: walce przenikają się bez zapasu.
    const twin = drill(only, { d: 6, depth: null }, { p: p(20, 20) });
    same(drop(twin, 2), only, 'równe');
  });

  it('otwór wychodzący za krawędź', () => {
    const b = box(60, 40, 20);
    same(drop(drill(b, { d: 9, depth: null }, { p: p(2, 20) }), 1), b, 'na wylot');
    same(drop(drill(b, { d: 9, depth: 8 }, { p: p(2, 20) }), 1), b, 'ślepy');
  });

  it('przez dwie ściany: jeden otwór, który znika w obu', () => {
    const u = run('subtract', [at(box(60, 40, 40))], [at(box(60, 20, 20), shift3(0, 10, 10))]);
    const s = drill(u, tapped, { p: p(20, 20) });
    expect(s.features).toHaveLength(1);
    expect(s.features![0]).toMatchObject({ depth: null, reach: expect.closeTo(10, 6), walls: [[expect.closeTo(30, 6), expect.closeTo(40, 6)]] });
    same(drop(s, 1), u);
    // Gwint widać w obu ścianach, a w przerwie między nimi nie.
    const cut = runJob(oc, { op: 'project', a: [at(s)], frame: sectionFrame(LOOKS.top, { x: 0, y: 1 }), cut: p(0, 20, 0) }).projection!;
    const long = cut.threads!.visible.filter((c): c is Extract<Curve, { t: 'seg' }> => c.t === 'seg').map((c) => Math.round(lengthOf(c) * 1e6) / 1e6);
    expect(long).toEqual([10, 10, 10, 10]);
    // Osobny otwór w dolnej ścianie nie należy do górnego.
    const two = drill(drill(u, { d: 6.8, depth: 10 }, { p: p(20, 20) }), { d: 6.8, depth: 10 }, { p: p(20, 20), dir: p(0, 0, 1) });
    expect(two.features!.map((f) => f.walls)).toEqual([undefined, undefined]);
  });

  it('gdy się nie da, bryła zostaje i jest powód', () => {
    // Otwór w wewnętrznym narożu: jego ściana przechodzi w ścianę kieszeni.
    const l = run('subtract', [at(box(60, 40, 40))], [at(box(30, 40, 20), shift3(0, 0, 20))]);
    const s = drill(l, { d: 10, depth: 30 }, { p: p(32, 20) });
    let out: Shape | null = null;
    try { out = drop(s, 1); } catch (e) { expect(e).toBeInstanceOf(KernelError); expect((e as Error).message).toContain('zasypać'); }
    if (out) same(out, l);
    expect(() => drop(s, 7)).toThrow(KernelError);
  });
});

describe('zmiana', () => {
  it('inny rozmiar, głębokość i pogłębienie w tym samym miejscu, z tym samym numerem', () => {
    const b = box(60, 40, 20);
    const s = drill(b, { ...tapped, head: { kind: 'bore', d: 15, depth: 8.6 } }, { p: p(20, 20) }, { p: p(45, 20) });
    const next = change(s, 1, { d: 5, depth: 12, thread: { name: 'M6', d: 6, core: 5, length: 8 } });
    expect(next.features!.map((f) => [f.id, say(f)])).toEqual([[1, 'M6×8/Ø5×12'], [2, 'M8/Ø15×8,6']]);
    expect(next.volume!).toBeCloseTo(b.volume! - V(15, 8.6) - V(6.8, 11.4) - V(5, 12) - V(5, 2.5 / Math.tan(Math.PI / 3)) / 3, 2);
  });

  it('w przeskalowanej i przesuniętej bryle wymiary są w jednostkach rysunku', () => {
    const m: Mat3D = [2, 0, 0, 0, 2, 0, 0, 0, 2, 100, 0, 0];
    const s = runJob(oc, { op: 'hole', a: at(box(30, 20, 10), m), spec: { d: 9, depth: null }, spots: [{ p: p(120, 20), dir: DOWN }] }).shapes![0]!;
    const next = runJob(oc, { op: 'hole', a: at(s, m), spec: { d: 11, depth: null }, spots: [{ id: 1, p: p(130, 20, 20), dir: DOWN }] }).shapes![0]!;
    expect(next.features).toMatchObject([{ id: 1, d: 5.5, at: { x: expect.closeTo(15, 6), y: expect.closeTo(10, 6) } }]);
    expect(next.volume! * 8).toBeCloseTo(48000 - V(11, 20), 2);
  });

  it('przesunięcie na niższy stopień zaczyna otwór na jego powierzchni, a nie nad nim', () => {
    const l = run('subtract', [at(box(60, 40, 40))], [at(box(30, 40, 20), shift3(0, 0, 20))]);
    const s = drill(l, { d: 6, depth: 10 }, { p: p(45, 20) });
    const next = change(s, 1, { d: 6, depth: 10 }, p(15, 20, 40));
    expect(next.features).toMatchObject([{ id: 1, at: { x: expect.closeTo(15, 6), z: expect.closeTo(20, 6) } }]);
    expect(next.volume!).toBeCloseTo(s.volume!, 2);
  });

  it('otwór pod nawisem zmienia się bez ruszania tego, co jest nad nim', () => {
    const u = run('subtract', [at(box(60, 40, 40))], [at(box(60, 20, 20), shift3(0, 10, 10))]);
    const s = { ...drill(u, { d: 6, depth: 8 }, { p: p(20, 20) }) };
    // Taki sam otwór w dolnej półce, zapisany jako cecha.
    const low = run('subtract', [at(u)], [at(cyl(3, 5), shift3(20, 20, 5))]);
    const f: Feature = { kind: 'hole', at: p(20, 20, 10), dir: DOWN, d: 6, depth: 5, id: 1 };
    const next = runJob(oc, { op: 'hole', a: { ...at(low), features: [f] }, spec: { d: 8, depth: null }, spots: [{ id: 1, p: f.at, dir: DOWN }] }).shapes![0]!;
    expect(next.volume!).toBeCloseTo(u.volume! - V(8, 10), 2);
    expect(s.features).toHaveLength(1);
  });

  it('powiększenie działa też tam, gdzie otworu nie da się zasypać', () => {
    const l = run('subtract', [at(box(60, 40, 40))], [at(box(30, 40, 20), shift3(0, 0, 20))]);
    const s = drill(l, { d: 10, depth: 30 }, { p: p(32, 20) });
    const next = change(s, 1, { d: 12, depth: 32 });
    expect(next.volume!).toBeLessThan(s.volume!); expect(next.features).toMatchObject([{ id: 1, d: 12 }]);
  });

  it('nowe miejsce poza bryłą odpada', () => {
    const s = drill(box(60, 40, 20), tapped, { p: p(20, 20) });
    expect(() => change(s, 1, tapped, p(90, 20, 20))).toThrow(/nie ma materiału/);
  });

  it('wielka płyta: zmiana stu otworów naraz trwa rozsądnie długo', () => {
    const spots = Array.from({ length: 100 }, (_, i) => ({ p: p(20 + 40 * (i % 10), 20 + 40 * Math.floor(i / 10)) }));
    const s = drill(box(400, 400, 20), tapped, ...spots);
    const t = performance.now();
    const next = runJob(oc, { op: 'hole', a: at(s), spec: { d: 5, depth: null }, spots: s.features!.map((f) => ({ id: f.id!, p: f.at, dir: f.dir })) }).shapes![0]!;
    expect(next.features).toHaveLength(100); expect(next.volume!).toBeCloseTo(400 * 400 * 20 - 100 * V(5, 20), 1);
    expect(performance.now() - t).toBeLessThan(9000);
  }, 30000);
});


describe('trudne miejsca', () => {
  it('w wałku poza środkiem głębokość liczy się od powierzchni na osi otworu', () => {
    const s = drill(cyl(20, 60), { d: 6, depth: 10 }, { p: p(12, -50, 30), dir: p(0, 1) });
    expect(say(s.features![0]!)).toBe('Ø6×10'); expect(s.features![0]!.at.y).toBeCloseTo(-16, 6);
    const other = drill(s, { d: 3, depth: 5 }, { p: p(0, 0) });
    expect(say(other.features![0]!)).toBe('Ø6×10');
  });

  it('otwór nieprzelotowy, który trafia w inny, zachowuje swoją głębokość', () => {
    const b = box(60, 40, 20);
    const s = drill(drill(b, { d: 10, depth: null }, { p: p(20, 0, 10), dir: p(0, 1) }), { d: 6, depth: 10 }, { p: p(20, 20) });
    expect(s.features!.map(say)).toEqual(['Ø10', 'Ø6×10']);
    same(drop(s, 1), drill(b, { d: 6, depth: 10 }, { p: p(20, 20) }));
  });

  it('sam czubek wiertła po drugiej stronie nie robi z otworu przelotowego', () => {
    const b = box(60, 40, 20);
    const s = drill(b, { d: 11, depth: 17 }, { p: p(20, 20) });
    expect(say(s.features![0]!)).toBe('Ø11×17'); same(drop(s, 1), b);
  });

  it('otwór wiercony z dna innego zostaje otwarty, gdy tamten znika', () => {
    const b = box(60, 40, 40);
    const groove = drill(b, { d: 12, depth: null }, { p: p(0, 20, 36), dir: p(1, 0) });
    const s = drill(groove, { d: 5, depth: 10 }, { p: p(30, 20) });
    expect(s.features![1]!.at.z).toBeCloseTo(30, 6);
    const f = drop(s, 1);
    expect(f.features!.map(say)).toEqual(['Ø5×20']); expect(f.features![0]!.at.z).toBeCloseTo(40, 6);
  });

  it('szerokie wiertło obok nadlewu ścina jego bok, a usunięcie otworu to naprawia', () => {
    const flange = run('union', [at(cyl(30, 12))], [at(cyl(15, 40))]);
    const s = drill(flange, { d: 9.5, depth: null, head: { kind: 'bore', d: 16, depth: 5 } }, { p: p(22, 0) });
    expect(say(s.features![0]!)).toBe('Ø9,5/Ø16×5');
    const f = drop(s, 1);
    expect(Math.abs(f.volume! / flange.volume! - 1)).toBeLessThan(1e-6);
  });

  it('pogłębienie stożkowe na wałku znika w całości, razem z kołnierzem nad stożkiem', () => {
    const shaft = cyl(20, 100);
    for (const [name, spot] of [['środkiem', { p: p(0, 0, 40), dir: p(0, 1) }], ['z boku', { p: p(10, 0, 40), dir: p(0, 1) }], ['po szwie', { p: p(0, 4.5, 40), dir: p(-1, 0) }]] as const) {
      const s = drill(shaft, { d: 6.5, depth: 15, head: { kind: 'sink', d: 13, depth: 3.25 } }, spot);
      expect([name, say(s.features![0]!)]).toEqual([name, 'Ø6,5×15/Ø13×90°']);
      const f = drop(s, 1);
      expect([name, Math.abs(f.volume! / shaft.volume! - 1) < 1e-5]).toEqual([name, true]);
    }
  });

  it('w kuli i przez kulistą komorę', () => {
    const ball = runJob(oc, { op: 'sphere', r: 20 }).shapes![0]!;
    for (const [name, dir] of [['z góry', DOWN], ['z boku', p(0, 1)], ['po szwie', p(-1, 0)]] as const) for (const depth of [null, 12]) {
      const s = drill(ball, { d: 6, depth }, { p: p(0, 0), dir });
      const f = drop(s, 1);
      expect([name, depth, Math.abs(f.volume! / ball.volume! - 1) < 1e-5]).toEqual([name, depth, true]);
    }
    const socket = run('subtract', [at(box(60, 60, 60))], [at(ball, shift3(30, 30, 30))]);
    const s = drill(socket, { d: 8, depth: null }, { p: p(0, 30, 30), dir: p(1, 0) });
    expect(Math.abs(drop(s, 1).volume! / socket.volume! - 1)).toBeLessThan(1e-5);
  }, 20000);

  it('otwór, który zahacza o kieszeń albo przechodzi przez stopień', () => {
    const u = run('subtract', [at(box(60, 40, 40))], [at(box(60, 20, 20), shift3(0, 10, 10))]);
    same(drop(drill(u, { d: 6, depth: null }, { p: p(18, 0, 7.5), dir: p(0, 1) }), 1), u, 'dno kieszeni');
    const l = run('subtract', [at(box(60, 40, 40))], [at(box(30, 40, 20), shift3(0, 0, 20))]);
    same(drop(drill(l, { d: 10, depth: 30 }, { p: p(32, 20) }), 1), l, 'stopień');
    const flange = run('union', [at(cyl(30, 12))], [at(cyl(15, 40))]);
    const f = drop(drill(flange, { d: 10, depth: 8 }, { p: p(-1, -50, 36), dir: p(0, 1) }), 1);
    expect(Math.abs(f.volume! / flange.volume! - 1)).toBeLessThan(1e-6); expect(f.features).toBeUndefined();
    // Na czopie jest gładka łata, której na rzucie nie widać.
    const front = (x: Shape) => runJob(oc, { op: 'project', a: [at(x)], frame: LOOKS.front }).projection!;
    expect(front(f).visible.length + front(f).hidden.length).toBe(front(flange).visible.length + front(flange).hidden.length);
  });
});

describe('losowe otwory', () => {
  it('po usunięciu jednego zostaje taka bryła, jakby go nigdy nie było, albo jasna odmowa', () => {
    let seed = 20261225;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const half = (a: number, b: number) => Math.round((a + rnd() * (b - a)) * 2) / 2;
    const pick = <T,>(l: readonly T[]): T => l[Math.floor(rnd() * l.length)]!;
    const bases = [run('subtract', [at(box(60, 40, 40))], [at(box(60, 20, 20), shift3(0, 10, 10))]), run('union', [at(cyl(30, 12))], [at(cyl(15, 40))]), box(60, 40, 20)];
    const dirs = [DOWN, p(0, 0, 1), p(0, 1), p(1, 0), p(-1, 0)];
    let [good, refused] = [0, 0];
    for (let n = 0; n < 24; n++) {
      const base = pick(bases);
      const round = base === bases[1];
      const list = [0, 1].map(() => ({ spec: { d: half(3, 10), depth: rnd() < 0.5 ? null : half(6, 20) }, p: round ? p(half(-22, 22), half(-22, 22), half(3, 30)) : p(half(0, 60), half(0, 40), half(0, 40)), dir: pick(dirs) }));
      let s = base; let want = base;
      try { for (const h of list) s = drill(s, h.spec, h); want = drill(base, list[1]!.spec, list[1]!); } catch { continue; }
      if (s.features?.length !== 2 || s.features[1]!.at.x !== want.features![0]!.at.x || s.features[1]!.at.y !== want.features![0]!.at.y || s.features[1]!.at.z !== want.features![0]!.at.z) continue;
      let out: Shape;
      try { out = drop(s, 1); } catch (e) { expect((e as Error).message).toContain('zasypać'); refused++; continue; }
      expect([JSON.stringify(list), Math.abs(out.volume! / want.volume! - 1) < 2e-5]).toEqual([JSON.stringify(list), true]);
      good++;
    }
    expect(good).toBeGreaterThan(10); expect(refused).toBeLessThan(3);
  }, 60000);
});
