import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { COMMANDS } from '../src/commands';
import { chooseHoles } from '../src/commands/holeEdit';
import { holdHole } from '../src/commands/holes';
import { ovalWave, smooth } from '../src/document/cutout';
import { Drawing } from '../src/document/document';
import { addLayout } from '../src/document/layout';
import type { DimEnt, SolidEnt, ViewEnt } from '../src/document/types';
import { viewsOf } from '../src/document/viewSet';
import { type Curve, type Path, arc, curveBox, lengthOf, pathCurves, seg, signedArea } from '../src/geometry/curves';
import { I3 } from '../src/geometry/mat3d';
import { v } from '../src/geometry/vec';
import { splitByLoop, trimLoops } from '../src/geometry/loopcut';
import { CommandManager, Selection } from '../src/interaction/command';
import { gripsOf } from '../src/interaction/grips';
import { View } from '../src/interaction/view';
import { ViewUpdater } from '../src/interaction/viewUpdater';
import { parse, save, snapshot } from '../src/io/native';
import { runJob } from '../src/kernel/ops';
import type { HoleSpec, Job, JobResult } from '../src/kernel/protocol';

const total = (l: readonly Curve[]) => l.reduce((n, c) => n + lengthOf(c), 0);
const areaOf = (l: readonly Path[]) => l.reduce((n, p) => n + Math.abs(signedArea(pathCurves(p))), 0);
const square = [v(0, 0), v(10, 0), v(10, 10), v(0, 10)];

describe('ucinanie obrysem', () => {
  it('dzieli odcinki, łuki i okręgi na środek i resztę', () => {
    const a = splitByLoop([seg(v(-5, 5), v(15, 5)), seg(v(2, 2), v(4, 4)), seg(v(20, 0), v(30, 0))], square);
    expect(total(a.inside)).toBeCloseTo(10 + Math.hypot(2, 2), 9); expect(total(a.outside)).toBeCloseTo(20, 9);
    const o = splitByLoop([arc(v(10, 5), 2, 0, 2 * Math.PI)], square);
    expect(total(o.inside)).toBeCloseTo(2 * Math.PI, 9); expect(total(o.outside)).toBeCloseTo(2 * Math.PI, 9); expect(o.inside).toHaveLength(1);
    expect(total(splitByLoop([arc(v(5, 5), 2, 1, 2 * Math.PI)], square).inside)).toBeCloseTo(4 * Math.PI, 9);
  });

  it('pola z otworami: część w środku i część poza', () => {
    const plate: Path[] = [{ closed: true, pts: [v(-10, -3), v(30, -3), v(30, 7), v(-10, 7)] }, { closed: true, pts: [{ x: 3, y: 4, bulge: 1 }, { x: 7, y: 4, bulge: 1 }] }];
    const parity = (l: readonly Path[]) => { const s = l.map((p) => Math.abs(signedArea(pathCurves(p)))); return s; };
    const inside = trimLoops(plate, square, true); expect(parity(inside).sort((x, y) => y - x).map((n) => Math.round(n * 1e6) / 1e6)).toEqual([70, Math.round(4 * Math.PI * 1e6) / 1e6]);
    expect(areaOf(trimLoops([plate[0]!], square, false))).toBeCloseTo(400 - 70, 6);
    expect(trimLoops(plate, [v(100, 100), v(110, 100), v(110, 110)], true)).toEqual([]);
    // Obrys cały w materiale staje się brzegiem kreskowania.
    expect(areaOf(trimLoops([{ closed: true, pts: [v(-50, -50), v(50, -50), v(50, 50), v(-50, 50)] }], square, true))).toBeCloseTo(100, 6);
  });

  it('falista granica mieści się w prostokącie i jest gładka', () => {
    const w = ovalWave(v(0, 0), v(60, 40), 1);
    const line = smooth(w);
    const xs = line.map((p) => p.x), ys = line.map((p) => p.y);
    expect(Math.min(...xs)).toBeGreaterThan(-0.5); expect(Math.max(...xs)).toBeLessThan(60.5); expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(54); expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(35);
    // Żadnego ostrego załamania między kolejnymi odcinkami.
    line.forEach((p, i) => { const [a, b] = [line[(i + 1) % line.length]!, line[(i + 2) % line.length]!]; const t = Math.atan2(b.y - a.y, b.x - a.x) - Math.atan2(a.y - p.y, a.x - p.x); expect(Math.cos(t)).toBeGreaterThan(0.8); });
  });
});

