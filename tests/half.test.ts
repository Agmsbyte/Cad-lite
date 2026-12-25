import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { COMMANDS } from '../src/commands';
import { holdHole } from '../src/commands/holes';
import { dimLabel, dimShape, dimValue } from '../src/document/dimension';
import { Drawing } from '../src/document/document';
import { LOOKS } from '../src/document/looks';
import { addLayout } from '../src/document/layout';
import type { DimEnt, Draft, Shape, SolidEnt, ViewEnt } from '../src/document/types';
import { viewsOf } from '../src/document/viewSet';
import { type Curve, arc, curveBox, lengthOf, pathCurves, seg, signedArea } from '../src/geometry/curves';
import { cutCurve, cutLoop } from '../src/geometry/halfplane';
import { I3, type Mat3D, shift3 } from '../src/geometry/mat3d';
import { v } from '../src/geometry/vec';
import { CommandManager, Selection } from '../src/interaction/command';
import { View } from '../src/interaction/view';
import { ViewUpdater } from '../src/interaction/viewUpdater';
import { readDxf } from '../src/io/dxfRead';
import { writeDxf } from '../src/io/dxfWrite';
import { parse, save, snapshot } from '../src/io/native';
import { runJob } from '../src/kernel/ops';
import type { Job, JobResult } from '../src/kernel/protocol';

describe('ucinanie prostą', () => {
  const total = (l: readonly Curve[]) => l.reduce((n, c) => n + lengthOf(c), 0);
  it('odcinki i łuki zostają dokładne', () => {
    expect(cutCurve(seg(v(0, 0), v(10, 10)), 'x', 4, 1)).toEqual([seg({ x: expect.closeTo(4, 9), y: expect.closeTo(4, 9) } as never, v(10, 10))]);
    expect(cutCurve(seg(v(0, 0), v(10, 0)), 'x', 12, 1)).toEqual([]); expect(cutCurve(seg(v(0, 0), v(10, 0)), 'x', 12, -1)).toHaveLength(1);
    const ring = arc(v(0, 0), 10, 1, 2 * Math.PI);
    expect(total(cutCurve(ring, 'x', 0, 1))).toBeCloseTo(10 * Math.PI, 9); expect(cutCurve(ring, 'x', 0, 1)).toHaveLength(1);
    expect(total(cutCurve(ring, 'y', 5, 1))).toBeCloseTo(20 * Math.acos(0.5), 9); expect(total(cutCurve(ring, 'y', 5, -1))).toBeCloseTo(20 * (Math.PI - Math.acos(0.5)), 9);
    expect(cutCurve(ring, 'x', 10, -1)).toHaveLength(1); expect(cutCurve(ring, 'x', 10, 1)).toEqual([]);
  });
  it('to, co leży na samej osi, nie należy do żadnej połowy', () => {
    for (const side of [1, -1] as const) expect(cutCurve(seg(v(5, 0), v(5, 20)), 'x', 5, side)).toEqual([]);
  });
  it('pętle kreskowania z łukami', () => {
    const area = (l: readonly ReturnType<typeof cutLoop>[number][]) => l.reduce((n, p) => n + Math.abs(signedArea(pathCurves(p))), 0);
    const disc = { closed: true, pts: [{ x: -10, y: 0, bulge: 1 }, { x: 10, y: 0, bulge: 1 }] };
    expect(area(cutLoop(disc, 'x', 0, 1))).toBeCloseTo(50 * Math.PI, 9); expect(area(cutLoop(disc, 'y', 0, -1))).toBeCloseTo(50 * Math.PI, 9);
    // Litera C: prosta tnie ją w dwóch miejscach.
    const c = { closed: true, pts: [v(0, 0), v(30, 0), v(30, 10), v(10, 10), v(10, 20), v(30, 20), v(30, 30), v(0, 30)] };
    expect(area(cutLoop(c, 'x', 20, 1))).toBeCloseTo(200, 9); expect(area(cutLoop(c, 'x', 20, -1))).toBeCloseTo(500, 9);
    expect(cutLoop(c, 'x', 50, 1)).toEqual([]); expect(cutLoop(c, 'x', -5, 1)).toHaveLength(1);
  });
});

