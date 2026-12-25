import { beforeAll, describe, expect, it } from 'vitest';
import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { loadForNode, patchLoader } from '../scripts/occt';
import type { Shape } from '../src/document/types';
import { LOOKS } from '../src/document/looks';
import { type Curve, type Path, bulgeOf, lengthOf, pathCurves, signedArea } from '../src/geometry/curves';
import { I3, type Mat3D, mul3, scale3, shift3 } from '../src/geometry/mat3d';
import { type Vec, v } from '../src/geometry/vec';
import { runJob } from '../src/kernel/ops';
import { type Job, KernelError, type Placed, type Profile } from '../src/kernel/protocol';

let oc: OpenCascadeInstance;
beforeAll(async () => { oc = await loadForNode(); }, 30000);

const poly = (...p: [number, number][]): Path => ({ closed: true, pts: p.map(([x, y]) => v(x, y)) });
const rect = (x: number, y: number, w: number, h: number) => poly([x, y], [x + w, y], [x + w, y + h], [x, y + h]);
const disc = (x: number, y: number, r: number): Path => ({ closed: true, pts: [{ x: x + r, y, bulge: bulgeOf(Math.PI) }, { x: x - r, y, bulge: bulgeOf(Math.PI) }] });
const profile = (outer: Path, ...holes: Path[]): Profile => ({ outer, holes });
const make = (job: Job): Shape => { const s = runJob(oc, job).shapes!; expect(s).toHaveLength(1); return s[0]!; };
const at = (s: Shape, m: Mat3D = I3): Placed & { shape: Shape } => ({ brep: s.brep!, m, shape: s });
const volume = (p: { shape: Shape }) => p.shape.volume!;
const near = (a: number, b: number) => expect(a / b).toBeCloseTo(1, 6);
const cube = () => make({ op: 'box', w: 10, d: 10, h: 10 });
/** Objętość policzona z siatki: dodatnia tylko wtedy, gdy ściany patrzą na zewnątrz. */
const meshVolume = ({ pos, idx }: Shape) => {
  let s = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => pos.slice(idx[i + k]! * 3, idx[i + k]! * 3 + 3)) as [number[], number[], number[]];
    s += (a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) - a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!)) / 6;
  }
  return s;
};

