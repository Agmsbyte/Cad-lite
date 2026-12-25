import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { COMMANDS } from '../src/commands';
import { chooseHoles } from '../src/commands/holeEdit';
import { collisions } from '../src/document/arrange';
import { dimValue } from '../src/document/dimension';
import { Drawing } from '../src/document/document';
import { addLayout } from '../src/document/layout';
import { LOOKS, dot3, project } from '../src/document/looks';
import { asProfile, asSection, centreOf, revolved, slid } from '../src/document/profile';
import type { DimEnt, Draft, Projection, Shape, SolidEnt, ViewEnt } from '../src/document/types';
import { viewsOf } from '../src/document/viewSet';
import { type Arc, type Curve, lengthOf } from '../src/geometry/curves';
import { I3, type Mat3D, shift3 } from '../src/geometry/mat3d';
import { v } from '../src/geometry/vec';
import { CommandManager, Selection } from '../src/interaction/command';
import { gripsOf } from '../src/interaction/grips';
import { View } from '../src/interaction/view';
import { ViewUpdater } from '../src/interaction/viewUpdater';
import { parse, save, snapshot } from '../src/io/native';
import { runJob } from '../src/kernel/ops';
import type { HoleSpec, Job, JobResult, Placed } from '../src/kernel/protocol';

let oc: OpenCascadeInstance;
beforeAll(async () => { oc = await loadForNode(); }, 30000);
const run = (job: unknown) => runJob(oc, job as Job);
const one = (job: unknown): Shape => run(job).shapes![0]!;
const at = (s: Shape, m: Mat3D = I3): Placed => ({ brep: s.brep!, m, mesh: { pos: s.pos, idx: s.idx }, ...(s.features && { features: s.features }) });
/** Walec leżący wzdłuż osi x, od x0, z osią na wysokości z. */
const bar = (r: number, h: number, x0 = 0, z = 0): Placed => at(one({ op: 'cylinder', r, h }), [0, 0, -1, 0, 1, 0, 1, 0, 0, x0, 0, z]);
const DOWN = { x: 0, y: 0, z: -1 };
const U = { x: 1, y: 0, z: 0 };
const drill = (s: Shape, spec: HoleSpec, x: number, y = 0) => one({ op: 'hole', a: at(s), spec, spots: [{ p: { x, y, z: 99 }, dir: DOWN, ...(spec.slot && { u: U }) }] });
const KEY: HoleSpec = { d: 8, depth: 4, slot: { length: 40, r: 4, use: 'key' } };
/** Wałek Ø30 z kołnierzem Ø50 od x = 100. */
const shaft = () => one({ op: 'union', a: [bar(15, 100)], b: [bar(25, 20, 100)] });
/** Kład w miejscu x widoku z przodu, oglądany od lewej. */
const FRAME = revolved(LOOKS.front, v(0, 1), v(1, 0));
const cut = (s: Shape, x: number, frame = FRAME, p = { x, y: 0, z: 0 }): Projection => run({ op: 'project', a: [at(s)], frame, cut: p, only: true }).projection!;
const arcs = (l: readonly Curve[]) => l.filter((c): c is Arc => c.t === 'arc');
const total = (l: readonly Curve[]) => l.reduce((s, c) => s + lengthOf(c), 0);