let oc: OpenCascadeInstance; let sleeve: Shape;
const X: Mat3D = [0, 0, -1, 0, 1, 0, 1, 0, 0, 0, 0, 0];
beforeAll(async () => {
  oc = await loadForNode();
  sleeve = tube(120, 20, 12);
}, 30000);
/** Tuleja długości len wzdłuż osi Z z otworem na wylot i kołnierzem Ø60 na początku. */
const tube = (len: number, r: number, bore: number): Shape => {
  const cyl = (rr: number, h: number) => runJob(oc, { op: 'cylinder', r: rr, h }).shapes![0]!.brep!;
  const body = runJob(oc, { op: 'union', a: [{ brep: cyl(r, len), m: I3 }], b: [{ brep: cyl(30, 15), m: I3 }] }).shapes![0]!;
  return runJob(oc, { op: 'subtract', a: [{ brep: body.brep!, m: I3 }], b: [{ brep: cyl(bore, len + 20), m: shift3(0, 0, -10) }] }).shapes![0]!;
};

describe('otwór w ścianie walca', () => {
  const Y = (x: number, y: number, z: number) => [0, 0, 1, 1, 0, 0, 0, 1, 0, x, y, z] as Mat3D;
  /** Wałek Ø2R stojący pionowo, z poprzecznym otworem od y0 do tyłu; front patrzy od ujemnych y. */
  const seen = (R: number, r: number, y0: number, x = 0) => {
    const cyl = (rr: number, h: number) => runJob(oc, { op: 'cylinder', r: rr, h }).shapes![0]!.brep!;
    const s = runJob(oc, { op: 'subtract', a: [{ brep: cyl(R, 54), m: I3 }], b: [{ brep: cyl(r, 200), m: Y(x, y0, 27) }] }).shapes![0]!;
    const p = runJob(oc, { op: 'project', a: [{ brep: s.brep!, m: I3 }], frame: LOOKS.front }).projection!;
    return p.visible.reduce((n, c) => n + lengthOf(c), 0) - 4 * R - 108;
  };
  it('od tyłu nie przebija na widok z przodu', () => {
    for (const [R, r] of [[20, 5], [20, 8], [25, 12], [30, 12], [36, 16], [40, 5]] as const) for (const y of [0, 5]) expect(seen(R, r, y), `R${R} r${r} y${y}`).toBeCloseTo(0, 3);
  });
  it('od przodu i na wylot widać dokładnie jeden wylot', () => {
    for (const [R, r, x] of [[20, 8, 0], [30, 12, 0], [30, 8, 15], [36, 16, -8], [25, 5, 4]] as const) expect(seen(R, r, -100, x), `R${R} r${r} x${x}`).toBeCloseTo(2 * Math.PI * r, 6);
  });
  it('wylot jest prawdziwym okręgiem, więc da się go zwymiarować średnicą', () => {
    const cyl = (rr: number, h: number) => runJob(oc, { op: 'cylinder', r: rr, h }).shapes![0]!.brep!;
    const s = runJob(oc, { op: 'subtract', a: [{ brep: cyl(30, 54), m: I3 }], b: [{ brep: cyl(8, 200), m: Y(4, -100, 27) }] }).shapes![0]!;
    const arcs = runJob(oc, { op: 'project', a: [{ brep: s.brep!, m: I3 }], frame: LOOKS.front }).projection!.visible.filter((c) => c.t === 'arc');
    expect(arcs).toHaveLength(1); expect(arcs[0]).toMatchObject({ c: { x: expect.closeTo(4, 9), y: expect.closeTo(27, 9) }, r: expect.closeTo(8, 9) });
  });
});

let doc: Drawing; let sel: Selection; let cad: CommandManager; let log: string[]; let updater: ViewUpdater;
const solve = (job: Job) => ({ done: (async (): Promise<JobResult> => runJob(oc, job))(), cancel: () => {} });
const type = (...rows: string[]) => rows.forEach((r) => cad.submit(r));
const settle = async () => { for (let i = 0; i < 40 && cad.active; i++) await new Promise((r) => setTimeout(r, 5)); await updater.ready(); };
const page = () => doc.layoutList[0]!.id;
const look = (l: string) => viewsOf(doc, page()).find((e) => e.look === l && !e.section && !e.detail)!;
const solid = () => [...doc.entitiesOf(0).values()].find((e): e is SolidEnt => e.type === 'solid')!;
const dims = () => [...doc.entitiesOf(page()).values()].filter((e): e is DimEnt => e.type === 'dim');
const lines = (l = 'front') => doc.views.lines(look(l));
const hatched = (e: ViewEnt = look('front')) => doc.views.drafts(e).filter((d) => d.type === 'hatch' && d.pattern === 'ANSI31');
/** Pola półprzekroju tej tulei nie mają otworów w środku, więc pętle po prostu się dodają. */
const area = (e?: ViewEnt) => hatched(e).reduce((n, h) => n + (h.type === 'hatch' ? h.loops.reduce((m, l) => m + Math.abs(signedArea(pathCurves(l))), 0) : 0), 0);
const half = async (...rows: string[]) => { sel.replace([look('front').id]); type('POLPRZEKROJ', ...rows); await settle(); };
/** Pozioma kreska rzutu na wysokości y. */
const at = (y: number, l = 'front') => lines(l).visible.filter((c) => c.t === 'seg' && Math.abs(c.a.y - y) < 1e-6 && Math.abs(c.b.y - y) < 1e-6);
const boundary = (l = 'front') => doc.views.drafts(look(l)).filter((d): d is Draft & { type: 'line' } => d.type === 'line' && d.linetype === 'CENTER');

