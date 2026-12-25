import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { describeHole } from '../src/document/features';
import type { Feature, Shape } from '../src/document/types';
import { I3, type Mat3D, type Vec3, shift3 } from '../src/geometry/mat3d';
import { runJob } from '../src/kernel/ops';
import type { HoleSpec, Placed } from '../src/kernel/protocol';

let oc: OpenCascadeInstance;
beforeAll(async () => { oc = await loadForNode(); }, 30000);
const box = (w: number, d: number, h: number) => runJob(oc, { op: 'box', w, d, h }).shapes![0]!;
const cyl = (r: number, h: number) => runJob(oc, { op: 'cylinder', r, h }).shapes![0]!;
const at = (s: Shape, m: Mat3D = I3): Placed => ({ brep: s.brep!, m, ...(s.features && { features: s.features }) });
const p = (x: number, y: number, z = 0): Vec3 => ({ x, y, z });
const DOWN = p(0, 0, -1);
const drill = (s: Shape, spec: HoleSpec, ...spots: { p: Vec3; dir?: Vec3 }[]) => runJob(oc, { op: 'hole', a: at(s), spec, spots: spots.map((x) => ({ p: x.p, dir: x.dir ?? DOWN })) }).shapes![0]!;
const run = (op: 'union' | 'subtract', a: Placed[], b: Placed[]) => runJob(oc, { op, a, b }).shapes![0]!;
const cut = (s: Shape, ...tools: [Shape, Mat3D][]) => run('subtract', [at(s)], tools.map(([x, m]) => at(x, m)));
/** Kształt bez wiedzy o otworach, tak jak z obcego pliku. */
const bare = ({ features: _, ...s }: Shape): Shape => s;
const find = (s: Shape): readonly Feature[] => runJob(oc, { op: 'recognize', a: at(s) }).features ?? [];
const say = (l: readonly Feature[], mm = 1) => l.map((f) => describeHole(f, mm, ',')).sort();
const M8 = { name: 'M8', d: 8, core: 6.8, length: null };
/** Obrót: oś z walca idzie wzdłuż x. */
const alongX = (x: number, y: number, z: number): Mat3D => [0, 1, 0, 0, 0, 1, 1, 0, 0, x, y, z];

