import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { COMMANDS } from '../src/commands';
import { collisions } from '../src/document/arrange';
import { detailCircle, detailScale } from '../src/document/detail';
import { dimLabel } from '../src/document/dimension';
import { Drawing } from '../src/document/document';
import { boundsOf, explode } from '../src/document/entity';
import { addLayout, duplicateLayout, mainScale } from '../src/document/layout';
import { fixedPoints } from '../src/document/points';
import type { DimEnt, Draft, HatchEnt, LeaderEnt, Shape, SolidEnt, ViewEnt } from '../src/document/types';
import { viewDraft, viewsOf } from '../src/document/viewSet';
import { insideLoops } from '../src/geometry/clip';
import { type Curve, type Path, arc, curvesToPath, flattenPath, lengthOf, pointAt, seg } from '../src/geometry/curves';
import { clipCurve, clipLoops } from '../src/geometry/disc';
import { I3 } from '../src/geometry/mat3d';
import { type Vec, dist, v } from '../src/geometry/vec';
import { CommandManager, Selection } from '../src/interaction/command';
import { gripsOf } from '../src/interaction/grips';
import { type SnapKind, findSnap } from '../src/interaction/snap';
import { View } from '../src/interaction/view';
import { ViewUpdater } from '../src/interaction/viewUpdater';
import { readDxf } from '../src/io/dxfRead';
import { writeDxf } from '../src/io/dxfWrite';
import { parse, save, snapshot } from '../src/io/native';
import { runJob } from '../src/kernel/ops';
import type { Job, JobResult } from '../src/kernel/protocol';