/** Tuleja leży wzdłuż X. Rzut z przodu w skali 1:1 w (200, 200): x od 140 do 260, oś na y = 200. */
beforeEach(async () => {
  doc = new Drawing(); sel = new Selection(doc); log = [];
  const view = new View(); view.width = 1200; view.height = 800; view.center = v(210, 150); view.scale = 2;
  doc.onNotice((m) => log.push(m));
  updater = new ViewUpdater(doc, solve, (m) => log.push(m));
  cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: () => {}, changed: () => {}, solve }, COMMANDS);
  holdHole(null);
  doc.transact('t', (tx) => tx.add({ type: 'solid', shape: sleeve, m: X }));
  const l = doc.transact('a', (tx) => addLayout(doc, tx, {}, false)); doc.activate(l.id);
  type('RZUTY', 'S', '1', 'P', '200,200', 'G', '200,100', ''); await updater.ready();
});

describe('POLPRZEKROJ', () => {
  it('tuleja: przekrój na dole od osi obrotu, widok u góry, granicą jest oś', async () => {
    await half('');
    expect(look('front').half).toEqual({ axis: 'y', side: -1 });
    // Otwór widać tylko w dolnej połowie.
    expect(at(188)).toHaveLength(1); expect(at(212)).toEqual([]);
    // Zarys z obu stron, a na osi żadnej grubej kreski.
    expect(at(220)).toHaveLength(1); expect(at(180)).toHaveLength(1); expect(at(200)).toEqual([]);
    // Pole kreskowania: ścianka 8 × 120 i kołnierz 10 × 15.
    expect(area()).toBeCloseTo(8 * 120 + 10 * 15, 6);
    for (const h of hatched()) if (h.type === 'hatch') for (const l of h.loops) for (const p of l.pts) expect(p.y).toBeLessThan(200 + 1e-9);
    const axis = boundary().filter((d) => Math.abs(d.a.y - 200) < 1e-9 && Math.abs(d.b.y - 200) < 1e-9);
    expect(axis).toHaveLength(1); expect(Math.abs(axis[0]!.b.x - axis[0]!.a.x)).toBeCloseTo(126, 6);
    expect(look('front').hidden).toBe(false);
    expect(log.at(-1)).toMatch(/oś|osi/i);
  });

  it('pionowe krawędzie przechodzą przez oś w jednym kawałku albo kończą się na niej', async () => {
    await half('');
    const up = lines().visible.filter((c) => c.t === 'seg' && Math.abs(c.a.x - c.b.x) < 1e-9).map((c) => { const b = curveBox(c); return [b.minX, b.minY, b.maxY].map((n) => Math.round(n * 1e4) / 1e4); });
    expect(up).toContainEqual([260, 180, 220]); expect(up).toContainEqual([140, 170, 230]);
    // Uskok kołnierza: u góry cały do osi, na dole tylko od zewnątrz do tulei.
    expect(up).toContainEqual([155, 200, 230]); expect(up).toContainEqual([155, 170, 180]);
  });

  it('odwrócona strona, pionowa oś i oś w innym miejscu', async () => {
    await half('S', '');
    expect(look('front').half).toEqual({ axis: 'y', side: 1 }); expect(at(212)).toHaveLength(1); expect(at(188)).toEqual([]);
    await half('U'); expect('half' in look('front')).toBe(false); expect(at(188)).toEqual([]); expect(look('front').hidden).toBe(true);
    await half('K', '');
    expect(look('front').half).toEqual({ axis: 'x', side: 1 });
    expect(area()).toBeCloseTo(8 * 60 * 2, 6); expect(at(188).map((c) => Math.round(curveBox(c).minX))).toEqual([200]);
    await half('170,210');
    expect(look('front').half).toMatchObject({ axis: 'x', side: 1, at: expect.closeTo(30, 9) }); expect(area()).toBeCloseTo(8 * 90 * 2, 6);
    expect(log.some((m) => m.includes('symetryczn'))).toBe(true);
  });

  it('płaszczyzna wskazana na innym rzucie', async () => {
    // W odległości 16 od osi płaszczyzna omija otwór i tnie sam pełny pierścień.
    await half('P', '200,116', '');
    expect(look('front').half).toMatchObject({ axis: 'y', side: -1, depth: expect.closeTo(-16, 9) });
    expect(area()).toBeCloseTo(105 * 12 + 15 * Math.sqrt(900 - 256), 4);
  });

  it('odmowy', async () => {
    sel.clear(); type('RZUTY', 'I', '350,60', ''); await updater.ready();
    sel.replace([look('iso').id]); type('POLPRZEKROJ'); expect(cad.active).not.toBeNull(); cad.cancel();
    doc.activate(0); type('POLPRZEKROJ'); expect(cad.active).toBeNull(); expect(log.at(-1)).toContain('arkusz');
  });
});