describe('bryły z obrysu', () => {
  it('wyciągnięcie płyty z otworem, także w dół i przy odwrotnym kierunku obrysu', () => {
    const want = 100000 - 2000 * Math.PI;
    const s = make({ op: 'extrude', profiles: [profile(rect(0, 0, 100, 50), disc(30, 25, 10))], height: 20 });
    near(volume(at(s)), want);
    expect(s.edges).toHaveLength(14);
    const back = { ...rect(0, 0, 100, 50), pts: [...rect(0, 0, 100, 50).pts].reverse() };
    const down = make({ op: 'extrude', profiles: [profile(back, disc(30, 25, 10))], height: -20 });
    near(volume(at(down)), want);
    expect(Math.min(...down.pos.filter((_, i) => i % 3 === 2))).toBeCloseTo(-20);
    for (const x of [s, down]) expect(meshVolume(x) / want).toBeCloseTo(1, 2);
  });
  it('kilka obrysów naraz daje osobne bryły', () => {
    expect(runJob(oc, { op: 'extrude', profiles: [profile(rect(0, 0, 1, 1)), profile(rect(5, 0, 1, 1))], height: 1 }).shapes).toHaveLength(2);
  });
  it('obrót wokół osi: pełny i o część koła', () => {
    const p = [profile(rect(10, 0, 10, 5))];
    const axis = [v(0, 0), v(0, 1)] as [Vec, Vec];
    near(volume(at(make({ op: 'revolve', profiles: p, axis, angle: 2 * Math.PI }))), 1500 * Math.PI);
    const half = make({ op: 'revolve', profiles: p, axis, angle: Math.PI / 2 });
    near(volume(at(half)), 375 * Math.PI);
    expect(meshVolume(half)).toBeGreaterThan(0);
  });
  it('bryły podstawowe', () => {
    near(volume(at(cube())), 1000);
    const c = make({ op: 'cylinder', r: 5, h: 10 });
    near(c.volume!, 250 * Math.PI);
    near(c.area!, 150 * Math.PI);
    near(volume(at(make({ op: 'sphere', r: 5 }))), (500 * Math.PI) / 3);
  });
  it('złe dane dają zrozumiały błąd, a nie złą bryłę', () => {
    const bow = poly([0, 0], [10, 10], [10, 0], [0, 10]);
    const jobs: [Job, RegExp][] = [
      [{ op: 'extrude', profiles: [profile(bow)], height: 5 }, /przecina/],
      [{ op: 'extrude', profiles: [profile(rect(0, 0, 10, 10))], height: 0 }, /wysokość/i],
      [{ op: 'extrude', profiles: [profile(rect(0, 0, 10, 0))], height: 5 }, /obrys/i],
      [{ op: 'extrude', profiles: [profile(rect(0, 0, 10, 10), rect(5, 5, 20, 2))], height: 5 }, /przecina|otw/i],
      [{ op: 'revolve', profiles: [profile(rect(-5, 0, 10, 5))], axis: [v(0, 0), v(0, 1)], angle: 1 }, /oś/i],
      [{ op: 'revolve', profiles: [profile(rect(5, 0, 10, 5))], axis: [v(0, 0), v(0, 0)], angle: 1 }, /oś/i],
      [{ op: 'sphere', r: 0 }, /większy od zera/],
      [{ op: 'stepIn', text: 'to nie jest STEP', fromMm: 1 }, /STEP/],
    ];
    for (const [job, message] of jobs) { expect(() => runJob(oc, job), JSON.stringify(job)).toThrow(KernelError); expect(() => runJob(oc, job)).toThrow(message); }
  });
});

describe('składanie', () => {
  const b = shift3(5, 0, 0);
  it('suma, różnica i część wspólna; ściany leżące w jednej płaszczyźnie się łączą', () => {
    const [c] = [cube()];
    const run = (op: 'union' | 'subtract' | 'intersect') => make({ op, a: [at(c)], b: [at(c, b)] });
    near(volume(at(run('union'))), 1500);
    near(volume(at(run('subtract'))), 500);
    near(volume(at(run('intersect'))), 500);
    expect(run('union').edges).toHaveLength(12);
  });
  it('obrót, lustro i skala położenia', () => {
    const c = cube();
    const turned: Mat3D = [0, 1, 0, -1, 0, 0, 0, 0, 1, 10, 0, 0];
    near(volume(at(make({ op: 'intersect', a: [at(c)], b: [at(c, turned)] }))), 1000);
    near(volume(at(make({ op: 'union', a: [at(c)], b: [at(c, [-1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0])] }))), 2000);
  });
  it('różnica od kilku brył naraz i część wspólna trzech', () => {
    const c = cube();
    near(volume(at(make({ op: 'subtract', a: [at(c), at(c, shift3(20, 0, 0))], b: [at(c, shift3(5, 0, 0)), at(c, shift3(25, 0, 0))] }))), 1000);
    near(volume(at(make({ op: 'intersect', a: [at(c), at(c, b)], b: [at(c, shift3(0, 5, 0))] }))), 250);
  });
  it('pusty wynik i nierówna skala to błąd z wyjaśnieniem', () => {
    const c = cube();
    expect(() => runJob(oc, { op: 'intersect', a: [at(c)], b: [at(c, shift3(50, 0, 0))] })).toThrow(/części wspólnej/);
    expect(() => runJob(oc, { op: 'subtract', a: [at(c)], b: [at(c)] })).toThrow(/nic nie zostało/);
    expect(() => runJob(oc, { op: 'union', a: [at(c)], b: [at(c, [2, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0])] })).toThrow(/nierówno/);
  });
});