describe('przycinanie do koła', () => {
  const O = v(0, 0);
  const inside = (c: Curve) => [0.01, 0.25, 0.5, 0.75, 0.99].every((t) => dist(pointAt(c, t), O) <= 10 + 1e-6);

  it('odcinki i łuki', () => {
    const one = clipCurve(seg(v(-20, 6), v(20, 6)), O, 10);
    expect(one).toHaveLength(1); expect(lengthOf(one[0]!)).toBeCloseTo(16, 9);
    expect(clipCurve(seg(v(-3, 0), v(3, 1)), O, 10)).toEqual([seg(v(-3, 0), v(3, 1))]);
    expect(clipCurve(seg(v(-20, 12), v(20, 12)), O, 10)).toEqual([]);
    // Okrąg, który wchodzi w koło dwa razy przecięty, zostaje jednym łukiem, a nie dwoma przy zerze kąta.
    const part = clipCurve(arc(v(10, 0), 6, 0, 2 * Math.PI), O, 10);
    expect(part).toHaveLength(1); expect(inside(part[0]!)).toBe(true);
    const other = clipCurve(arc(v(-10, 0), 6, 0, 2 * Math.PI), O, 10);
    expect(other).toHaveLength(1); expect(inside(other[0]!)).toBe(true);
    expect(clipCurve(arc(v(2, 0), 3, 0, 2 * Math.PI), O, 10)).toEqual([arc(v(2, 0), 3, 0, 2 * Math.PI)]);
    expect(clipCurve(arc(O, 12, 0, 2 * Math.PI), O, 10)).toEqual([]);
    // Długi łuk może wejść w koło dwa razy.
    const twice = clipCurve(arc(v(0, 9), 6, 0, 2 * Math.PI), O, 10);
    expect(twice.every(inside)).toBe(true);
  });

  /** Sprawdza wynik punkt po punkcie: w środku tam, gdzie i obszar, i koło. */
  const check = (loops: Path[], c = O, r = 10, name = '') => {
    const out = clipLoops(loops, c, r);
    const [a, b] = [loops, out].map((l) => l.map((p) => flattenPath({ ...p, closed: true }, 1e-3)));
    let wrong = 0; let hits = 0;
    for (let i = 0; i < 60; i++) for (let j = 0; j < 60; j++) {
      const p = v(c.x + ((i + 0.513) / 30 - 1) * r * 1.2, c.y + ((j + 0.487) / 30 - 1) * r * 1.2);
      const d = dist(p, c);
      if (Math.abs(d - r) < 0.02) continue;
      const want = d < r && insideLoops(p, a!);
      if (want) hits++;
      if (want !== insideLoops(p, b!)) wrong++;
    }
    expect([name, wrong]).toEqual([name, 0]);
    return { out, hits };
  };
  const rect = (x0: number, y0: number, x1: number, y1: number): Path => ({ closed: true, pts: [v(x0, y0), v(x1, y0), v(x1, y1), v(x0, y1)] });
  const ring = (x: number, y: number, r: number): Path => curvesToPath([arc(v(x, y), r, 0, 2 * Math.PI)], true);

  it('obszary kreskowania', () => {
    expect(check([rect(-20, -20, 20, 0)]).hits).toBeGreaterThan(500);
    check([rect(-4, -4, 4, 4)]); check([rect(-30, -30, 30, 30)]); expect(clipLoops([rect(20, 20, 30, 30)], O, 10)).toEqual([]);
    check([rect(-20, -3, 20, 3)]); check([rect(-20, -20, 20, 20), ring(0, 0, 4)]); check([rect(-20, -20, 20, 20), ring(9, 0, 5)]); check([rect(-20, -20, 0, 20), rect(4, -20, 6, 20)]);
    check([rect(-20, -20, 20, 20), ring(0, 0, 14)]); check([ring(8, 0, 6), ring(8, 0, 3)]);
    // Bok przechodzi dokładnie przez środek, róg leży na okręgu, bok jest styczny.
    check([rect(0, -20, 20, 20)]); check([rect(6, 8, 20, 20)]); check([rect(-20, 10, 20, 20)]); check([rect(-20, -20, 20, 10)]);
  });

  it('losowe wielokąty z otworami', () => {
    let seed = 3;
    const r = (a: number, b: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return a + (seed / 2147483648) * (b - a); };
    for (let k = 0; k < 60; k++) {
      const n = 3 + Math.floor(r(0, 6));
      const c = v(r(-12, 12), r(-12, 12));
      const star: Path = { closed: true, pts: Array.from({ length: n }, (_, i) => { const a = ((i + r(0, 0.8)) * 2 * Math.PI) / n; const l = r(5, 18); return { x: c.x + l * Math.cos(a), y: c.y + l * Math.sin(a), ...(r(0, 1) < 0.3 && { bulge: r(0.05, 0.3) }) }; }) };
      check([star, ring(c.x, c.y, r(1, 3))], O, 10, `próba ${k}`);
    }
  });
});

let oc: OpenCascadeInstance;
let plate: Shape; let longer: Shape;
beforeAll(async () => {
  oc = await loadForNode();
  const make = (w: number) => runJob(oc, { op: 'extrude', height: 20, profiles: [{ outer: { closed: true, pts: [v(0, 0), v(w, 0), v(w, 50), v(0, 50)] }, holes: [{ closed: true, pts: [{ x: 40, y: 25, bulge: 1 }, { x: 20, y: 25, bulge: 1 }] }] }] }).shapes![0]!;
  plate = make(100); longer = make(115);
}, 30000);

let doc: Drawing; let sel: Selection; let cad: CommandManager; let log: string[]; let jobs: Job[]; let updater: ViewUpdater;
const solve = (job: Job) => ({ done: (async (): Promise<JobResult> => { jobs.push(job); return runJob(oc, job); })(), cancel: () => {} });
const type = (...rows: string[]) => rows.forEach((r) => cad.submit(r));
const views = () => viewsOf(doc, doc.active);
const top = () => views().find((e) => !e.section && !e.detail)!;
const details = () => views().filter((e) => e.detail);
const near = (a: Vec, b: Vec, n = 6) => { expect(a.x).toBeCloseTo(b.x, n); expect(a.y).toBeCloseTo(b.y, n); };
const circle = (e = details()[0]!) => detailCircle(doc, e)!;
const texts = (e: ViewEnt) => doc.views.drafts(e).flatMap((d) => (d.type === 'text' ? [d.text] : []));
const solid = () => [...doc.entitiesOf(0).values()].find((e): e is SolidEnt => e.type === 'solid')!;
const swap = async (shape: Shape) => { doc.transact('bryła', (tx) => tx.replace({ ...solid(), shape })); await updater.ready(); };
const state = () => JSON.stringify(snapshot(doc));