describe('półprzekrój na arkuszu', () => {
  it('środek idzie za bryłą, a cofnięcie oddaje wszystko', async () => {
    const before = JSON.stringify(look('front'));
    await half('K', '');
    doc.transact('s', (tx) => tx.replace({ ...solid(), shape: tube(160, 20, 12) })); await updater.ready();
    expect(at(188).map((c) => Math.round(lengthOf(c)))).toEqual([80]);
    doc.undo(); await updater.ready(); expect(at(188).map((c) => Math.round(lengthOf(c)))).toEqual([60]);
    doc.undo(); await updater.ready(); expect(JSON.stringify(look('front'))).toBe(before); expect(hatched()).toEqual([]);
  });

  it('wymiary stoją tam, gdzie stały, także po cofnięciu i ponownym włączeniu', async () => {
    type('DLI', '140,230', '260,220', '200,250'); type('DLI', '260,220', '260,180', '290,200'); type('DLI', '155,230', '155,220', '170,240');
    const was = JSON.stringify(dims());
    await half(''); expect(JSON.stringify(dims())).toBe(was);
    doc.undo(); await updater.ready(); expect(JSON.stringify(dims())).toBe(was);
    await half('S', ''); await half('U'); await half(''); expect(JSON.stringify(dims())).toBe(was);
    expect(log.some((m) => /został|stracił/.test(m))).toBe(false);
  });

  it('przerwanie, szczegół i widok z drugiej strony', async () => {
    await half('');
    sel.replace([look('front').id]); type('PRZERWIJ', 'T', '180,200', '240,200'); await settle();
    const axis = boundary().filter((d) => Math.abs(d.a.y - 200) < 1e-9 && Math.abs(d.b.y - 200) < 1e-9);
    expect(axis).toHaveLength(1); expect(Math.abs(axis[0]!.b.x - axis[0]!.a.x)).toBeCloseTo(120 - 60 + 3 + 6, 6);
    expect(Math.abs(area() - (8 * 60 + 150))).toBeLessThan(12);
    doc.undo();
    type('SZCZEGOL', '250,184', '8', '330,200'); await settle();
    const d = viewsOf(doc, page()).find((e) => e.detail)!;
    expect(d.half).toEqual(look('front').half); expect(hatched(d).length).toBeGreaterThan(0);
    await half('S', ''); expect(viewsOf(doc, page()).find((e) => e.detail)!.half).toEqual({ axis: 'y', side: 1 }); expect(hatched(viewsOf(doc, page()).find((e) => e.detail)!)).toEqual([]);
  });

  it('na połowie z przekrojem nie wierci się otworów', async () => {
    await half('');
    holdHole({ d: 5, depth: 3 }); type('OTWOR', '220,190'); expect(log.at(-1)).toContain('przekr'); type('220,205', ''); await settle();
    expect(solid().shape.features).toHaveLength(1);
  });
});