describe('sam obrys cięcia', () => {
  it('wałek z rowkiem: bez kołnierza, który stoi za płaszczyzną', () => {
    const p = cut(drill(shaft(), KEY, 50), 50);
    expect(p.hidden).toEqual([]); expect(arcs(p.visible).every((c) => Math.abs(c.r - 15) < 1e-6 && Math.hypot(c.c.x, c.c.y) < 1e-6)).toBe(true);
    const half = Math.asin(4 / 15); const wall = 15 * Math.cos(half) - 11;
    expect(total(p.visible)).toBeCloseTo(15 * (2 * Math.PI - 2 * half) + 2 * wall + 8, 4); expect(p.cuts).toHaveLength(1); expect(p.axes).toHaveLength(2);
    // Zwykły przekrój w tym samym miejscu pokazuje też kołnierz.
    expect(arcs(run({ op: 'project', a: [at(shaft())], frame: FRAME, cut: { x: 50, y: 0, z: 0 } }).projection!.visible).some((c) => c.r > 24)).toBe(true);
  });

  it('otwór w płaszczyźnie cięcia ma domknięte brzegi, więc kład się nie rozpada', () => {
    const p = cut(drill(shaft(), { d: 10, depth: null }, 50), 50);
    // Pełny okrąg wałka i dwie ściany otworu.
    expect(total(arcs(p.visible))).toBeCloseTo(2 * Math.PI * 15, 3); expect(p.visible.filter((c) => c.t === 'seg')).toHaveLength(2); expect(p.cuts![0]!.loops.length + p.cuts!.length).toBeGreaterThan(2);
    // Płyta przecięta wzdłuż: brzegi otworu widać jako odcinki.
    const plate = drill(one({ op: 'box', w: 100, d: 60, h: 20 }), { d: 10, depth: null }, 50, 30); const f = revolved(LOOKS.top, v(1, 0), v(0, 1)); const q = cut(plate, 0, f, { x: 50, y: 30, z: 0 }); expect(total(q.visible)).toBeCloseTo(2 * 100 + 2 * 20 + 2 * 20, 6);
  });

  it('ślepy otwór z pogłębieniem: domknięty od góry i na uskoku', () => {
    const p = cut(drill(shaft(), { d: 6, depth: 12, flat: true, head: { kind: 'bore', d: 11, depth: 5 } }, 50), 50);
    // Okrąg bez przerwy, ściany pogłębienia i otworu, cały uskok i dno.
    const top = 15 * Math.cos(Math.asin(5.5 / 15)); expect(total(arcs(p.visible))).toBeCloseTo(2 * Math.PI * 15, 3); expect(total(p.visible.filter((c) => c.t === 'seg'))).toBeCloseTo(2 * (top - 10) + 11 + 2 * 7 + 6, 3);
  });

  it('pogłębienie stożkowe na wałku: brzeg biegnie po powierzchni od ściany do ściany', () => {
    for (const r of [12, 15]) { const p = cut(drill(one({ op: 'union', a: [bar(r, 60)], b: [bar(r + 5, 20, 60)] }), { d: 3, depth: null, head: { kind: 'sink', d: 7, depth: 2 } }, 30), 30); expect(total(arcs(p.visible).filter((c) => Math.abs(c.r - r) < 1e-6))).toBeCloseTo(2 * Math.PI * r, 2); }
  });

  it('nie domyka rowka ani tego, co widać w głębi', () => {
    // Rura Ø30/Ø20, dalej wiercona tylko Ø8; cięcie przez środek otworu poprzecznego Ø6.
    const tube = one({ op: 'subtract', a: [bar(15, 100)], b: [bar(10, 70, -1), bar(4, 200, -1)] }); const p = cut(drill(tube, { d: 6, depth: null }, 40), 40);
    expect(arcs(p.visible).every((c) => Math.abs(c.r - 15) < 1e-6 || Math.abs(c.r - 10) < 1e-6)).toBe(true);
    const slot = cut(drill(shaft(), KEY, 50), 34); expect(total(arcs(slot.visible))).toBeLessThan(2 * Math.PI * 15 - 7);
  });

  it('gwint i osie tylko te, przez które przechodzi płaszczyzna', () => {
    const s = drill(drill(shaft(), { d: 6.8, depth: null, thread: { name: 'M8', d: 8, core: 6.8, length: null } }, 30, 4), { d: 5, depth: null }, 70);
    const hit = cut(s, 30); expect(hit.threads!.visible.length).toBeGreaterThan(0); expect(hit.axes).toHaveLength(3);
    const miss = cut(s, 50); expect(miss.threads?.visible ?? []).toEqual([]); expect(miss.axes).toHaveLength(2);
  });

  it('dokładnie na uskoku pokazuje materiał tuż za płaszczyzną, a nie dwie figury naraz', () => {
    const radii = (x: number, n: 1 | -1) => cut(shaft(), x, revolved(LOOKS.front, v(0, 1), v(n, 0))).visible.map((c) => (c.t === 'arc' ? Math.round(c.r) : 0));
    expect(radii(100, 1)).toEqual([25]); expect(radii(100, -1)).toEqual([15]); expect(radii(0, 1)).toEqual([15]); expect(radii(0, -1)).toEqual([]);
  });

  it('płaszczyzna obok bryły nie daje nic, a dwie bryły dostają różne kreskowanie', () => {
    expect(cut(shaft(), 500).visible).toEqual([]); const two = run({ op: 'project', a: [at(one({ op: 'box', w: 100, d: 10, h: 10 })), at(one({ op: 'box', w: 100, d: 10, h: 10 }), shift3(0, 10, 0))], frame: FRAME, cut: { x: 50, y: 0, z: 0 }, only: true }).projection!; expect(two.cuts!.map((c) => c.part)).toEqual([0, 1]);
  });
});