/** Płyta z góry w skali 1:1 w punkcie 200,100: zajmuje 150..250 × 75..125, otwór Ø20 jest w 180,100. */
beforeEach(async () => {
  doc = new Drawing(); sel = new Selection(doc); log = []; jobs = [];
  const view = new View(); view.width = 1000; view.height = 700; view.center = v(210, 148); view.scale = 2;
  doc.onNotice((m) => log.push(m));
  updater = new ViewUpdater(doc, solve, (m) => log.push(m));
  cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: () => {}, changed: () => {}, solve }, COMMANDS);
  doc.transact('t', (tx) => tx.add({ type: 'solid', shape: plate, m: I3 }));
  const l = doc.transact('a', (tx) => addLayout(doc, tx, {}, false));
  doc.activate(l.id);
  type('RZUTY', 'S', '1', 'G', '200,100', '');
  await updater.ready();
});

describe('komenda', () => {
  it('kółko na rzucie, powiększony fragment obok i żadnej nowej pracy dla silnika', async () => {
    const work = jobs.length;
    type('SZCZEGOL', '250,125', '8', '330,220');
    await updater.ready();
    expect(jobs.length).toBe(work);
    const [d] = details();
    expect(d!.detail).toMatchObject({ name: 'A', parent: top().id, r: 8 });
    expect(d!.scale).toBe(0.5); near(d!.p, v(330, 220));
    near(circle().c, v(250, 125)); expect(circle().r).toBeCloseTo(8, 9);
    expect(texts(d!)).toContain('A (2:1)'); expect(texts(top())).toContain('A');
    // Narożnik płyty wypada w środku szczegółu, a wszystko mieści się w kole o promieniu 16 mm.
    const { visible, body } = doc.views.lines(d!);
    expect(visible.length).toBeGreaterThan(0);
    for (const c of visible) for (const t of [0, 0.3, 0.7, 1]) expect(dist(pointAt(c, t), v(330, 220))).toBeLessThan(16 + 1e-6);
    expect(body.maxX - body.minX).toBeCloseTo(32, 6);
    expect(cad.active).toBeNull();
  });

  it('skalę można podać, a litery nie powtarzają się z przekrojami', () => {
    type('SZCZEGOL', '180,110', '6', 'S', '0,2', '330,220');
    expect(details()[0]!.scale).toBe(0.2); expect(texts(details()[0]!)).toContain('A (5:1)');
    type('PRZEKROJ'); cad.answer({ t: 'pick', e: top(), p: v(0, 0) }); type('150,100', '250,100', '200,30');
    expect(views().find((e) => e.section)!.section!.name).toBe('B');
    type('SZCZEGOL', '250,75', '5', '330,150');
    expect(details()[1]!.detail!.name).toBe('C');
  });

  it('poza rzutem i na szczególe nie da się go zacząć', () => {
    type('SZCZEGOL', '20,20');
    expect(log.at(-1)).toContain('rzut'); expect(cad.active).not.toBeNull();
    cad.cancel();
    type('SZCZEGOL', '250,125', '8', '330,220');
    type('SZCZEGOL', '330,220');
    expect(log.at(-1)).toContain('rzut'); cad.cancel();
    expect(details()).toHaveLength(1);
    doc.activate(0); type('SZCZEGOL'); expect(cad.active).toBeNull(); expect(log.at(-1)).toContain('arkusz');
  });

  it('skala dobiera się do wielkości kółka', () => {
    expect(detailScale(1, 8)).toBe(0.5); expect(detailScale(1, 3)).toBe(0.2); expect(detailScale(1, 25)).toBe(0.5); expect(detailScale(10, 4)).toBe(2); expect(detailScale(0.02, 4)).toBeCloseTo(0.01, 9);
  });
});