describe('wymiar połówkowy', () => {
  it('od krawędzi do osi pokazuje całą średnicę', async () => {
    await half('');
    type('WYMIARPOL', '230,188', '280,190');
    const [d] = dims();
    expect(d).toMatchObject({ half: true, kind: 'linear', b: { x: 230, y: expect.closeTo(200, 6) }, text: 'Ø<>' });
    expect(dimValue(d!)).toBeCloseTo(24, 6); expect(dimLabel(d!, doc.settings)).toBe('Ø24');
    const s = dimShape(d!, doc.settings);
    expect(s.arrows).toHaveLength(1); expect(s.arrows[0]![0]!.y).toBeCloseTo(188, 6);
    // Linia wymiarowa przechodzi za oś, a pomocnicza jest tylko przy krawędzi.
    expect(Math.max(...s.curves.map((c) => curveBox(c).maxY))).toBeGreaterThan(203);
    expect(s.curves.filter((c) => c.t === 'seg' && Math.abs(c.a.y - c.b.y) < 1e-9)).toHaveLength(1);
  });

  it('idzie za otworem, skalą i przerwaniem', async () => {
    await half('');
    type('WYMIARPOL', '260,188', '290,190');
    const was = JSON.stringify(dims()[0]);
    expect(dims()[0]!.links).toEqual({ a: look('front').id });
    doc.transact('s', (tx) => tx.replace({ ...solid(), shape: tube(120, 20, 15) })); await updater.ready();
    expect(dimValue(dims()[0]!)).toBeCloseTo(30, 6); expect(dims()[0]!.b.y).toBeCloseTo(200, 6);
    doc.undo(); await updater.ready(); expect(JSON.stringify(dims()[0])).toBe(was);
    doc.transact('w', (tx) => tx.replace({ ...look('front'), scale: 2 }));
    expect(dimValue(dims()[0]!)).toBeCloseTo(24, 6);
  });

  it('w modelu i na zwykłym rzucie oś wskazuje się samemu', async () => {
    type('WYMIARPOL', '230,220', '230,200', '280,210');
    expect(dimValue(dims()[0]!)).toBeCloseTo(40, 6); expect(dims()[0]!.text).toBeUndefined();
    doc.activate(0); type('WYMIARPOL', '0,30', '0,0', '-20,10');
    expect(dimValue([...doc.entitiesOf(0).values()].find((e): e is DimEnt => e.type === 'dim')!)).toBeCloseTo(60, 6);
  });

  it('DXF: jedna strzałka i pełna wartość, u nas wraca jako połówkowy', async () => {
    await half(''); type('WYMIARPOL', '230,188', '280,190');
    const dxf = writeDxf(doc); const rows = dxf.split(/\r?\n/); const i = rows.lastIndexOf('AcDbDimension');
    // Obcy program mierzy od krawędzi do krawędzi, a druga połowa jest zgaszona w stylu.
    const group = (code: string) => rows.slice(i, i + 60).flatMap((r, k, l) => (k % 2 === 1 && r.trim() === code ? [l[k + 1]!] : []));
    expect(Number(group('42')[0])).toBeCloseTo(24, 6); expect(group('1')[0]).toContain('<>');
    expect(Number(group('23')[0])).toBeCloseTo(188, 6); expect(Number(group('24')[0])).toBeCloseTo(212, 6);
    const back = readDxf(dxf); const d = back.layouts!.flatMap((l) => l.entities).find((e): e is DimEnt => e.type === 'dim')!;
    expect(d.half).toBe(true); expect(dimLabel(d, doc.settings)).toBe('Ø24');
  });
});

describe('pliki', () => {
  it('linie zapisane przed poprawką silnika przeliczają się po otwarciu', () => {
    const now = save(doc); const fresh = new Drawing(); fresh.load(parse(now));
    expect(fresh.views.missing([page()])).toEqual([]);
    const { drawn: _, ...before } = JSON.parse(now); const back = new Drawing(); back.load(parse(JSON.stringify(before)));
    // Do czasu przeliczenia widać dawne linie.
    expect(back.views.missing([page()])).toHaveLength(2); expect(back.views.lines(viewsOf(back, page())[0]!).visible.length).toBeGreaterThan(3);
  });

  it('własny format', async () => {
    await half(''); type('WYMIARPOL', '230,188', '280,190');
    const text = save(doc); expect(JSON.parse(text).version).toBe(14);
    const back = new Drawing(); back.load(parse(text)); expect(JSON.stringify(snapshot(back))).toBe(JSON.stringify(snapshot(doc)));
    expect(back.views.drafts([...back.entitiesOf(page()).values()].find((e): e is ViewEnt => e.type === 'view' && !!e.half)!)).toEqual(doc.views.drafts(look('front')));
    for (const half of [{ axis: 'z', side: 1 }, { axis: 'x', side: 0 }, { axis: 'x', side: 1, at: 'a' }, 5]) {
      const raw = JSON.parse(text); Object.assign(raw.layouts[0].entities.find((e: { half?: object; type: string }) => e.type === 'view' && e.half), { half });
      expect(parse(JSON.stringify(raw)).layouts![0]!.entities.filter((e) => e.type === 'view')).toHaveLength(1);
    }
  });
});