describe('obrót kładu', () => {
  it('kierunek cięcia zostaje, a głębokość kładzie się w bok; także przy skośnym cięciu', () => {
    for (const [parent, a] of [[LOOKS.front, 90], [LOOKS.top, 90], [LOOKS.front, 0], [LOOKS.top, 35], [LOOKS.left, 110]] as const) {
      const d = v(Math.cos((a * Math.PI) / 180), Math.sin((a * Math.PI) / 180)); const n = v(d.y, -d.x); const f = revolved(parent, d, n);
      const c = (p: { x: number; y: number; z: number }, q: typeof p) => ({ x: p.y * q.z - p.z * q.y, y: p.z * q.x - p.x * q.z, z: p.x * q.y - p.y * q.x });
      expect(dot3(f.right, f.up)).toBeCloseTo(0, 12); expect(dot3(c(f.right, f.up), f.back)).toBeCloseTo(1, 12);
      const along = { x: parent.right.x * d.x + parent.up.x * d.y, y: parent.right.y * d.x + parent.up.y * d.y, z: parent.right.z * d.x + parent.up.z * d.y }; const q = project(f, along); expect(q.x).toBeCloseTo(d.x, 12); expect(q.y).toBeCloseTo(d.y, 12);
      // Głębokość rzutu macierzystego leży na papierze w poprzek linii cięcia.
      const w = project(f, parent.back); expect(w.x * d.x + w.y * d.y).toBeCloseTo(0, 12); expect(Math.hypot(w.x, w.y)).toBeCloseTo(1, 12);
    }
  });
  it('środek to oś wałka, także gdy rowek przesuwa środek obrysu', () => { const c = centreOf(cut(drill(shaft(), KEY, 50), 50))!; expect(c.x).toBeCloseTo(0, 9); expect(c.y).toBeCloseTo(0, 9); });
});

// ── Arkusz ──────────────────────────────────────────────────────────────────

let doc: Drawing; let sel: Selection; let cad: CommandManager; let log: string[]; let updater: ViewUpdater;
const solve = (job: Job) => ({ done: (async (): Promise<JobResult> => runJob(oc, job))(), cancel: () => {} });
const type = (...rows: string[]) => rows.forEach((r) => cad.submit(r));
const settle = async () => { for (let i = 0; i < 100 && cad.active; i++) await new Promise((r) => setTimeout(r, 4)); await updater.ready(); };
/** Między wskazaniami silnik liczy obrys, więc na pytanie trzeba poczekać. */
const klad = async (...rows: string[]) => { type('KLAD'); for (const r of rows) { for (let i = 0; i < 100 && cad.ask?.kind === 'wait'; i++) await new Promise((x) => setTimeout(x, 4)); cad.submit(r); } await settle(); };
const views = () => viewsOf(doc, doc.active);
const front = () => views().find((e) => e.look === 'front' && !e.section)!;
const flat = (k = 0) => views().filter((e) => e.section?.profile)[k]!;
const texts = (e: ViewEnt) => doc.views.drafts(e).flatMap((d) => (d.type === 'text' ? [d.text] : []));
const chainsOf = (e: ViewEnt) => doc.views.drafts(e).filter((d): d is Draft & { type: 'line' } => d.type === 'line' && d.linetype === 'CENTER');
const solid = () => [...doc.entitiesOf(0).values()].find((e): e is SolidEnt => e.type === 'solid')!;
const pick = (e: ViewEnt, p: { x: number; y: number }) => cad.answer({ t: 'pick', e, p });
const state = () => JSON.stringify(snapshot(doc));