describe('promień wskazany myszą', () => {
  it('kursor nie przyciąga się z powrotem do środka, od którego mierzymy', () => {
    doc.activate(0);
    const e = doc.transact('l', (tx) => tx.add({ type: 'line', a: v(200, 200), b: v(260, 200) }));
    const opt = { modes: new Set<SnapKind>(['end']), base: v(200, 200) };
    expect(findSnap(doc, v(204, 201), 2, opt)?.p).toEqual(v(200, 200));
    expect(findSnap(doc, v(204, 201), 2, { ...opt, measure: true })).toBeNull();
    expect(findSnap(doc, v(258, 201), 2, { ...opt, measure: true })?.p).toEqual(v(260, 200));
    expect(e.type).toBe('line');
  });

  it('kliknięcie w sam środek nie daje promienia zero', () => {
    type('C', '10,10');
    cad.click(v(10, 10));
    expect(cad.active?.name).toBe('CIRCLE'); expect(log.at(-1)).toContain('dalej');
    cad.click(v(13, 14));
    expect([...doc.entities.values()].filter((x) => x.type === 'circle')).toMatchObject([{ r: 5 }]);
  });
});

describe('wymiary na szczególe', () => {
  beforeEach(() => type('SZCZEGOL', '180,100', '14', '330,200'));
  const dims = () => [...doc.entities.values()].filter((e): e is DimEnt => e.type === 'dim');
  const label = (d: DimEnt) => dimLabel(d, doc.settings);

  it('pokazują prawdziwy rozmiar i jadą ze szczegółem', () => {
    const k = 1 / details()[0]!.scale;
    type('DLI', `${330 - 10 * k},200`, `${330 + 10 * k},200`, '330,240');
    expect(label(dims()[0]!)).toBe('20');
    expect(dims()[0]!.links).toBeDefined();
    doc.transact('przesuń', (tx) => tx.replace({ ...details()[0]!, p: v(300, 210) }));
    near(dims()[0]!.a, v(300 - 10 * k, 210));
    expect(label(dims()[0]!)).toBe('20');
  });

  it('nie przyciągają do ucięć na okręgu, bo to nie są końce krawędzi', () => {
    type('SZCZEGOL', '250,125', '8', '330,100');
    const d = details()[1]!;
    const R = 8 / d.scale;
    const pts = fixedPoints(d, doc.contextOf(doc.active)).map((h) => h.p);
    expect(pts.some((p) => dist(p, d.p) < 1e-6)).toBe(true);
    expect(pts.every((p) => dist(p, d.p) < R - 1e-6)).toBe(true);
  });

  it('odnośnik na szczególe też za nim idzie', () => {
    const k = 1 / details()[0]!.scale;
    type('LEADER', `330,${200 + 10 * k}`, '360,250', 'Otwór');
    const l = [...doc.entities.values()].find((e): e is LeaderEnt => e.type === 'leader')!;
    expect(l.links).toEqual({ 0: details()[0]!.id });
    doc.transact('przesuń', (tx) => tx.replace({ ...details()[0]!, p: v(310, 200) }));
    near((doc.entities.get(l.id) as LeaderEnt).tips[0]!, v(310, 200 + 10 * k));
  });
});