let oc: OpenCascadeInstance;
beforeAll(async () => { oc = await loadForNode(); }, 30000);
let doc: Drawing; let sel: Selection; let cad: CommandManager; let log: string[]; let updater: ViewUpdater;
const solve = (job: Job) => ({ done: (async (): Promise<JobResult> => runJob(oc, job))(), cancel: () => {} });
const type = (...rows: string[]) => rows.forEach((r) => cad.submit(r));
const settle = async () => { for (let i = 0; i < 80 && cad.active; i++) await new Promise((r) => setTimeout(r, 5)); await updater.ready(); };
const page = () => doc.layoutList[0]!.id;
const look = (l: string) => viewsOf(doc, page()).find((e) => e.look === l && !e.section && !e.detail)!;
const solid = () => [...doc.entitiesOf(0).values()].find((e): e is SolidEnt => e.type === 'solid')!;
const dims = () => [...doc.entitiesOf(page()).values()].filter((e): e is DimEnt => e.type === 'dim');
const drill = async (spec: HoleSpec, ...rows: string[]) => { holdHole(spec); type('OTWOR', ...rows, ''); await settle(); };
const cut = async (...rows: string[]) => { type('WYRWANIE', ...rows); await settle(); };
const hatched = (e: ViewEnt = look('front')) => doc.views.drafts(e).flatMap((d) => (d.type === 'hatch' && d.pattern === 'ANSI31' ? [...d.loops] : []));
const waves = (e: ViewEnt = look('front')) => doc.views.drafts(e).filter((d) => d.type === 'polyline' && d.weight === 0.18);
/** Pionowe kreski rzutu na odciętej x. */
const at = (x: number, l = 'front') => doc.views.lines(look(l)).visible.filter((c) => c.t === 'seg' && Math.abs(c.a.x - x) < 1e-6 && Math.abs(c.b.x - x) < 1e-6);

/**
 * Klocek 120 × 60 × 40 z dwoma otworami od góry: Ø10 na 25 mm w (30, 15) i Ø8 na 20 mm w (90, 45).
 * Rzut z przodu w skali 1:1 w (200, 220): x od 140 do 260, y od 200 do 240; z góry w (200, 120): y od 90 do 150.
 */
beforeEach(async () => {
  doc = new Drawing(); sel = new Selection(doc); log = [];
  const view = new View(); view.width = 1200; view.height = 800; view.center = v(210, 150); view.scale = 2;
  doc.onNotice((m) => log.push(m));
  updater = new ViewUpdater(doc, solve, (m) => log.push(m));
  cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: () => {}, changed: () => {}, solve }, COMMANDS);
  holdHole(null); chooseHoles(null);
  doc.transact('t', (tx) => tx.add({ type: 'solid', shape: runJob(oc, { op: 'box', w: 120, d: 60, h: 40 }).shapes![0]!, m: I3 }));
  const l = doc.transact('a', (tx) => addLayout(doc, tx, {}, false)); doc.activate(l.id);
  type('RZUTY', 'S', '1', 'P', '200,220', 'G', '200,120', ''); await updater.ready();
  await drill({ d: 10, depth: 25, flat: true }, '170,105'); await drill({ d: 8, depth: 20, flat: true }, '230,135');
});