describe('co jest otworem', () => {
  it('każdy rodzaj otworu wraca z tymi samymi wymiarami i tym samym miejscem', () => {
    const specs: HoleSpec[] = [{ d: 9, depth: null }, { d: 9, depth: 12 }, { d: 9, depth: null, head: { kind: 'bore', d: 15, depth: 8.6 } }, { d: 9, depth: 16, head: { kind: 'sink', d: 17.9, depth: 4.45 } }, { d: 6.8, depth: 14, thread: M8 }];
    for (const spec of specs) {
      const s = drill(box(60, 40, 20), spec, { p: p(20, 15) });
      const [f, ...more] = find(bare(s));
      const { thread: _, ...own } = s.features![0]!;
      expect(more).toEqual([]);
      expect(f).toMatchObject({ kind: 'hole', id: 1, d: expect.closeTo(own.d, 6), depth: own.depth === null ? null : expect.closeTo(own.depth, 6), at: { x: expect.closeTo(20, 6), y: expect.closeTo(15, 6), z: expect.closeTo(20, 6) }, dir: { z: expect.closeTo(-1, 9) } });
      expect(f!.thread).toBeUndefined();
      expect(say([f!])).toEqual(say([own]));
    }
  });

  it('po zapisie do STEP i odczycie otwory są od razu na liście', () => {
    let s = drill(box(60, 40, 20), { d: 9, depth: null, head: { kind: 'bore', d: 15, depth: 8.6 } }, { p: p(12, 10) }, { p: p(48, 10) });
    s = drill(s, { d: 6.8, depth: 14, thread: M8 }, { p: p(30, 28) });
    s = drill(s, { d: 5, depth: 10 }, { p: p(30, 0, 10), dir: p(0, 1) });
    const { text } = runJob(oc, { op: 'stepOut', a: [at(s)], toMm: 1 });
    const back = runJob(oc, { op: 'stepIn', text: text!, fromMm: 1 }).shapes![0]!;
    expect(say(back.features!)).toEqual(['Ø5×10', 'Ø6,8×14', 'Ø9/Ø15×8,6', 'Ø9/Ø15×8,6']);
    // Rysunek w calach: ta sama część, te same milimetry w opisie.
    const inch = runJob(oc, { op: 'stepIn', text: text!, fromMm: 25.4 }).shapes![0]!;
    expect(say(inch.features!, 25.4)).toEqual(say(back.features!));
  });

  it('faza na krawędzi nie jest pogłębieniem, a szeroki stożek 90° tak', () => {
    const s = drill(box(60, 40, 20), { d: 8, depth: null }, { p: p(20, 15) });
    const ring = s.edges.find((l) => l.length > 9 && l.every((q, k) => k % 3 !== 2 || Math.abs(q - 20) < 1e-6))!;
    const soft = (size: number) => runJob(oc, { op: 'chamfer', a: at(bare(s)), edges: [ring], size }).shapes![0]!;
    expect(say(find(soft(1)))).toEqual(['Ø8']); expect(find(soft(1))[0]!.at.z).toBeCloseTo(20, 6);
    expect(say(find(soft(4)))).toEqual(['Ø8/Ø16×90°']);
  });

  it('przez kilka ścian to jeden otwór, a dwa ślepe z przeciwnych stron to dwa', () => {
    const u = cut(box(60, 40, 40), [box(60, 20, 20), shift3(0, 10, 10)]);
    const one = find(bare(drill(u, { d: 8, depth: null }, { p: p(20, 20) })));
    expect(say(one)).toEqual(['Ø8']); expect(one[0]!.walls).toEqual([[expect.closeTo(30, 6), expect.closeTo(40, 6)]]);
    const b = box(60, 40, 40);
    const two = find(bare(drill(drill(b, { d: 8, depth: 10 }, { p: p(20, 20) }), { d: 8, depth: 12 }, { p: p(20, 20), dir: p(0, 0, 1) })));
    expect(say(two)).toEqual(['Ø8×10', 'Ø8×12']);
    expect(two.find((f) => f.dir.z > 0)!.at.z).toBeCloseTo(0, 6);
  });

  it('otwór stopniowany: pogłębienie należy do najbliższego walca, reszta to osobne otwory', () => {
    // Od góry Ø30×5, potem Ø20 do 15, dalej Ø10 na wylot.
    const s = cut(box(60, 60, 40), [cyl(15, 5), shift3(30, 30, 35)], [cyl(10, 10), shift3(30, 30, 25)], [cyl(5, 40), shift3(30, 30, 0)]);
    expect(say(find(s))).toEqual(['Ø10/Ø20×10', 'Ø30×5']);
    // Pogłębienie z obu stron.
    const both = cut(box(60, 60, 40), [cyl(10, 8), shift3(30, 30, 32)], [cyl(9, 6), shift3(30, 30, 0)], [cyl(5, 40), shift3(30, 30, 0)]);
    expect(say(find(both))).toEqual(['Ø10/Ø20×8', 'Ø18×6']);
  });

  it('pogłębienie stożkowe na wałku', () => {
    const s = drill(cyl(20, 100), { d: 6.5, depth: null, head: { kind: 'sink', d: 13, depth: 3.25 } }, { p: p(0, 0, 40), dir: p(0, 1) });
    expect(say(find(bare(s)))).toEqual(['Ø6,5/Ø13×90°']);
  });

  it('pogłębienie walcowe na wałku poza jego środkiem', () => {
    const s = drill(cyl(20, 100), { d: 6, depth: 14.5, head: { kind: 'bore', d: 9.6, depth: 4 } }, { p: p(4, 0, 40), dir: p(0, 1) });
    expect(say(s.features!)).toEqual(['Ø6×14,5/Ø9,6×4']); expect(say(find(bare(s)))).toEqual(['Ø6×14,5/Ø9,6×4']);
  });

  it('wiertło, które po drodze żłobi niższy stopień: wejście jest w ścianie, a nie na początku wyżłobienia', () => {
    const l = cut(box(60, 40, 40), [box(30, 40, 20), shift3(0, 0, 20)]);
    const s = drill(l, { d: 8, depth: 13.5 }, { p: p(0, 20, 23), dir: p(1, 0) });
    expect(say(s.features!)).toEqual(['Ø8×13,5']); expect(say(find(bare(s)))).toEqual(['Ø8×13,5']);
    expect(find(bare(s))[0]!.at.x).toBeCloseTo(30, 6);
  });

  it('dwa podtoczenia połączone węższym otworem to nie jeden otwór przez dwie ściany', () => {
    const s = cut(box(60, 60, 40), [cyl(10, 4), shift3(30, 30, 36)], [cyl(10, 4), shift3(30, 30, 0)], [cyl(3, 40), shift3(30, 30, 0)]);
    // Ø20 jest więcej niż trzy razy szerszy, więc nie jest pogłębieniem Ø6.
    expect(say(find(s))).toEqual(['Ø20×4', 'Ø20×4', 'Ø6']);
  });

  it('wiercony z drugiej strony grubszym wiertłem: stożek należy do grubszego otworu', () => {
    const b = drill(box(60, 60, 40), { d: 16, depth: 20 }, { p: p(30, 30), dir: p(0, 0, 1) });
    const s = bare(drill(b, { d: 6, depth: null }, { p: p(30, 30) }));
    const list = find(s);
    expect(say(list)).toEqual(['Ø16×20', 'Ø6']);
    // Usunięcie cienkiego zostawia gruby otwór z płaskim końcem stożka, a grubego: cienki na wylot.
    const known = { ...s, features: list };
    const id = (t: string) => list.find((f) => say([f])[0] === t)!.id!;
    const thin = runJob(oc, { op: 'hole', a: at(known), spots: [], drop: [id('Ø6')] }).shapes![0]!;
    expect(say(thin.features!)).toEqual(['Ø16×20']); expect(thin.volume!).toBeGreaterThan(s.volume!); expect(thin.volume!).toBeLessThan(b.volume! + 60);
    const thick = runJob(oc, { op: 'hole', a: at(known), spots: [], drop: [id('Ø16×20')] }).shapes![0]!;
    expect(say(thick.features!)).toEqual(['Ø6']);
    expect(thick.volume!).toBeCloseTo(60 * 60 * 40 - Math.PI * 9 * 40, 1);
  });

  it('płaskie dno zostaje płaskie po zmianie, a stożkowe stożkowe', () => {
    const b = box(60, 60, 40);
    const s = cut(b, [cyl(6, 15), shift3(30, 30, 25)]);
    const list = find(s);
    expect(list).toMatchObject([{ depth: expect.closeTo(15, 6), flat: true }]);
    const f = list[0]!;
    const next = runJob(oc, { op: 'hole', a: at({ ...s, features: list }), spec: { d: 14, depth: 20, flat: true }, spots: [{ id: f.id!, p: f.at, dir: f.dir }] }).shapes![0]!;
    expect(next.volume!).toBeCloseTo(b.volume! - Math.PI * 49 * 20, 2); expect(next.features).toMatchObject([{ d: 14, flat: true }]);
    expect(find(bare(drill(b, { d: 12, depth: 15 }, { p: p(30, 30) })))[0]!.flat).toBeUndefined();
    // Sąsiad z płaskim dnem nie dostaje stożka, gdy krzyżujący się z nim otwór znika.
    const cross = cut(s, [cyl(3, 80), alongX(-10, 30, 30)]);
    const two = find(cross);
    const gone = runJob(oc, { op: 'hole', a: at({ ...cross, features: two }), spots: [], drop: [two.find((x) => x.d < 7)!.id!] }).shapes![0]!;
    expect(gone.volume!).toBeCloseTo(s.volume!, 2); expect(gone.features).toMatchObject([{ d: 12, flat: true }]);
  });

  it('krzyżujące się i na powierzchni wałka', () => {
    const shaft = drill(cyl(20, 100), { d: 8, depth: null }, { p: p(0, 0, 40), dir: p(0, 1) });
    expect(say(find(bare(shaft)))).toEqual(['Ø8']);
    const deep = drill(cyl(20, 100), { d: 6, depth: 10 }, { p: p(0, -50, 40), dir: p(0, 1) });
    expect(say(find(bare(deep)))).toEqual(['Ø6×10']);
    const x = drill(drill(box(60, 40, 20), { d: 9, depth: null }, { p: p(20, 20) }), { d: 6, depth: null }, { p: p(20, 0, 10), dir: p(0, 1) });
    expect(say(find(bare(x)))).toEqual(['Ø6', 'Ø9']);
  });
});