describe('zmiany', () => {
  it('rzut przesunięty: kółko jedzie z nim, a szczegół stoi', () => {
    type('SZCZEGOL', '250,125', '8', '330,220');
    doc.transact('w', (tx) => tx.replace({ ...top(), p: v(180, 110) }));
    near(circle().c, v(230, 135)); near(details()[0]!.p, v(330, 220));
    doc.transact('s', (tx) => tx.replace({ ...top(), scale: 2 }));
    expect(circle().r).toBeCloseTo(4, 9);
  });

  it('bryła rośnie: szczegół narożnika idzie za narożnikiem, otworu zostaje, a cofanie wraca co do bajta', async () => {
    type('SZCZEGOL', '250,125', '8', '330,220', 'SZCZEGOL', '180,110', '5', '330,150');
    const before = state();
    const corner = JSON.stringify(doc.views.lines(details()[0]!).visible.map((c) => lengthOf(c).toFixed(6)).sort());
    await swap(longer);
    near(circle(details()[0]!).c, v(265, 125)); near(circle(details()[1]!).c, v(180, 110));
    expect(JSON.stringify(doc.views.lines(details()[0]!).visible.map((c) => lengthOf(c).toFixed(6)).sort())).toBe(corner);
    doc.undo(); doc.activate(doc.layoutList[0]!.id); await updater.ready();
    expect(state()).toBe(before);
  });

  it('szczegół podcięcia idzie za całym podcięciem, choć obok są podobne krawędzie, a bez niego zostaje na miejscu', () => {
    doc.transact('czyść', (tx) => { for (const e of [...doc.entities.values()]) tx.erase(e.id); });
    const e = doc.transact('rzut', (tx) => tx.add(viewDraft('front', v(200, 100), { x: 0, y: 0, z: 0 }, 1, null))) as ViewEnt;
    // Wałek: podstawa 60 szeroka do wysokości z, podcięcie 3 mm głębokie na 2 i czop 36 szeroki do 90 + d.
    const show = (z: number, high: number, groove: boolean, turn = 0) => {
      const side = (s: 1 | -1) => (groove ? [v(s * 30, 0), v(s * 30, z), v(s * 16, z), v(s * 16, z + 3), v(s * 18, z + 3), v(s * 18, high)] : [v(s * 30, 0), v(s * 30, z), v(s * 18, z), v(s * 18, high)]);
      const [a, b] = [side(1), side(-1)];
      const lines = [...[a, b].flatMap((l) => l.slice(1).map((p, i) => seg(l[i]!, p))), seg(a[0]!, b[0]!), seg(a.at(-1)!, b.at(-1)!), ...(groove ? [seg(v(-16, z), v(16, z)), seg(v(-16, z + 3), v(16, z + 3))] : [])];
      doc.views.set(doc.views.key(doc.entities.get(e.id) as ViewEnt), { visible: [...lines.slice(turn), ...lines.slice(0, turn)], hidden: [], axes: [] }); doc.refreshViews();
    };
    show(40, 90, true);
    type('SZCZEGOL', '218,143', '5.2', '330,200');
    near(circle().c, v(218, 143));
    for (const [z, high] of [[60, 110], [43, 90], [20, 90], [58, 91], [40, 130]] as const) {
      show(z, high, true, 5);
      near(circle().c, v(218, 100 + z + 3), 4);
      show(40, 90, true);
      near(circle().c, v(218, 143), 4);
    }
    show(40, 90, false);
    near(circle().c, v(218, 143));
  });

  it('gdy w kole jest jeden narożnik, o wyborze między podobnymi decyduje otoczenie', () => {
    doc.transact('czyść', (tx) => { for (const e of [...doc.entities.values()]) tx.erase(e.id); });
    const e = doc.transact('rzut', (tx) => tx.add(viewDraft('front', v(200, 100), { x: 0, y: 0, z: 0 }, 1, null))) as ViewEnt;
    // Trzy jednakowe schodki; cała listwa rośnie o 12 w górę, więc środkowy schodek trafia blisko dawnego górnego.
    const show = (d: number) => {
      const p = [v(60, 0), v(60, 20 + d), v(45, 20 + d), v(45, 30 + d), v(30, 30 + d), v(30, 40 + d), v(0, 40 + d), v(0, 0)];
      doc.views.set(doc.views.key(doc.entities.get(e.id) as ViewEnt), { visible: p.map((q, i) => seg(q, p[(i + 1) % p.length]!)), hidden: [], axes: [] }); doc.refreshViews();
    };
    show(0);
    type('SZCZEGOL', '245,130', '4', '330,200');
    for (const d of [12, 25, -8]) { show(d); near(circle().c, v(245, 130 + d), 4); show(0); near(circle().c, v(245, 130), 4); }
  });

  it('zmiana widoku rzutu przechodzi na szczegół, a jego usunięcie zostawia szczegół z ostrzeżeniem', async () => {
    type('SZCZEGOL', '250,125', '8', '330,220');
    doc.transact('widok', (tx) => tx.replace({ ...top(), look: 'front' }));
    await updater.ready();
    expect(details()[0]!.look).toBe('front');
    doc.undo(); await updater.ready();
    expect(details()[0]!.look).toBe('top');
    doc.transact('usuń', (tx) => tx.erase(top().id));
    expect(details()).toHaveLength(1); expect(detailCircle(doc, details()[0]!)).toBeNull();
    expect(log.at(-1)).toContain('Szczegół A');
    expect(doc.views.lines(details()[0]!).visible.length).toBeGreaterThan(0);
  });

  it('uchwyty na rzucie zmieniają środek i promień', () => {
    type('SZCZEGOL', '250,125', '8', '330,220');
    const g = gripsOf(details()[0]!, 1, doc.settings, doc);
    expect(g).toHaveLength(3);
    near(g[0]!.p, v(330, 220)); near(g[1]!.p, v(250, 125)); expect(dist(g[2]!.p, v(250, 125))).toBeCloseTo(8, 6);
    const moved = g[1]!.move(v(150, 75)) as ViewEnt;
    doc.transact('u', (tx) => tx.replace(moved));
    near(circle().c, v(150, 75)); near(details()[0]!.p, v(330, 220));
    const bigger = gripsOf(details()[0]!, 1, doc.settings, doc)[2]!.move(v(162, 75)) as ViewEnt;
    expect(bigger.detail!.r).toBeCloseTo(12, 6);
    expect(g[2]!.preview!(v(262, 125))).toMatchObject([{ type: 'circle', r: 12 }]);
  });

  it('powielony arkusz ma własne kółka', () => {
    type('SZCZEGOL', '250,125', '8', '330,220');
    const next = doc.transact('p', (tx) => duplicateLayout(doc, tx, doc.active))!;
    const [a, b] = [viewsOf(doc, next.id).find((e) => !e.detail)!, viewsOf(doc, next.id).find((e) => e.detail)!];
    expect(b.detail!.parent).toBe(a.id);
  });

  it('nie wyznacza skali w tabelce ani osi rzutów i robi sobie miejsce', async () => {
    type('SZCZEGOL', '250,125', '8', '200,220');
    doc.transact('kolejność', (tx) => { const e = top(); tx.erase(e.id); tx.add({ ...e, id: undefined } as unknown as Draft); });
    expect(mainScale(doc, doc.active)).toBe(1);
    doc.undo();
    // Szczegół w tej samej kolumnie co rzut może się od niego odsunąć na bok.
    doc.transact('na siebie', (tx) => tx.replace({ ...details()[0]!, p: v(200, 130) }));
    type('ROZSUN');
    expect(collisions(doc, doc.layoutList[0]!)).toEqual([]);
    near(top().p, v(200, 100), 0);
  });
});