beforeEach(async () => {
  doc = new Drawing(); sel = new Selection(doc); log = [];
  const view = new View(); view.width = 1200; view.height = 800; view.center = v(200, 150); view.scale = 3;
  doc.onNotice((m) => log.push(m));
  updater = new ViewUpdater(doc, solve, (m) => log.push(m));
  cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: () => {}, changed: () => {}, solve }, COMMANDS);
  chooseHoles(null);
  doc.transact('t', (tx) => { tx.add({ type: 'solid', shape: drill(shaft(), KEY, 50), m: I3 }); });
  const l = doc.transact('a', (tx) => addLayout(doc, tx, {}, false)); doc.activate(l.id);
  // Skala 1:1; środek bryły x = 60 trafia w (200, 200), więc wałek leży od x = 140 do 260 z osią na y = 200.
  type('RZUTY', 'S', '1', 'P', '200,200', ''); await updater.ready();
});

describe('KLAD obok widoku', () => {
  it('na przedłużeniu linii cięcia łączy go sama oś, bez liter', async () => {
    await klad('190,203', '192,140');
    const e = flat(); expect(e.section!.profile).toBe('beside'); expect(e.section!.through.x).toBeCloseTo(50, 9); expect(e.scale).toBe(1);
    // Przyciągnięty do linii cięcia, środkiem w osi wałka.
    expect(e.p.x).toBeCloseTo(190, 9); expect(e.p.y).toBeCloseTo(140, 9); const { body } = doc.views.lines(e); expect([body.minX, body.maxX]).toEqual([expect.closeTo(175, 5), expect.closeTo(205, 1)]); expect(texts(e)).toEqual([]); expect(texts(front())).toEqual([]);
    const line = chainsOf(front()).find((d) => Math.abs(d.a.x - 190) < 1e-6 && Math.abs(d.b.x - 190) < 1e-6)!; expect([line.a.y, line.b.y].sort((a, b) => a - b)).toEqual([expect.closeTo(158, 5), expect.closeTo(229, 5)]);
    // Linia do kładu nie jest częścią widoku, więc rzuty na siebie nie zachodzą.
    expect(doc.views.lines(front()).box.minY).toBeGreaterThan(165); expect(collisions(doc, doc.layout!)).toEqual([]);
    // Rowek jest od góry bryły: na widoku z przodu u góry, więc na kładzie też.
    expect(doc.views.lines(e).visible.filter((c) => c.t === 'seg').every((c) => c.t === 'seg' && c.a.y > 150)).toBe(true); expect(doc.views.drafts(e).filter((d) => d.type === 'hatch')).toHaveLength(1);
  });

  it('odsunięty od linii dostaje litery i strzałki, a z powrotem na linii je traci', async () => {
    await klad('190,203', '300,120'); expect(texts(flat())).toEqual(['A–A']); expect(texts(front())).toEqual(['A', 'A']);
    const e = flat(); const grip = gripsOf(e, 1, undefined, doc)[0]!; doc.transact('g', (tx) => tx.replace(grip.move(v(193, 120)) as ViewEnt)); expect(flat().p.x).toBeCloseTo(190, 9); expect(texts(flat())).toEqual([]); expect(texts(front())).toEqual([]);
    // Inna skala też wymaga podpisu.
    doc.transact('s', (tx) => tx.replace({ ...flat(), scale: 0.5 })); expect(texts(flat())).toEqual(['A–A (2:1)']);
  });

  it('jedzie za widokiem, także przy zmianie skali, a cofnięcie wraca co do bajta', async () => {
    await klad('190,203', '190,140'); const was = state();
    doc.transact('m', (tx) => tx.replace({ ...front(), p: v(215, 205) })); expect(flat().p).toEqual({ x: expect.closeTo(205, 9), y: expect.closeTo(145, 9) }); expect(texts(flat())).toEqual([]);
    doc.undo(); expect(state()).toBe(was);
    doc.transact('s', (tx) => tx.replace({ ...front(), scale: 2 })); expect(flat().scale).toBe(2); expect(flat().p.x).toBeCloseTo(195, 9); expect(texts(flat())).toEqual([]); doc.undo(); expect(state()).toBe(was);
  });

  it('kład przez kołnierz i zmiana bryły', async () => {
    await klad('250,200', '250,120'); const { body } = doc.views.lines(flat()); expect(body.maxX - body.minX).toBeCloseTo(50, 5);
    await klad('190,203', '190,140'); const before = doc.views.lines(flat(1)).visible.length; doc.activate(0); chooseHoles({ solid: solid().id, ids: [1] }); type('USUNOTWOR'); type('50,0', ''); await settle(); doc.activate(doc.layoutList[0]!.id); await updater.ready();
    expect(solid().shape.features ?? []).toEqual([]); expect(before).toBeGreaterThan(2); expect(doc.views.lines(flat(1)).visible).toHaveLength(1);
  });

  it('skośny wałek: cięcie prostopadle do osi, kład leży równo z nim', async () => {
    const a = Math.PI / 6; const [c, s] = [Math.cos(a), Math.sin(a)]; const box = one({ op: 'box', w: 100, d: 20, h: 10 });
    doc.activate(0); doc.transact('t', (tx) => { tx.erase(solid().id); }); doc.transact('t', (tx) => { tx.add({ type: 'solid', shape: one({ op: 'cylinder', r: 10, h: 100 }), m: [0, 1, 0, -s, 0, c, c, 0, s, 0, 0, 0] }); }); doc.activate(doc.layoutList[0]!.id); await updater.ready(); void box;
    const m = doc.views.map(front()); const q = m.toPaper({ x: 50 * c, y: 50 * s }); await klad(`${q.x},${q.y}`, `${q.x + 50 * s},${q.y - 50 * c}`);
    const e = flat(); expect(texts(e)).toEqual([]); expect(e.p).toEqual({ x: expect.closeTo(q.x + 50 * s, 6), y: expect.closeTo(q.y - 50 * c, 6) }); const l = doc.views.lines(e).visible; expect(l).toHaveLength(1); expect(arcs(l)[0]!.r).toBeCloseTo(10, 9);
  });
});