describe('co nie jest otworem', () => {
  it('rowek, naroża kieszeni, wycięcie na krawędzi, kanałek i zamknięta komora', () => {
    const b = box(60, 40, 20);
    const slot = cut(b, [cyl(4, 20), shift3(20, 20, 0)], [cyl(4, 20), shift3(35, 20, 0)], [box(15, 8, 20), shift3(20, 16, 0)]);
    const pocket = cut(b, [box(30, 20, 10), shift3(15, 10, 10)]);
    const corners = pocket.edges.filter((l) => l.length === 6 && Math.abs(l[2]! - l[5]!) > 9 && l[0]! > 1 && l[0]! < 59 && l[1]! > 1 && l[1]! < 39);
    expect(corners).toHaveLength(4);
    const round = runJob(oc, { op: 'fillet', a: at(pocket), edges: corners, size: 4 }).shapes![0]!;
    const notch = cut(b, [cyl(6, 20), shift3(0, 20, 0)]);
    const hollow = cut(b, [cyl(5, 10), shift3(30, 20, 5)]);
    for (const [name, s] of [['rowek', slot], ['naroża', round], ['krawędź', notch], ['komora', hollow]] as const) expect([name, say(find(s))]).toEqual([name, []]);
    // Kanałek w środku otworu nie dodaje otworu, a sam otwór zostaje jeden.
    const groove = cut(box(60, 60, 40), [cyl(10, 40), shift3(30, 30, 0)], [cyl(13, 4), shift3(30, 30, 18)]);
    expect(say(find(groove))).toEqual(['Ø20']);
    // Zewnętrzny walec to wałek.
    expect(find(cyl(10, 30))).toEqual([]);
  });

  it('otworów, które program już zna, nie dodaje drugi raz', () => {
    const s = drill(box(60, 40, 20), { d: 6.8, depth: null, thread: M8, head: { kind: 'bore', d: 12, depth: 4 } }, { p: p(20, 15) });
    const more = cut(s, [cyl(4, 60), alongX(0, 30, 10)]);
    const list = find(more);
    expect(say(list)).toEqual(['M8/Ø12×4', 'Ø8']);
    expect(list.map((f) => f.id)).toEqual([1, 2]); expect(list[1]!.dir.x).not.toBe(0);
  });
});