describe('szczegół przekroju', () => {
  it('ma przycięte kreskowanie i idzie za odwróceniem przekroju', async () => {
    type('PRZEKROJ'); cad.answer({ t: 'pick', e: top(), p: v(0, 0) }); type('150,100', '250,100', '200,30');
    await updater.ready();
    const cut = () => views().find((e) => e.section && !e.detail)!;
    const b = doc.views.lines(cut()).body;
    // Krawędź otworu: x = 30 z lewej, środek wysokości.
    type('SZCZEGOL', `${b.minX + 30},${(b.minY + b.maxY) / 2}`, '6', '330,220');
    const [d] = details();
    const R = 6 / d!.scale;
    const hatch = doc.views.drafts(d!).filter((x): x is Draft & HatchEnt => x.type === 'hatch' && x.pattern === 'ANSI31');
    expect(hatch.length).toBe(1);
    for (const l of hatch[0]!.loops) for (const p of flattenPath({ ...l, closed: true }, 0.01)) expect(dist(p, d!.p)).toBeLessThan(R + 0.02);
    // Oznaczenie A–A zostaje przy przekroju i nie powtarza się na szczególe ani na rzucie.
    expect(texts(d!)).toEqual(['B (5:1)']);
    expect(texts(top()).filter((t) => t === 'A')).toHaveLength(2);
    expect(texts(cut())).toEqual(expect.arrayContaining(['A–A', 'B']));
    const other = { ...cut().section!, name: 'Z' };
    doc.transact('nazwa', (tx) => tx.replace({ ...cut(), section: other }));
    expect(details()[0]!.section!.name).toBe('Z');
  });
});