describe('zaokrąglenia i fazy', () => {
  const plate = () => make({ op: 'extrude', profiles: [profile(rect(0, 0, 100, 50), disc(30, 25, 10))], height: 20 });
  const edge = (s: Shape, test: (e: readonly number[]) => boolean) => s.edges.filter(test);
  /** Krawędź równoległa do osi z. */
  const upright = (e: readonly number[]) => e.length === 6 && Math.abs(e[2]! - e[5]!) > 1;
  const round = (e: readonly number[]) => e.length > 12;
  const cut = (shape: Shape, op: 'fillet' | 'chamfer', edges: readonly (readonly number[])[], size: number) => make({ op, a: at(shape), edges, size });
  it('ubytek objętości zgadza się ze wzorem dla prostej krawędzi', () => {
    const c = cube();
    const one = edge(c, upright).slice(0, 1);
    near(cut(c, 'fillet', one, 2).volume!, 1000 - (1 - Math.PI / 4) * 4 * 10);
    near(cut(c, 'chamfer', one, 2).volume!, 1000 - 2 * 10);
    near(cut(c, 'fillet', edge(c, upright), 1).volume!, 1000 - 4 * (1 - Math.PI / 4) * 10);
  });
  it('faza na okrągłym otworze i zaokrąglenie wszystkich krawędzi', () => {
    const p = plate();
    const top = edge(p, (e) => round(e) && e[2]! > 19);
    expect(top).toHaveLength(1);
    near(cut(p, 'chamfer', top, 2).volume!, p.volume! - Math.PI * (10 * 4 + 8 / 3));
    const c = cube();
    // Kostka o zaokrąglonych krawędziach: rdzeń, ściany, ćwiartki walców i ósemki kul.
    near(cut(c, 'fillet', c.edges, 2).volume!, 6 ** 3 + 6 * 36 * 2 + 12 * 6 * Math.PI + (32 / 3) * Math.PI);
  });
  it('kształt po zapisie w pliku nadal rozpoznaje swoje krawędzie, także po kolejnych operacjach', () => {
    const c = JSON.parse(JSON.stringify(cut(cube(), 'fillet', edge(cube(), upright).slice(0, 1), 2))) as Shape;
    const next = cut(c, 'chamfer', edge(c, (e) => e.length === 6 && Math.abs(e[0]! - e[3]!) > 9), 1);
    expect(next.volume!).toBeLessThan(c.volume!);
    expect(next.volume!).toBeGreaterThan(c.volume! - 4 * 5.5);
  });
  it('skala położenia dotyczy też promienia, a wynik zostaje w układzie bryły', () => {
    const c = cube();
    const s = make({ op: 'fillet', a: at(c, mul3(shift3(100, 0, 0), scale3(10))), edges: edge(c, upright).slice(0, 1), size: 20 });
    near(s.volume!, 1000 - (1 - Math.PI / 4) * 4 * 10);
    expect(Math.max(...s.pos)).toBeCloseTo(10);
  });
  it('za duży promień, zły rozmiar i obca krawędź dają zrozumiały błąd', () => {
    const c = cube();
    expect(() => cut(c, 'fillet', edge(c, upright), 6)).toThrow(/za duży/);
    expect(() => cut(c, 'chamfer', edge(c, upright).slice(0, 1), 11)).toThrow(/za duż/);
    expect(() => cut(c, 'fillet', edge(c, upright), 0)).toThrow(/większy od zera/);
    expect(() => cut(c, 'fillet', [[1, 2, 3, 4, 5, 6]], 1)).toThrow(/krawędzi/);
    expect(() => cut(c, 'fillet', [], 1)).toThrow(/Wskaż/);
  });
});

