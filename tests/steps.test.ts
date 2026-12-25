import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { COMMANDS } from '../src/commands';
import { chooseHoles, holdChange } from '../src/commands/holeEdit';
import { dimValue } from '../src/document/dimension';
import { Drawing } from '../src/document/document';
import { addLayout } from '../src/document/layout';
import { LOOKS, sectionFrame } from '../src/document/looks';
import { asProfile } from '../src/document/profile';
import { steppedPath, stripsOf } from '../src/document/steps';
import type { DimEnt, Draft, LeaderEnt, Section, Shape, SolidEnt, ViewEnt } from '../src/document/types';
import { flipSection, viewsOf } from '../src/document/viewSet';
import { type Curve, pathCurves, signedArea } from '../src/geometry/curves';
import { I3, type Mat3D, type Vec3, apply3, shift3 } from '../src/geometry/mat3d';
import { v } from '../src/geometry/vec';
import { CommandManager, Selection } from '../src/interaction/command';
import { gripsOf } from '../src/interaction/grips';
import { View } from '../src/interaction/view';
import { ViewUpdater } from '../src/interaction/viewUpdater';
import { parse, save, snapshot } from '../src/io/native';
import { runJob } from '../src/kernel/ops';
import type { HoleSpec, Job, JobResult, Placed } from '../src/kernel/protocol';

let oc: OpenCascadeInstance;
let plate: Shape; let flange: Shape;
const run = (job: unknown) => runJob(oc, job as Job);
const one = (job: unknown): Shape => run(job).shapes![0]!;
const at = (s: Shape, m: Mat3D = I3): Placed => ({ brep: s.brep!, m, mesh: { pos: s.pos, idx: s.idx }, ...(s.features && { features: s.features }) });
const drill = (s: Shape, d: number, x: number, y: number, spec: Partial<HoleSpec> = {}) => one({ op: 'hole', a: at(s), spec: { d, depth: null, ...spec }, spots: [{ p: { x, y, z: 99 }, dir: { x: 0, y: 0, z: -1 } }] });
beforeAll(async () => {
  oc = await loadForNode();
  // Trzy otwory na trzech poziomach i kołnierz z otworem na okręgu pod kątem 60°.
  plate = drill(drill(drill(one({ op: 'box', w: 120, d: 80, h: 20 }), 10, 30, 20), 20, 60, 40), 16, 90, 60);
  flange = drill(drill(one({ op: 'cylinder', r: 50, h: 10 }), 30, 0, 0), 8, 38 * Math.cos(Math.PI / 3), 38 * Math.sin(Math.PI / 3));
}, 30000);
const p3 = (x: number, y: number): Vec3 => ({ x, y, z: 0 });
/** Przekrój łamany widoku z góry, oglądany w kierunku n na płaszczyźnie rysunku. */
const cut = (pts: [number, number][], n = v(0, 1), main = 0): Section => ({ ...sectionFrame(LOOKS.top, n), name: 'A', parent: 1, through: p3(...pts[main]!), path: pts.map(([x, y]) => p3(x, y)) });
const show = (s: Shape, sec: Section) => run({ op: 'project', a: [at(s)], frame: sec, cut: sec.through, unfold: stripsOf(sec)! }).projection!;
const upright = (l: readonly Curve[]) => l.flatMap((c) => (c.t === 'seg' && Math.abs(c.a.x - c.b.x) < 1e-6 ? [Math.round(c.a.x * 1e4) / 1e4] : [])).sort((a, b) => a - b);
const area = (p: ReturnType<typeof show>) => p.cuts!.reduce((s, c) => s + c.loops.reduce((q, l, i) => q + (i ? -1 : 1) * Math.abs(signedArea(pathCurves({ ...l, closed: true }))), 0), 0);
const STEPS: [number, number][] = [[0, 20], [45, 20], [45, 40], [75, 40], [75, 60], [120, 60]];
const BENT: [number, number][] = [[-60, 0], [0, 0], [38 * Math.cos(Math.PI / 3), 38 * Math.sin(Math.PI / 3)]];