describe('pliki', () => {
  beforeEach(() => type('SZCZEGOL', '250,125', '8', '330,220'));
  it('własny format otwiera się bez silnika i zapisuje linie tylko raz', () => {
    const text = save(doc);
    expect(JSON.parse(text).version).toBe(10);
    expect(JSON.parse(text).projections).toHaveLength(1);
    const next = new Drawing(); next.load(parse(text));
    expect(JSON.stringify(snapshot(next))).toBe(state());
    const l = next.layoutList[0]!.id;
    expect(next.views.missing([l])).toEqual([]);
    for (const bad of [5, {}, { name: 'A', parent: 1 }, { name: 'A', parent: 1, r: 0 }, { name: 2, parent: 1, r: 3 }]) {
      const raw = JSON.parse(text); const e = raw.layouts[0].entities.find((x: { detail?: unknown }) => x.detail); e.detail = bad;
      expect([bad, parse(JSON.stringify(raw)).layouts[0]!.entities.length]).toEqual([bad, 1]);
    }
  });

  it('po otwarciu pliku na rzutach od razu widać kółka i linie przekrojów', async () => {
    type('PRZEKROJ'); cad.answer({ t: 'pick', e: top(), p: v(0, 0) }); type('150,100', '250,100', '200,30');
    await updater.ready();
    const next = new Drawing(); next.load(parse(save(doc)));
    const l = next.layoutList[0]!.id;
    const on = viewsOf(next, l).find((e) => !e.detail && !e.section)!;
    const labels = next.views.drafts(on).flatMap((d) => (d.type === 'text' ? [d.text] : []));
    expect(labels.sort()).toEqual(['A', 'B', 'B']);
    // Obrys do wskazywania też musi obejmować oznaczenia.
    expect(next.search({ minX: 146, minY: 88, maxX: 147, maxY: 90 }, l).map((e) => e.id)).toContain(on.id);
  });

  it('DXF i rozbicie dostają to, co widać: linie w kole, kółko i podpisy', () => {
    const d = details()[0]!;
    const parts = explode(d, doc.contextOf(doc.active))!;
    expect(parts.filter((x) => x.type === 'circle')).toHaveLength(1);
    const back = readDxf(writeDxf(doc)).layouts[0]!.entities;
    expect(back.filter((e) => e.type === 'text').map((e) => (e.type === 'text' ? e.text : ''))).toEqual(expect.arrayContaining(['A (2:1)', 'A']));
    const ctx = doc.contextOf(doc.active);
    // Bez ramki i tabelki: tylko to, co leży wokół szczegółu.
    const here = back.filter((x) => x.type !== 'text').map((x) => boundsOf(x, ctx)).filter((b) => dist(v((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2), v(330, 220)) < 40);
    expect(here.length).toBeGreaterThan(2);
    for (const b of here) { expect(b.minX).toBeGreaterThan(330 - 16.01); expect(b.maxX).toBeLessThan(330 + 16.01); }
  });
});