describe('rzut z ukrywaniem linii', () => {
  const plate = () => at(make({ op: 'extrude', profiles: [profile(rect(0, 0, 100, 50), disc(30, 25, 10))], height: 20 }));
  const view = (a: Placed[], look: 'front' | 'top' | 'left' | 'iso' | 'bottom') => runJob(oc, { op: 'project', a, frame: LOOKS[look] }).projection!;
  const size = (l: readonly Curve[]) => l.reduce((n, c) => n + lengthOf(c), 0);
  it('płyta z otworem: przód ma otwór kreskowany i jego oś', () => {
    const f = view([plate()], 'front');
    expect(f.visible).toHaveLength(4);
    expect(size(f.visible)).toBeCloseTo(240);
    expect(f.hidden).toHaveLength(2);
    expect(f.hidden.map((c) => Math.round((c as { a: Vec }).a.x)).sort()).toEqual([20, 40]);
    expect(f.axes).toHaveLength(1);
    expect(size(f.axes)).toBeCloseTo(20);
  });
  it('z góry otwór jest prawdziwym okręgiem z krzyżem osi, a nic nie jest ukryte', () => {
    const t = view([plate()], 'top');
    expect(t.visible).toHaveLength(5);
    expect(t.visible.find((c) => c.t === 'arc')).toMatchObject({ r: 10, c: { x: 30, y: 25 } });
    expect(t.hidden).toHaveLength(0);
    expect(t.axes).toHaveLength(2);
    expect(view([plate()], 'bottom').visible.find((c) => c.t === 'arc')).toMatchObject({ c: { x: 30, y: -25 } });
  });
  it('od lewej głębokość biegnie w prawo ku patrzącemu, a bryła z tyłu jest zasłonięta', () => {
    const xs = view([plate()], 'left').visible.flatMap((c) => (c.t === 'seg' ? [c.a.x, c.b.x] : []));
    expect([Math.min(...xs), Math.max(...xs)].map(Math.round)).toEqual([-50, 0]);
    const small = at(make({ op: 'box', w: 10, d: 10, h: 10 }), shift3(45, 200, 5));
    const f = view([plate(), small], 'front');
    expect(size(f.hidden)).toBeCloseTo(40 + 40);
  });
  it('kula, walec z boku i obrócona bryła', () => {
    expect(view([at(make({ op: 'sphere', r: 5 }))], 'front').visible).toMatchObject([{ t: 'arc', r: 5 }]);
    const c = view([at(make({ op: 'cylinder', r: 5, h: 30 }), [0, 1, 0, -1, 0, 0, 0, 0, 1, 0, 0, 0])], 'front');
    expect(c.visible).toHaveLength(4);
    expect(size(c.visible)).toBeCloseTo(80);
    const iso = view([plate()], 'iso');
    expect(iso.visible.length).toBeGreaterThan(20);
    expect(iso.axes).toHaveLength(0);
    expect(view([], 'front')).toEqual({ visible: [], hidden: [], axes: [] });
  });
});