describe('WYRWANIE', () => {
  it('pokazuje otwór w przekroju przez jego oś, a reszta rzutu zostaje widokiem', async () => {
    await cut('155,208', '185,246', '');
    const [c] = look('front').cutouts!; expect(c!.hole).toEqual([solid().id, 1]); expect(log.at(-1)).toContain('Ø10');
    // Ściany otworu widać w całości, drugiego otworu nie widać wcale.
    expect(at(165).map((x) => Math.round(lengthOf(x) * 1e6) / 1e6)).toEqual([25]); expect(at(175)).toHaveLength(1); expect(at(226)).toEqual([]);
    // Zarys klocka jest w jednym kawałku, także w miejscu przejścia przez granicę.
    expect(at(140)).toHaveLength(1);
    const bottom = doc.views.lines(look('front')).visible.filter((x) => x.t === 'seg' && Math.abs(x.a.y - 200) < 1e-6 && Math.abs(x.b.y - 200) < 1e-6); expect(total(bottom)).toBeCloseTo(120, 6);
    // Granica jest cienka i nie wychodzi poza klocek.
    expect(waves()).not.toHaveLength(0);
    for (const w of waves()) if (w.type === 'polyline') { expect(w.pts.length).toBeGreaterThan(8); for (const p of w.pts) { expect(p.y).toBeLessThan(240 + 1e-3); expect(p.x).toBeGreaterThan(154); expect(p.x).toBeLessThan(186); } }
    // Kreskowanie i otwór razem wypełniają obrys w granicach klocka.
    const loop = smooth(c!.pts).map((p) => doc.views.map(look('front')).toPaper(p));
    const body = trimLoops([{ closed: true, pts: [v(140, 200), v(260, 200), v(260, 240), v(140, 240)] }], loop, true);
    expect(areaOf(hatched()) + 10 * 25).toBeCloseTo(areaOf(body), 4);
  });

  it('niewidoczne krawędzie zostają poza wyrwaniem, a w środku ich nie ma', async () => {
    const before = total(doc.views.lines(look('front')).hidden);
    await cut('155,208', '185,246', '');
    const hidden = doc.views.lines(look('front')).hidden;
    expect(look('front').hidden).toBe(true); expect(total(hidden)).toBeLessThan(before - 50);
    // Drugi otwór nadal jest kreskowany.
    expect(hidden.some((c) => Math.abs(curveBox(c).minX - 226) < 1e-6)).toBe(true); expect(hidden.some((c) => curveBox(c).minX > 160 && curveBox(c).maxX < 180 && curveBox(c).minY > 214)).toBe(false);
  });

  it('własna granica, płaszczyzna ze środka i z innego rzutu', async () => {
    await cut('R', '200,210', '220,212', '216,232', '202,234', '', '');
    expect(look('front').cutouts![0]!.pts).toHaveLength(4); expect(look('front').cutouts![0]!.hole).toBeUndefined(); expect(log.at(-1)).toContain('środek');
    doc.undo();
    // Płaszczyzna y = 45 na rzucie z góry przechodzi przez drugi otwór.
    await cut('155,208', '245,246', 'P', '200,135', '');
    expect(look('front').cutouts![0]!.depth).toBeCloseTo(-45, 9); expect(at(226)).toHaveLength(1); expect(at(165)).toEqual([]);
  });

  it('kilka na jednym rzucie, usuwanie i odmowy', async () => {
    await cut('155,208', '185,246', ''); await cut('215,212', '245,246', '');
    expect(look('front').cutouts).toHaveLength(2); expect(at(165)).toHaveLength(1); expect(at(226)).toHaveLength(1);
    await cut('U', '170,230'); expect(look('front').cutouts).toHaveLength(1); expect(at(165)).toEqual([]); expect(at(226)).toHaveLength(1);
    await cut('U', '230,230'); expect('cutouts' in look('front')).toBe(false); expect(hatched()).toEqual([]);
    type('WYRWANIE', '20,20', '40,40'); expect(log.at(-1)).toContain('na żadnym rzucie'); cad.cancel();
    doc.activate(0); type('WYRWANIE'); expect(cad.active).toBeNull(); expect(log.at(-1)).toContain('arkusz');
  });
});