describe('KLAD na widoku', () => {
  beforeEach(() => klad('190,203', '191,196'));

  it('staje w miejscu cięcia, cienką linią, i nie zajmuje litery', async () => {
    const e = flat(); expect(e.section!.profile).toBe('on'); expect(e.p).toEqual({ x: expect.closeTo(190, 9), y: expect.closeTo(200, 9) }); expect(texts(e)).toEqual([]); expect(texts(front())).toEqual([]);
    const outline = doc.views.drafts(e).filter((d) => (d.type === 'arc' || d.type === 'circle' || d.type === 'polyline' || d.type === 'line') && !d.linetype); expect(outline.length).toBeGreaterThan(0); expect(outline.every((d) => d.weight === 0.25)).toBe(true); expect(collisions(doc, doc.layout!)).toEqual([]);
    sel.replace([front().id]); type('PRZEKROJ', '160,200', 'V', '100,200'); await settle(); expect(views().find((x) => x.section && !x.section.profile)!.section!.name).toBe('A');
  });

  it('przesuwa się tylko wzdłuż wałka i pokazuje przekrój w nowym miejscu', async () => {
    const was = state(); sel.replace([flat().id]); type('PRZESUN', '0,0', '60,7'); await settle(); expect(flat().section!.through.x).toBeCloseTo(110, 9); expect(flat().p).toEqual({ x: expect.closeTo(250, 9), y: expect.closeTo(200, 9) });
    const { body } = doc.views.lines(flat()); expect(body.maxX - body.minX).toBeCloseTo(50, 5); doc.undo(); await updater.ready(); expect(state()).toBe(was);
    expect(slid(doc, flat(), v(150, 300)).p).toEqual({ x: expect.closeTo(150, 9), y: expect.closeTo(200, 9) });
  });

  it('jedzie z widokiem i znika razem z nim', () => {
    doc.transact('m', (tx) => tx.replace({ ...front(), p: v(210, 190) })); expect(flat().p).toEqual({ x: expect.closeTo(200, 9), y: expect.closeTo(190, 9) }); doc.transact('s', (tx) => tx.replace({ ...front(), scale: 2 })); expect(flat().scale).toBe(2); expect(flat().p.x).toBeCloseTo(205, 9);
    doc.transact('l', (tx) => tx.replace({ ...front(), look: 'left' })); expect(flat().section!.profile).toBe('beside'); expect(log.at(-1)).toContain('Kład'); doc.undo(); expect(flat().section!.profile).toBe('on');
    doc.transact('e', (tx) => tx.erase(front().id)); expect(views()).toEqual([]); doc.undo(); expect(views()).toHaveLength(2);
  });

  it('wymiar na kładzie pokazuje prawdziwą średnicę i zmienia się z bryłą', async () => {
    type('DDI'); pick(flat(), v(190, 185)); type('215,170'); const dim = () => [...doc.entities.values()].find((e): e is DimEnt => e.type === 'dim')!; expect(dimValue(dim())).toBeCloseTo(30, 6); expect(Object.values(dim().links!)).toContain(flat().id);
  });

  it('zamiana na przekrój i z powrotem, plik', async () => {
    const back = asSection(doc, flat())!; expect(back.section!.profile).toBeUndefined(); doc.transact('p', (tx) => tx.replace(back)); await updater.ready(); expect(texts(views().find((e) => e.section)!)).toEqual(['A–A']); expect(arcs(doc.views.lines(views().find((e) => e.section)!).visible).some((c) => c.r > 24)).toBe(true);
    const e = views().find((x) => x.section)!; const next = asProfile(doc, e, 'on')!; doc.transact('p', (tx) => tx.replace(next)); await updater.ready(); expect(flat().p).toEqual({ x: expect.closeTo(190, 6), y: expect.closeTo(200, 6) }); expect(arcs(doc.views.lines(flat()).visible).every((c) => c.r < 16)).toBe(true);
    const raw = save(doc); expect(JSON.parse(raw).version).toBe(18); const d2 = new Drawing(); d2.load(parse(raw)); expect(JSON.stringify(snapshot(d2))).toBe(state()); const bad = JSON.parse(raw); const l = bad.layouts[0].entities.find((x: { section?: unknown }) => x.section); l.section.profile = 'x'; expect(parse(JSON.stringify(bad)).layouts![0]!.entities.some((x) => x.type === 'view' && x.section)).toBe(false);
  });
});