describe('przekrój', () => {
  const plate = () => at(make({ op: 'extrude', profiles: [profile(rect(0, 0, 100, 50), disc(30, 25, 10))], height: 20 }));
  const cut = (a: Placed[], y: number) => runJob(oc, { op: 'project', a, frame: LOOKS.front, cut: { x: 0, y, z: 0 } }).projection!;
  const area = (loops: readonly Path[]) => loops.reduce((n, p, i) => n + (i ? -1 : 1) * Math.abs(signedArea(pathCurves({ ...p, closed: true }))), 0);
  const size = (l: readonly Curve[]) => l.reduce((n, c) => n + lengthOf(c), 0);
  it('przez środek otworu: dwie zakreskowane ściany, widoczny otwór i jego oś', () => {
    const s = cut([plate()], 25);
    expect(s.cuts!.map((c) => Math.round(area(c.loops))).sort((a, b) => a - b)).toEqual([400, 1200]);
    expect(size(s.visible)).toBeCloseTo(240 + 40);
    expect(s.hidden).toHaveLength(0);
    expect(s.axes).toHaveLength(1);
  });
  it('obok otworu: węższe wycięcie, a oś zostaje tylko, gdy leży za płaszczyzną', () => {
    const near = cut([plate()], 17);
    // Cięciwa okręgu r = 10 w odległości 8 od środka ma 12.
    expect(near.cuts!.reduce((n, c) => n + area(c.loops), 0)).toBeCloseTo((100 - 12) * 20);
    expect(near.axes).toHaveLength(1);
    expect(cut([plate()], 33).axes).toHaveLength(0);
    expect(cut([plate()], 45).cuts!).toHaveLength(1);
  });
  it('płaszczyzna przed bryłą niczego nie tnie, a za bryłą zabiera wszystko', () => {
    const before = cut([plate()], -5);
    expect(before.cuts).toEqual([]);
    expect(before.visible).toHaveLength(4);
    expect(cut([plate()], 60)).toEqual({ visible: [], hidden: [], axes: [], cuts: [] });
  });
  it('kula, rura z otworem w środku i dwie części z osobnymi numerami', () => {
    const ball = cut([at(make({ op: 'sphere', r: 5 }))], 3);
    expect(area(ball.cuts![0]!.loops)).toBeCloseTo(16 * Math.PI, 4);
    const [outer, inner] = [make({ op: 'cylinder', r: 10, h: 30 }), make({ op: 'cylinder', r: 6, h: 30 })];
    const tube = make({ op: 'subtract', a: [at(outer)], b: [at(inner)] });
    // Przekrój w poprzek rury: patrzymy z góry na płaszczyznę z = 12.
    const ring = runJob(oc, { op: 'project', a: [at(tube), at(inner)], frame: LOOKS.top, cut: { x: 0, y: 0, z: 12 } }).projection!;
    expect(ring.cuts!.map((c) => [c.part, c.loops.length, Math.round(area(c.loops) * 100)])).toEqual([[0, 2, Math.round(6400 * Math.PI)], [1, 1, Math.round(3600 * Math.PI)]]);
  });
  it('płaszczyzna pod kątem i daleko od zera', () => {
    const c = make({ op: 'box', w: 10, d: 10, h: 10 });
    const far = shift3(5e4, -7e4, 300);
    const k = Math.SQRT1_2;
    const s = runJob(oc, { op: 'project', a: [at(c, far)], frame: { right: { x: k, y: k, z: 0 }, up: { x: 0, y: 0, z: 1 }, back: { x: k, y: -k, z: 0 } }, cut: { x: 5e4, y: -7e4, z: 0 } }).projection!;
    expect(area(s.cuts![0]!.loops)).toBeCloseTo(100 * Math.SQRT2, 3);
  });
});