describe('rozpoznane otwory są zwykłymi otworami', () => {
  it('zmiana szerszego stopnia, gdy na osi jest już węższy otwór', () => {
    // Dolna półka ceownika ma od góry podtoczenie Ø20×4 i otwór Ø5; górna półka ma tylko Ø5.
    const u = cut(box(60, 60, 60), [box(60, 40, 30), shift3(0, 10, 20)], [cyl(2.5, 60), shift3(30, 30, 0)], [cyl(10, 4), shift3(30, 30, 16)]);
    const list = find(u);
    expect(say(list)).toEqual(['Ø20×4', 'Ø5']);
    const f = list.find((x) => x.d > 6)!;
    const next = runJob(oc, { op: 'hole', a: at({ ...u, features: list }), spec: { d: 24, depth: 5, flat: true }, spots: [{ id: f.id!, p: f.at, dir: f.dir }] }).shapes![0]!;
    // Górna półka zostaje nietknięta.
    expect(next.volume!).toBeCloseTo(u.volume! + Math.PI * (100 - 6.25) * 4 - Math.PI * (144 - 6.25) * 5, 1);
    expect(say(next.features!)).toEqual(['Ø24×5', 'Ø5']);
  });

  it('daje się je usunąć i zmienić', () => {
    const b = box(60, 40, 20);
    const s = bare(drill(b, { d: 9, depth: null, head: { kind: 'bore', d: 15, depth: 8.6 } }, { p: p(20, 15) }, { p: p(45, 15) }));
    const known = { ...s, features: find(s) };
    const gone = runJob(oc, { op: 'hole', a: at(known), spots: [], drop: [1, 2] }).shapes![0]!;
    expect(gone.volume!).toBeCloseTo(b.volume!, 3); expect(gone.edges).toHaveLength(b.edges.length);
    const f = known.features[0]!;
    const next = runJob(oc, { op: 'hole', a: at(known), spec: { d: 6.8, depth: null, thread: M8 }, spots: [{ id: f.id!, p: f.at, dir: f.dir }] }).shapes![0]!;
    expect(say(next.features!)).toEqual(['M8', 'Ø9/Ø15×8,6']);
  });
});