describe('litery', () => {
  it('są różne, także gdy kład bez litery staje się przekrojem albo odchodzi od linii', async () => {
    await klad('190,203', '190,140'); await klad('250,200', '330,120'); expect(texts(flat(1))).toEqual(['A–A']);
    doc.transact('p', (tx) => tx.replace(asSection(doc, flat(0))!)); await updater.ready(); expect(texts(views().find((e) => e.section && !e.section.profile)!)).toEqual(['B–B']); while (views().some((e) => e.section && !e.section.profile)) doc.undo(); await updater.ready();
    doc.transact('p', (tx) => tx.replace({ ...flat(0), p: v(170, 130) })); expect(views().filter((e) => e.section).map((e) => texts(e)[0]).sort()).toEqual(['A–A', 'B–B']);
  });
});

describe('odmowy i rozsuwanie', () => {
  it('mówi, dlaczego się nie da', async () => {
    type('KLAD', '10,10'); expect(log.at(-1)).toMatch(/nie ma/); cad.cancel(); doc.activate(0); type('KLAD'); expect(log.at(-1)).toContain('arkusz'); expect(cad.active).toBeFalsy();
  });
  it('rozsunięcie trzyma kład na linii cięcia', async () => {
    await klad('190,203', '190,150'); await klad('250,200', '250,200'); doc.transact('d', (tx) => { tx.replace({ ...flat(0), p: v(190, 176) }); }); expect(collisions(doc, doc.layout!).length).toBeGreaterThan(0);
    type('ROZSUN'); await settle(); expect(collisions(doc, doc.layout!)).toEqual([]); const m = doc.views.map(front()); expect(flat(0).p.x).toBeCloseTo(m.toPaper({ x: 50, y: 0 }).x, 6); expect(texts(flat(0))).toEqual([]); expect(flat(1).p).toEqual({ x: expect.closeTo(m.toPaper({ x: 110, y: 0 }).x, 6), y: expect.closeTo(m.toPaper({ x: 110, y: 0 }).y, 6) });
  });
});