describe('wyrwanie na arkuszu', () => {
  it('idzie za otworem, a cofnięcie oddaje wszystko co do bajta', async () => {
    const start = JSON.stringify(look('front'));
    await cut('155,208', '185,246', '');
    const mine = JSON.stringify(look('front')); const wave = JSON.stringify(waves());
    type('PRZESUNOTWOR', '170,105', '190,115'); await settle();
    expect(at(185)).toHaveLength(1); expect(at(195)).toHaveLength(1); expect(JSON.stringify(look('front'))).toBe(mine);
    for (const w of waves()) if (w.type === 'polyline') for (const p of w.pts) expect(p.x).toBeGreaterThan(174);
    doc.undo(); await updater.ready(); expect(JSON.stringify(waves())).toBe(wave);
    doc.undo(); await updater.ready(); expect(JSON.stringify(look('front'))).toBe(start); expect(hatched()).toEqual([]);
  });

  it('cofnięcie zmiany bryły na arkuszu odświeża też rysunek rzutów', async () => {
    type('PRZESUNOTWOR', '170,105', '190,115'); await settle();
    const drawn = new Set<number>(); doc.onChange((e) => { if (e.space === page()) for (const id of e.ids ?? []) drawn.add(id); });
    doc.undo(); await updater.ready();
    expect(at(140)).toHaveLength(1); expect(drawn.has(look('front').id)).toBe(true); expect(drawn.has(look('top').id)).toBe(true);
  });

  it('wymiary zostają na miejscu, a otwór da się zwymiarować', async () => {
    type('DLI', '140,200', '260,200', '200,185'); type('DLI', '140,200', '140,240', '125,220'); const was = JSON.stringify(dims());
    await cut('155,208', '185,246', ''); expect(JSON.stringify(dims())).toBe(was);
    type('DLI', '165,240', '175,240', '170,255'); expect(dims()[2]!.links).toBeDefined();
    doc.undo(); doc.undo(); await updater.ready(); expect(JSON.stringify(dims())).toBe(was);
  });

  it('z półprzekrojem, przerwaniem i szczegółem', async () => {
    await cut('155,208', '185,246', '');
    sel.replace([look('front').id]); type('POLPRZEKROJ', ''); await settle(); expect(at(165)).toHaveLength(1); expect(hatched().length).toBeGreaterThan(1); doc.undo(); await updater.ready();
    sel.replace([look('front').id]); type('PRZERWIJ', 'T', '195,220', '250,220'); await settle(); expect(look('front').breaks).toHaveLength(1); expect(waves().length).toBeGreaterThan(2); doc.undo(); await updater.ready();
    sel.clear(); type('SZCZEGOL', '170,225', '14', '330,200'); await settle();
    const d = viewsOf(doc, page()).find((e) => e.detail)!; expect(d.cutouts).toEqual(look('front').cutouts); expect(hatched(d).length).toBeGreaterThan(0);
  });

  it('w wyrwaniu się nie wierci, a uchwyt je przesuwa', async () => {
    await cut('155,208', '185,246', '');
    holdHole({ d: 3, depth: 5 }); type('OTWOR', '160,225'); expect(log.at(-1)).toContain('przekr'); cad.cancel();
    const g = gripsOf(look('front'), 1, doc.settings, doc); expect(g).toHaveLength(2); expect(g[1]!.p.x).toBeCloseTo(170, 0);
    const p = g[1]!.p; doc.transact('g', (tx) => tx.replace(g[1]!.move(v(p.x + 6, p.y)))); await updater.ready();
    for (const w of waves()) if (w.type === 'polyline') for (const q of w.pts) expect(q.x).toBeGreaterThan(160);
    expect(look('front').cutouts![0]!.hole).toBeDefined();
  });

  it('własny plik', async () => {
    await cut('155,208', '185,246', '');
    const text = save(doc); expect(JSON.parse(text).version).toBe(16);
    const back = new Drawing(); back.load(parse(text)); expect(JSON.stringify(snapshot(back))).toBe(JSON.stringify(snapshot(doc)));
    expect(back.views.missing([page()])).toEqual([]);
    for (const cutouts of [[{ pts: [] }], [{ pts: [v(0, 0), v(1, 0), { x: 1 }] }], 3]) { const raw = JSON.parse(text); Object.assign(raw.layouts[0].entities.find((e: ViewEnt) => e.cutouts), { cutouts }); expect(parse(JSON.stringify(raw)).layouts![0]!.entities.filter((e) => e.type === 'view')).toHaveLength(1); }
  });
});