describe('rozwijanie', () => {
  it('uskoki przesuwają bryłę tylko w głąb, więc szerokości zostają', () => {
    const u = stripsOf(cut(STEPS))!; expect(u.axis).toBe('x'); expect(u.strips.map((s) => [s.from, s.to])).toEqual([[-Infinity, 45], [45, 75], [75, Infinity]]);
    expect(apply3(u.strips[1]!.m, 60, 40, 7)).toMatchObject({ x: expect.closeTo(60, 9), y: expect.closeTo(20, 9), z: expect.closeTo(7, 9) }); expect(apply3(u.strips[2]!.m, 90, 60, 0).y).toBeCloseTo(20, 9);
  });
  it('część pod kątem obraca się wokół załamania i zachowuje prawdziwą długość', () => {
    const u = stripsOf(cut(BENT))!; expect(u.strips).toHaveLength(2); const q = apply3(u.strips[1]!.m, BENT[2]![0], BENT[2]![1], 3); expect(q).toMatchObject({ x: expect.closeTo(38, 9), y: expect.closeTo(0, 9), z: expect.closeTo(3, 9) });
    // Główny jest odcinek równoległy do płaszczyzny rysunku, także gdy nie jest pierwszy.
    const w = stripsOf(cut([BENT[2]!, [0, 0], [-60, 0]], v(0, 1), 1))!; expect(apply3(w.strips[0]!.m, BENT[2]![0], BENT[2]![1], 3)).toMatchObject({ x: expect.closeTo(38, 9), y: expect.closeTo(0, 9) }); expect(w.strips.map((s) => [s.from, s.to])).toEqual([[0, Infinity], [-Infinity, 0]]);
  });
  it('linia z uskokami ze wskazanych środków', () => {
    expect(steppedPath([v(90, 60), v(30, 20), v(60, 40)], true)).toEqual([v(30, 20), v(45, 20), v(45, 40), v(75, 40), v(75, 60), v(90, 60)]); expect(steppedPath([v(30, 20), v(50, 20), v(90, 60)], true)).toEqual([v(30, 20), v(70, 20), v(70, 60), v(90, 60)]);
    expect(steppedPath([v(30, 20), v(30, 50)], true)).toBeNull(); expect(steppedPath([v(30, 20), v(30, 50), v(40, 90)], false)).toEqual([v(30, 20), v(30, 70), v(40, 70), v(40, 90)]); expect(steppedPath([v(0, 5), v(9, 5)], true)).toEqual([v(0, 5), v(9, 5)]);
  });
});

describe('w silniku', () => {
  it('z uskokami: wszystkie trzy otwory naraz i żadnej linii na uskoku', () => {
    const p = show(plate, cut(STEPS)); expect(upright(p.visible)).toEqual([0, 25, 35, 50, 70, 82, 98, 120]); expect(area(p)).toBeCloseTo((120 - 10 - 20 - 16) * 20, 6); expect(p.axes).toHaveLength(3);
    // Zarys płyty nie jest pocięty na kawałki.
    expect(p.visible.some((c) => c.t === 'seg' && Math.abs(Math.abs(c.a.x - c.b.x) - 120) < 1e-6)).toBe(true);
  });
  it('pod kątem: otwór z okręgu w prawdziwej odległości od osi', () => {
    const p = show(flange, cut(BENT)); expect(upright(p.visible)).toEqual([-50, -15, 15, 34, 42, 50]); expect(area(p)).toBeCloseTo((100 - 30 - 8) * 10, 5); expect(upright(p.axes)).toEqual([0, 38]);
  });
  it('gwint i kilka brył', () => {
    const s = drill(plate, 6.8, 105, 30, { thread: { name: 'M8', d: 8, core: 6.8, length: null } }); const p = show(s, cut([[0, 20], [45, 20], [45, 40], [95, 40], [95, 30], [120, 30]])); expect(upright(p.threads!.visible)).toEqual([101, 109]);
    const two = run({ op: 'project', a: [at(plate), at(one({ op: 'box', w: 40, d: 80, h: 20 }), shift3(120, 0, 0))], frame: cut(STEPS), cut: p3(0, 20), unfold: stripsOf(cut(STEPS))! }).projection!; expect([...new Set(two.cuts!.map((c) => c.part))]).toEqual([0, 1]);
  });
});

// ── Arkusz ──────────────────────────────────────────────────────────────────

let doc: Drawing; let sel: Selection; let cad: CommandManager; let log: string[]; let updater: ViewUpdater;
const solve = (job: Job) => ({ done: (async (): Promise<JobResult> => runJob(oc, job))(), cancel: () => {} });
const type = (...rows: string[]) => rows.forEach((r) => cad.submit(r));
const settle = async () => { for (let i = 0; i < 100 && cad.active; i++) await new Promise((r) => setTimeout(r, 4)); await updater.ready(); };
const views = () => viewsOf(doc, doc.active);
const top = () => views().find((e) => !e.section)!;
const bent = () => views().find((e) => e.section)!;
const solid = () => [...doc.entitiesOf(0).values()].find((e): e is SolidEnt => e.type === 'solid')!;
const state = () => JSON.stringify(snapshot(doc));
const drafts = (e: ViewEnt) => doc.views.drafts(e);
const texts = (e: ViewEnt) => drafts(e).flatMap((d) => (d.type === 'text' ? [d.text] : []));
const thick = (e: ViewEnt) => drafts(e).filter((d) => d.weight === 0.7);
const start = async (s: Shape, scale = '1') => { doc.transact('t', (tx) => { for (const e of [...doc.entitiesOf(0).values()]) tx.erase(e.id); }); doc.activate(0); doc.transact('t', (tx) => { tx.add({ type: 'solid', shape: s, m: I3 }); }); const l = doc.transact('a', (tx) => addLayout(doc, tx, {}, false)); doc.activate(l.id); type('RZUTY', 'S', scale, 'G', '150,150', ''); await updater.ready(); };
const paper = (x: number, y: number) => { const q = doc.views.map(top()).toPaper({ x, y }); return `${q.x},${q.y}`; };