describe('siatka i pliki', () => {
  it('indeksy w zakresie, bez szwu walca i bez powtórzonych krawędzi', () => {
    const s = make({ op: 'cylinder', r: 5, h: 10 });
    expect(Math.max(...s.idx)).toBeLessThan(s.pos.length / 3);
    expect(s.pos.every(Number.isFinite)).toBe(true);
    expect(s.edges).toHaveLength(2);
    expect(s.edges.every((e) => e.length / 3 > 24)).toBe(true);
  });
  it('STEP z rysunku w metrach zapisuje milimetry i wraca w tym samym rozmiarze', () => {
    const s = make({ op: 'box', w: 0.1, d: 0.05, h: 0.02 });
    const { text } = runJob(oc, { op: 'stepOut', a: [at(s, shift3(3, 0, 0)), at(s)], toMm: 1000 });
    expect(text).toContain('ISO-10303-21');
    expect(text).toContain('SI_UNIT(.MILLI.,.METRE.)');
    const inMm = runJob(oc, { op: 'stepIn', text: text!, fromMm: 1 }).shapes!;
    expect(inMm).toHaveLength(2);
    near(volume(at(inMm[0]!)), 100 * 50 * 20);
    const inM = runJob(oc, { op: 'stepIn', text: text!, fromMm: 1000 }).shapes!;
    near(volume(at(inM[0]!)), 0.1 * 0.05 * 0.02);
    expect(Math.min(...inM[0]!.pos.filter((_, i) => i % 3 === 0))).toBeCloseTo(3);
  });
  it('kształt z pliku rysunku nadaje się do dalszych operacji', () => {
    const c = JSON.parse(JSON.stringify(cube())) as Shape;
    near(volume(at(make({ op: 'subtract', a: [at(c, mul3(shift3(0, 0, 3), scale3(2)))], b: [at(c, shift3(0, 0, 3))] }))), 7000);
  });
  it('loader nie składa kodu w locie, a obca wersja zatrzymuje budowanie', () => {
    expect(() => patchLoader('var a = 1;')).toThrow(/nie pasuje/);
  });
  it('setki operacji nie zjadają pamięci', () => {
    const c = cube();
    const size = () => (oc as unknown as { wasmMemory: WebAssembly.Memory }).wasmMemory.buffer.byteLength;
    for (let i = 0; i < 30; i++) runJob(oc, { op: 'subtract', a: [at(c)], b: [at(c, b3)] });
    const before = size();
    for (let i = 0; i < 200; i++) runJob(oc, { op: 'subtract', a: [at(c)], b: [at(c, b3)] });
    expect(size()).toBe(before);
  }, 60000);
});
const b3 = shift3(5, 5, 5);

describe('gładkie połączenia ścian', () => {
  const cylinder = (r: number, h: number) => runJob(oc, { op: 'cylinder', r, h }).shapes![0]!.brep!;
  const long = (a: Placed[]) => runJob(oc, { op: 'project', a, frame: LOOKS.iso }).projection!.visible.filter((c) => c.t === 'seg' && Math.hypot(c.a.x - c.b.x, c.a.y - c.b.y) > 5);

  it('walec złożony z dwóch nie ma na rzucie kreski w miejscu szwu', () => {
    const plain = runJob(oc, { op: 'cylinder', r: 30, h: 40 }).shapes![0]!;
    expect(long([{ brep: plain.brep!, m: I3 }])).toHaveLength(2);
    for (const z of [10, 20, 25]) {
      const u = runJob(oc, { op: 'union', a: [{ brep: cylinder(30, 40), m: shift3(0, 0, z) }], b: [{ brep: cylinder(30, 25), m: I3 }] }).shapes![0]!;
      expect([z, long([{ brep: u.brep!, m: I3 }]).length]).toEqual([z, 2]);
      // W widoku 3D też zostają same dwa okręgi, tak jak w zwykłym walcu.
      expect([z, u.edges.length]).toEqual([z, plain.edges.length]);
    }
  });

  it('ostre krawędzie zostają', () => {
    const u = runJob(oc, { op: 'union', a: [{ brep: cylinder(30, 40), m: I3 }], b: [{ brep: cylinder(18, 90), m: I3 }] }).shapes![0]!;
    const p = runJob(oc, { op: 'project', a: [{ brep: u.brep!, m: I3 }], frame: LOOKS.front }).projection!;
    // Podstawa, stopień i wierzch poziomo, a dwa boki czopa i dwa podstawy pionowo.
    const flat = p.visible.filter((c) => c.t === 'seg' && Math.abs(c.a.y - c.b.y) < 1e-6).map((c) => (c.t === 'seg' ? c.a.y : 0));
    expect([...new Set(flat.map((y) => Math.round(y)))].sort((a, b) => a - b)).toEqual([0, 40, 90]);
    expect(p.visible.filter((c) => c.t === 'seg' && Math.abs(c.a.x - c.b.x) < 1e-6)).toHaveLength(4);
  });
});