beforeEach(() => {
  doc = new Drawing(); sel = new Selection(doc); log = [];
  const view = new View(); view.width = 1200; view.height = 800; view.center = v(200, 150); view.scale = 3;
  doc.onNotice((m) => log.push(m));
  updater = new ViewUpdater(doc, solve, (m) => log.push(m));
  cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: () => {}, changed: () => {}, solve }, COMMANDS);
  chooseHoles(null);
});

describe('PRZEKROJLAMANY', () => {
  beforeEach(() => start(plate));

  it('z klikniętych środków otworów: uskoki w połowie drogi', async () => {
    type('PRZEKROJLAMANY', paper(30, 20), paper(60, 40), paper(90, 60), '', '150,260'); await settle();
    const e = bent(); expect(e.section!.path!.map((q) => [q.x, q.y])).toEqual([[30, 20], [45, 20], [45, 40], [75, 40], [75, 60], [90, 60]].map((q) => q.map((n) => expect.closeTo(n, 9)))); expect(e.p.x).toBeCloseTo(150, 9); expect(texts(e)).toEqual(['A–A']);
    expect(upright(doc.views.lines(e).visible).map((x) => Math.round(x - 90))).toEqual([0, 25, 35, 50, 70, 82, 98, 120]);
    // Na widoku z góry: litery i strzałki na dwóch końcach, grube końce i cztery załamania.
    expect(texts(top())).toEqual(['A', 'A']); expect(thick(top())).toHaveLength(2 + 4); const line = drafts(top()).find((d): d is Draft & { type: 'polyline' } => d.type === 'polyline' && d.linetype === 'CENTER')!; expect(line.pts).toHaveLength(6); expect(line.pts[0]!.x).toBeCloseTo(90 - 4, 5); expect(line.pts.at(-1)!.x).toBeCloseTo(210 + 4, 5); expect(line.pts[1]!.x).toBeCloseTo(135, 5);
    doc.undo(); expect(views()).toHaveLength(1);
  });
  it('cofanie punktu, kierunek pionowy i punkty, przez które się nie da', async () => {
    type('PRZEKROJLAMANY', paper(30, 20), paper(100, 70), 'C', paper(60, 40), 'V', paper(90, 60), '', '320,150'); await settle(); const e = bent(); expect(e.section!.path!.map((q) => [q.x, q.y]).slice(0, 3)).toEqual([[30, 20], [30, 30], [60, 30]].map((q) => q.map((n) => expect.closeTo(n, 9)))); expect(e.p.y).toBeCloseTo(150, 9); expect(area(doc.views.current(e)!)).toBeCloseTo((80 - 10 - 20 - 16) * 20, 5);
    doc.undo(); type('PRZEKROJLAMANY', paper(30, 20), paper(30, 60), 'H', paper(60, 40), ''); expect(log.at(-1)).toContain('pod kątem'); cad.cancel(); expect(views()).toHaveLength(1);
  });
  it('dwa punkty na jednym poziomie dają zwykły przekrój', async () => { type('PRZEKROJLAMANY', paper(30, 20), paper(90, 20), '', '150,260'); await settle(); expect(bent().section!.path).toBeUndefined(); expect(upright(doc.views.lines(bent()).visible)).toHaveLength(4); });
  it('pod kątem przez kołnierz, od strony wskazanej na arkuszu', async () => {
    await start(flange); type('PRZEKROJLAMANY', 'K', paper(-60, 0), paper(0, 0), paper(...BENT[2]!), '', '150,260'); await settle(); const e = bent(); expect(area(doc.views.current(e)!)).toBeCloseTo(620, 4); const { body } = doc.views.lines(e); expect(body.maxX - body.minX).toBeCloseTo(100, 4);
    // Koniec linii wychodzi 4 mm za okrągły brzeg kołnierza, a strzałki patrzą prostopadle do swoich odcinków.
    const line = drafts(top()).find((d): d is Draft & { type: 'polyline' } => d.type === 'polyline' && d.linetype === 'CENTER')!; const end = line.pts.at(-1)!; expect(Math.hypot(end.x - 150, end.y - 150)).toBeCloseTo(54, 3); expect(Math.hypot(line.pts[0]!.x - 150, line.pts[0]!.y - 150)).toBeCloseTo(54, 3);
  });

  it('idzie za otworami: wymiar, opis i zmiana średnicy', async () => {
    type('PRZEKROJLAMANY', paper(30, 20), paper(60, 40), paper(90, 60), '', '150,260'); await settle(); const e = bent(); const y = e.p.y; const E = () => [...doc.entities.values()];
    type('OPISOTWORU', `150,${y}`, '40,250', ''); expect(E().find((x): x is LeaderEnt => x.type === 'leader')!.text).toBe('Ø20'); const q = doc.views.lines(e).body; type('DLI', `140,${q.maxY}`, `160,${q.maxY}`, `150,${q.maxY + 10}`); const dim = () => E().find((x): x is DimEnt => x.type === 'dim')!; expect(dimValue(dim())).toBeCloseTo(20, 6);
    const id = solid().shape.features!.find((f) => f.d === 20)!.id!; chooseHoles({ solid: solid().id, ids: [id] }); type('EDYTUJOTWOR'); holdChange({ d: 24, depth: null }, true); type('EDYTUJOTWOR'); await settle(); expect(dimValue(dim())).toBeCloseTo(24, 6); expect(E().find((x): x is LeaderEnt => x.type === 'leader')!.text).toBe('Ø24');
    type('PRZESUNOTWOR', `150,${y}`); expect(log.at(-1)).toContain('zwykłym rzucie'); cad.cancel();
  });

  it('odcinki linii przesuwa się uchwytami, a kąty zostają', async () => {
    type('PRZEKROJLAMANY', paper(30, 20), paper(60, 40), paper(90, 60), '', '150,260'); await settle(); const was = state(); const grips = () => gripsOf(bent(), 1, undefined, doc); expect(grips()).toHaveLength(1 + 5);
    // Środkowy odcinek w górę o 10: idzie za nim płaszczyzna, a uskoki zostają w tych samych miejscach.
    const g = grips().find((x) => Math.abs(x.p.x - 150) < 1e-6 && Math.abs(x.p.y - 150) < 1e-6)!; doc.transact('g', (tx) => tx.replace(g.move(v(153, 160)) as ViewEnt)); expect(bent().section!.path!.map((q) => [q.x, q.y])).toEqual([[30, 20], [45, 20], [45, 50], [75, 50], [75, 60], [90, 60]].map((q) => q.map((n) => expect.closeTo(n, 9)))); await updater.ready();
    // Uskok w bok, ale nie dalej niż do sąsiedniego odcinka.
    const now = bent(); const s = grips().find((x) => Math.abs(x.p.x - 135) < 1e-6)!; expect(s.move(v(400, 150))).toBe(now); doc.transact('g', (tx) => tx.replace(s.move(v(128, 150)) as ViewEnt)); expect(bent().section!.path![1]!.x).toBeCloseTo(38, 9); await updater.ready(); doc.undo(); doc.undo(); await updater.ready(); expect(state()).toBe(was);
  });

  it('odwrócenie, plik i brak kładu', async () => {
    type('PRZEKROJLAMANY', paper(30, 20), paper(60, 40), paper(90, 60), '', '150,260'); await settle(); const x0 = upright(doc.views.lines(bent()).visible); doc.transact('f', (tx) => tx.replace(flipSection(doc, bent())!)); await updater.ready(); expect(upright(doc.views.lines(bent()).visible)).toEqual(x0.map((x) => Math.round((300 - x) * 1e4) / 1e4).sort((a, b) => a - b)); expect(area(doc.views.current(bent())!)).toBeCloseTo(74 * 20, 5);
    expect(asProfile(doc, bent(), 'on')).toBeNull(); const raw = save(doc); expect(JSON.parse(raw).version).toBe(20); const back = new Drawing(); back.load(parse(raw)); expect(JSON.stringify(snapshot(back))).toBe(state());
    for (const path of [[], 'x', [{ x: 1, y: 2 }], [p3(0, 0), p3(1, 1)]]) { const bad = JSON.parse(raw); bad.layouts[0].entities.find((x: { section?: unknown }) => x.section).section.path = path; expect(parse(JSON.stringify(bad)).layouts![0]!.entities.some((x) => x.type === 'view' && x.section)).toBe(false); }
  });
});
