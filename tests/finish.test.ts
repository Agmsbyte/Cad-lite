import { beforeEach, describe, expect, it } from 'vitest';
import { COMMANDS } from '../src/commands';
import { Drawing } from '../src/document/document';
import { boundsOf, explode } from '../src/document/entity';
import { settle } from '../src/document/finish';
import { addLayout, resizeLayout } from '../src/document/layout';
import { leaderShape } from '../src/document/leader';
import { partsOf } from '../src/document/parts';
import { DEFAULT_SETTINGS, type Entity, type LeaderEnt, type TextEnt } from '../src/document/types';
import { viewDraft, viewsOf } from '../src/document/viewSet';
import { seg } from '../src/geometry/curves';
import { type Vec, v } from '../src/geometry/vec';
import { CommandManager, Selection } from '../src/interaction/command';
import { gripsOf } from '../src/interaction/grips';
import { View } from '../src/interaction/view';
import { readDxf } from '../src/io/dxfRead';
import { writeDxf } from '../src/io/dxfWrite';
import { parse, save, snapshot } from '../src/io/native';

const S = DEFAULT_SETTINGS;
const UP = Math.PI / 2;
const mark = (o: Partial<LeaderEnt> = {}): LeaderEnt => ({ id: 1, layer: '0', color: null, linetype: null, weight: null, type: 'leader', tips: [v(0, 0)], at: v(0, 0), text: 'Ra 3,2', look: 'finish', finish: { kind: 'cut', n: UP }, ...o }) as LeaderEnt;

let doc: Drawing; let sel: Selection; let cad: CommandManager; let log: string[];
const type = (...rows: string[]) => rows.forEach((r) => cad.submit(r));
const marks = (space = doc.active) => [...doc.entitiesOf(space).values()].filter((e): e is LeaderEnt => e.type === 'leader' && e.look === 'finish').sort((a, b) => a.id - b.id);
const near = (a: Vec, b: Vec) => { expect(a.x).toBeCloseTo(b.x, 6); expect(a.y).toBeCloseTo(b.y, 6); };
const deg = (a: number) => ((Math.round((a * 180) / Math.PI * 1e6) / 1e6) % 360 + 360) % 360;
beforeEach(() => {
  doc = new Drawing(); sel = new Selection(doc); log = [];
  const view = new View(); view.width = 1000; view.height = 700; view.scale = 5; view.center = v(50, 30);
  doc.onNotice((m) => log.push(m));
  cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: () => {}, changed: () => {} }, COMMANDS);
});

describe('wygląd znaku', () => {
  it('stoi na krawędzi ostrzem, a napis jest pod kreską', () => {
    const s = leaderShape(mark(), S);
    const lows = s.curves.flatMap((c) => (c.t === 'seg' ? [c.a, c.b] : [])).filter((p) => Math.abs(p.y) < 1e-9);
    expect(lows).toHaveLength(2);
    lows.forEach((p) => near(p, v(0, 0)));
    // Proporcje z normy: krótkie ramię 1,4 wysokości pisma, długie co najmniej 3, kąt 60°.
    const tops = s.curves.flatMap((c) => (c.t === 'seg' ? [c.a, c.b] : [])).map((p) => p.y);
    expect(Math.max(...tops)).toBeCloseTo(3 * 3.5, 6);
    const [text] = s.text ? [s.text] : [];
    expect(text!.text).toBe('Ra 3,2');
    expect(text!.p.y + text!.h).toBeLessThan(3 * 3.5);
    expect(text!.rot).toBeCloseTo(0, 9);
    expect(s.fills).toHaveLength(0);
  });

  it('trzy odmiany', () => {
    const lines = (kind: 'any' | 'cut' | 'keep') => leaderShape(mark({ finish: { kind, n: UP } }), S).curves;
    expect(lines('cut').length).toBe(lines('any').length + 1);
    expect(lines('keep').filter((c) => c.t === 'arc')).toHaveLength(1);
    expect(lines('any').filter((c) => c.t === 'arc')).toHaveLength(0);
  });

  it('czyta się od dołu albo z prawej; na pozostałych krawędziach dostaje strzałkę', () => {
    const at = (n: number) => leaderShape(mark({ finish: { kind: 'cut', n } }), S);
    expect(at(UP).text!.rot).toBeCloseTo(0, 9);
    expect(at(Math.PI).text!.rot).toBeCloseTo(UP, 9);
    for (const n of [0, -UP]) { const s = at(n); expect(s.fills).toHaveLength(1); expect(s.text!.rot).toBeCloseTo(0, 9); near(s.fills[0]![0]!, v(0, 0)); }
    // Pod krawędzią cały znak wisi poniżej niej, a na prawo od krawędzi cały jest po prawej.
    const box = (n: number) => boundsOf(mark({ finish: { kind: 'cut', n } }) as Entity, doc);
    expect(box(-UP).maxY).toBeLessThan(0.01);
    expect(box(0).minX).toBeGreaterThan(-0.01);
  });

  it('kilka wartości i sposób obróbki mieszczą się bez nakładania', () => {
    const e = mark({ text: 'Ra 0,8\nRz 6,3\nRt 10', finish: { kind: 'cut', n: UP, method: 'szlifowane' } });
    const s = leaderShape(e, S);
    const bar = Math.max(...s.curves.flatMap((c) => (c.t === 'seg' ? [c.a.y, c.b.y] : [])));
    expect(s.extra!.map((t) => t.text)).toEqual(['szlifowane']);
    expect(s.extra![0]!.p.y).toBeGreaterThan(bar);
    expect(s.text!.p.y - 2 * 1.6 * 3.5).toBeGreaterThan(-0.01);
    expect(explode(e as Entity, doc)!.filter((d) => d.type === 'text')).toHaveLength(2);
  });

  it('miejsce wskazane blisko krawędzi stawia znak na niej, a dalsze wyprowadza strzałkę', () => {
    const e = mark();
    const edge = v(1, 0);
    const a = settle(e, v(3, 4), edge, S);
    near(a.at, v(0, 0)); expect(deg(a.finish!.n!)).toBe(90);
    expect(deg(settle(e, v(3, -4), edge, S).finish!.n!)).toBe(270);
    const far = settle(e, v(20, 30), edge, S);
    near(far.at, v(20, 30)); near(far.tips[0]!, v(0, 0));
    expect(leaderShape(far, S).fills).toHaveLength(1);
  });
});

describe('komenda', () => {
  beforeEach(() => type('REC', '0,0', '60,40'));
  const rect = () => [...doc.entities.values()].find((e) => e.type === 'polyline')!;

  it('stawia znak na wskazanej krawędzi i wiąże go z nią', () => {
    type('CHROPOWATOSC', '30,40', '30,45', '3.2', '');
    const [m] = marks();
    expect(m!.text).toBe('Ra 3,2');
    near(m!.tips[0]!, v(30, 40)); expect(deg(m!.finish!.n!)).toBe(90);
    expect(m!.finish!.kind).toBe('cut');
    expect(m!.links).toEqual({ 0: rect().id });
    expect(cad.active).toBeNull();
  });

  it('kolejne znaki pamiętają rodzaj i wartość', () => {
    type('CHROPOWATOSC', 'R', 'B', '30,40', '30,45', 'Rz 25', '0,20', '-5,20', '', '');
    expect(marks().map((m) => [m.text, m.finish!.kind, deg(m.finish!.n!)])).toEqual([['Rz 25', 'keep', 90], ['Rz 25', 'keep', 180]]);
  });

  it('idzie za obiektem: przesunięcie, obrót, odbicie i zmiana kształtu', () => {
    type('CHROPOWATOSC', '30,40', '30,45', '', '');
    const id = marks()[0]!.id;
    const now = () => marks().find((m) => m.id === id)!;
    const before = JSON.stringify(snapshot(doc));
    sel.replace([rect().id]);
    type('MOVE', '0,0', '10,5');
    near(now().tips[0]!, v(40, 45)); near(now().at, v(40, 45)); expect(deg(now().finish!.n!)).toBe(90);
    doc.undo();
    expect(JSON.stringify(snapshot(doc))).toBe(before);
    sel.replace([rect().id]);
    type('ROTATE', '0,0', '90');
    near(now().tips[0]!, v(-40, 30)); expect(deg(now().finish!.n!)).toBe(180);
    sel.replace([rect().id]);
    type('ROTATE', '0,0', '90');
    near(now().tips[0]!, v(-30, -40)); expect(deg(now().finish!.n!)).toBe(270);
    doc.undo(); doc.undo();
    // Górny bok staje się skośny, więc znak się przechyla, ale zostaje po tej samej stronie.
    const e = rect() as Extract<Entity, { type: 'polyline' }>;
    doc.transact('kształt', (tx) => tx.replace({ ...e, pts: e.pts.map((p) => (p.x === 60 && p.y === 40 ? { ...p, y: 100 } : p)) }));
    near(now().tips[0]!, v(30, 70)); expect(deg(now().finish!.n!)).toBe(135);
  });

  it('obrócony i odbity razem z obiektem wygląda tak samo względem niego', () => {
    type('CHROPOWATOSC', '30,40', '30,45', '', '');
    sel.replace([...doc.entities.keys()]);
    type('ROTATE', '0,0', '90');
    near(marks()[0]!.tips[0]!, v(-40, 30)); expect(deg(marks()[0]!.finish!.n!)).toBe(180);
    sel.replace([...doc.entities.keys()]);
    type('MIRROR', '0,0', '0,10', 'T');
    near(marks()[0]!.tips[0]!, v(40, 30)); expect(deg(marks()[0]!.finish!.n!)).toBe(0);
  });

  it('po usunięciu obiektu zostaje i program o tym mówi', () => {
    type('CHROPOWATOSC', '30,40', '30,45', '', '');
    doc.transact('usuń', (tx) => tx.erase(rect().id));
    expect(marks()).toHaveLength(1);
    expect(marks()[0]!.links).toBeUndefined();
    expect(log.at(-1)).toContain('Znak chropowatości');
  });

  it('na okręgu stoi prostopadle do niego', () => {
    type('C', '100,20', '10');
    type('CHROPOWATOSC', '100,30', '100,34', '', '');
    expect(deg(marks()[0]!.finish!.n!)).toBe(90);
  });

  it('uchwyty: jeden przesuwa po rysunku, drugi zmienia stronę albo wyprowadza strzałkę', () => {
    type('CHROPOWATOSC', '30,40', '30,45', '', '');
    const m = () => marks()[0]!;
    const [tip, head] = gripsOf(m(), 1, S);
    const other = tip!.move(v(60, 20)) as LeaderEnt;
    doc.transact('uchwyt', (tx) => tx.replace(other));
    near(m().tips[0]!, v(60, 20)); near(m().at, v(60, 20));
    // Na pionowym boku znak ustawia się prostopadle do niego.
    expect([0, 180]).toContain(deg(m().finish!.n!));
    expect(m().links).toEqual({ 0: rect().id });
    doc.undo();
    near(head!.p, v(30, 40 + 1.4 * 3.5));
    expect(deg((head!.move(v(30, 36)) as LeaderEnt).finish!.n!)).toBe(270);
    near((head!.move(v(50, 70)) as LeaderEnt).at, v(50, 70));
  });

  it('nie da się dodać do niego drugiej strzałki, a numeracja pozycji go pomija', () => {
    type('CHROPOWATOSC', '30,40', '30,45', '1', '');
    sel.replace([marks()[0]!.id]);
    type('LEADERADD');
    expect(cad.ask?.prompt).toContain('odnośnik');
    cad.cancel();
    type('POZYCJA', '0,0', '-10,-10');
    expect((cad.ask as { def?: string }).def).toBe('1');
  });
});

describe('znak zbiorczy', () => {
  const sheet = () => doc.layoutList[0]!;
  beforeEach(() => { const l = doc.transact('a', (tx) => addLayout(doc, tx, {}, false)); doc.activate(l.id); });
  const box = () => boundsOf(marks()[0]! as Entity, doc.contextOf(sheet().id));

  it('stoi nad tabelką, ma w nawiasie znak podstawowy i nie wiąże się z niczym', () => {
    type('CHROPOWATOSC', 'Z', '6,3');
    const [m] = marks();
    expect(m!.finish).toMatchObject({ all: true, dock: true });
    expect(m!.links).toBeUndefined();
    expect(leaderShape(m!, S).extra!.map((t) => t.text)).toEqual(['(', ')']);
    expect(box().minY).toBeGreaterThan(34); expect(box().minY).toBeLessThan(40);
    expect(box().maxX).toBeLessThan(410); expect(box().maxX).toBeGreaterThan(400);
    expect(cad.active).toBeNull();
  });

  it('ustępuje wykazowi i idzie za zmianą formatu w jednym kroku cofania', () => {
    type('CHROPOWATOSC', 'Z', '6,3');
    const start = JSON.stringify(snapshot(doc));
    type('WYKAZ', '');
    const top = () => boundsOf(partsOf(doc, sheet().id)[0]! as Entity, doc.contextOf(sheet().id)).maxY;
    doc.transact('wiersze', (tx) => { const p = partsOf(doc, sheet().id)[0]!; tx.replace({ ...p, rows: Array.from({ length: 6 }, (_, i) => [String(i + 1), 'Część', '1', '', '', '']) }); });
    expect(box().minY).toBeGreaterThan(top());
    doc.transact('format', (tx) => resizeLayout(doc, tx, sheet(), { width: 297, height: 210 }));
    expect(box().maxX).toBeLessThan(287); expect(box().maxX).toBeGreaterThan(277); expect(box().minY).toBeGreaterThan(top());
    doc.undo(); doc.undo(); doc.undo();
    expect(JSON.stringify(snapshot(doc))).toBe(start);
  });

  it('rzuty robią mu miejsce', () => {
    const e = doc.transact('rzut', (tx) => tx.add(viewDraft('front', v(370, 50), { x: 0, y: 0, z: 0 }, 1, null), sheet().id));
    const q = [v(-30, -14), v(30, -14), v(30, 14), v(-30, 14)];
    doc.views.set(doc.views.key(viewsOf(doc, sheet().id)[0]!), { visible: q.map((p, i) => seg(p, q[(i + 1) % 4]!)), hidden: [], axes: [] }); doc.refreshViews();
    type('CHROPOWATOSC', 'Z', '6,3');
    const b = doc.views.lines(viewsOf(doc, sheet().id)[0]!).box;
    expect(viewsOf(doc, sheet().id)[0]!.id).toBe(e.id);
    expect(b.minY > box().maxY || b.maxX < box().minX || b.minX > box().maxX).toBe(true);
  });

  it('w modelu pyta o miejsce', () => {
    doc.activate(0);
    type('CHROPOWATOSC', 'Z', '100,100', '6,3');
    near(marks()[0]!.tips[0]!, v(100, 100));
    expect(marks()[0]!.finish!.dock).toBeUndefined();
  });

  it('znak na rzucie idzie za jego krawędzią', () => {
    doc.transact('rzut', (tx) => tx.add(viewDraft('front', v(100, 200), { x: 0, y: 0, z: 0 }, 1, null), sheet().id));
    const set = (w: number, h: number) => { const q = [v(-w / 2, -h / 2), v(w / 2, -h / 2), v(w / 2, h / 2), v(-w / 2, h / 2)]; doc.views.set(doc.views.key(viewsOf(doc, sheet().id)[0]!), { visible: q.map((p, i) => seg(p, q[(i + 1) % 4]!)), hidden: [], axes: [] }); doc.refreshViews(); };
    set(60, 40);
    type('CHROPOWATOSC', '100,220', '100,225', '', '');
    expect(marks()[0]!.links).toBeDefined();
    set(60, 60);
    near(marks()[0]!.tips[0]!, v(100, 230)); near(marks()[0]!.at, v(100, 230)); expect(deg(marks()[0]!.finish!.n!)).toBe(90);
    doc.transact('w', (tx) => tx.replace({ ...viewsOf(doc, sheet().id)[0]!, p: v(120, 190) }));
    near(marks()[0]!.at, v(120, 220));
  });
});

describe('silnik oddaje krawędzie w innej kolejności', () => {
  const corners = (x0: number, y0: number, x1: number, y1: number) => [v(x0, y0), v(x1, y0), v(x1, y1), v(x0, y1)];
  /** Boki prostokąta od k-tego, opcjonalnie w przeciwną stronę, i okrąg w dowolnym miejscu listy. */
  const lines = (q: Vec[], k: number, back: boolean, hole: number | null) => {
    const sides = q.map((_, i) => { const [a, b] = [q[(i + k) % 4]!, q[(i + k + 1) % 4]!]; return back ? seg(b, a) : seg(a, b); });
    if (back) sides.reverse();
    if (hole !== null) sides.splice(hole, 0, { t: 'arc', c: v(-20, 0), r: 8, a0: 0, sweep: 2 * Math.PI } as never);
    return sides;
  };
  it.each([[false, 'gładka płyta'], [true, 'płyta z otworem']])('odnośnik i znak zostają na swoich krawędziach (%s: %s)', (withHole) => {
    const l = doc.transact('a', (tx) => addLayout(doc, tx, {}, false)); doc.activate(l.id);
    const view = () => viewsOf(doc, l.id)[0]!;
    doc.transact('rzut', (tx) => tx.add(viewDraft('top', v(200, 150), { x: 0, y: 0, z: 0 }, 1, null), l.id));
    const show = (p: { visible: ReturnType<typeof lines>; hidden: never[]; axes: never[] }) => { doc.views.set(doc.views.key(view()), p); doc.refreshViews(); };
    const set = (q: Vec[], k: number, back: boolean, hole: number | null) => show({ visible: lines(q, k, back, hole), hidden: [], axes: [] });
    const first = corners(-50, -30, 50, 30);
    const ids: number[] = [];
    const original = { visible: lines(first, 0, false, withHole ? 0 : null), hidden: [] as never[], axes: [] as never[] };
    show(original);
    // Punkty z dala od środków boków: góra, lewo, dół, prawo.
    const spots: [Vec, Vec][] = [[v(210, 180), v(210, 185)], [v(150, 160), v(145, 160)], [v(190, 120), v(190, 115)], [v(250, 135), v(255, 135)]];
    for (const [p, side] of spots) type('CHROPOWATOSC', `${p.x},${p.y}`, `${side.x},${side.y}`, '', '');
    for (const [p, side] of spots) type('LEADER', `${p.x},${p.y}`, `${side.x + (side.x - p.x) * 4},${side.y + (side.y - p.y) * 4}`, 'Opis');
    for (const e of doc.entities.values()) if (e.type === 'leader') ids.push(e.id);
    expect(ids).toHaveLength(8);
    const start = JSON.stringify([...doc.entities.values()]);
    for (let k = 0; k < 4; k++) for (const back of [false, true]) for (const hole of withHole ? [0, 2, 4] : [null]) {
      // Płyta rośnie w prawo o 15: górny i dolny bok się wydłużają, prawy odjeżdża.
      set(corners(-50, -30, 65, 30), k, back, hole);
      const tips = ids.map((id) => (doc.entities.get(id) as LeaderEnt).tips[0]!);
      for (const at of [0, 4]) {
        expect([k, back, hole, tips[at]!.y]).toEqual([k, back, hole, 180]);
        expect([k, back, hole, tips[at + 1]!.x]).toEqual([k, back, hole, 150]);
        expect([k, back, hole, tips[at + 2]!.y]).toEqual([k, back, hole, 120]);
        expect([k, back, hole, tips[at + 3]!.x]).toEqual([k, back, hole, 265]);
      }
      expect(marks().map((m) => deg(m.finish!.n!))).toEqual([90, 180, 270, 0]);
      show(original);
      expect(JSON.stringify([...doc.entities.values()])).toBe(start);
    }
  });
});

describe('pliki', () => {
  const list: LeaderEnt[] = [
    mark(), mark({ finish: { kind: 'any', n: Math.PI }, text: 'Rz 25' }), mark({ finish: { kind: 'keep', n: 0 } }), mark({ at: v(20, 15), text: 'Ra 0,8\nRz 6,3', finish: { kind: 'cut', n: UP, method: 'szlifowane' } }),
    mark({ finish: { kind: 'cut', n: UP, all: true } }), mark({ size: 1.4 }),
  ];
  const fill = () => doc.transact('t', (tx) => list.forEach((e, i) => { const { id: _, layer: __, ...d } = e; tx.add({ ...d, tips: [v(i * 50, 0)], at: v(i * 50 + e.at.x, e.at.y) }); }));

  it('własny format', () => {
    fill();
    const text = save(doc);
    expect(JSON.parse(text).version).toBe(8);
    const next = new Drawing(); next.load(parse(text));
    expect(JSON.stringify(snapshot(next))).toBe(JSON.stringify(snapshot(doc)));
    for (const bad of [undefined, 5, { kind: 'x' }, { kind: 'cut', n: 'a' }, { kind: 'cut', method: 3 }]) {
      const raw = JSON.parse(text); raw.entities[0].finish = bad;
      expect(parse(JSON.stringify(raw)).entities).toHaveLength(list.length - 1);
    }
  });

  it('DXF: blok, który u nas wraca jako znak, także po przesunięciu w innym programie', () => {
    fill();
    const text = writeDxf(doc);
    const read = (t: string) => { const d = new Drawing(); d.load(readDxf(t)); return d; };
    const back = read(text);
    const plain = (d: Drawing) => marks0(d).map(({ id: _, ...e }) => e);
    const marks0 = (d: Drawing) => [...d.entities.values()].filter((e): e is LeaderEnt => e.type === 'leader');
    expect(plain(back)).toEqual(marks().map(({ id: _, ...e }) => e));
    expect([...back.blocks.keys()]).toEqual([]);
    // Przesunięcie wstawienia o 7 mm przesuwa znak, a zmieniona treść zostawia blok.
    const rows = text.split('\r\n');
    const k = rows.findIndex((x, i) => x === 'INSERT' && rows[i - 1] === '0');
    const x = rows.findIndex((r, i) => i > k && r === '10' && i % 2 === 0);
    const shifted = [...rows]; shifted[x + 1] = String(Number(rows[x + 1]) + 7);
    near(marks0(read(shifted.join('\r\n')))[0]!.tips[0]!, v(7, 0));
    const changed = read(text.replace('Rz 25', 'Rz 99'));
    expect(marks0(changed)).toHaveLength(list.length - 1);
    expect([...changed.entities.values()].filter((e) => e.type === 'insert')).toHaveLength(1);
    // Zwykłe teksty w bloku widać w każdym programie.
    expect(readDxf(text).notes).toEqual([]);
    expect(text).toContain('CHROPOWATOSC_1');
  });

  it('rozbicie daje same linie i teksty', () => {
    fill();
    sel.replace([...doc.entities.keys()]);
    type('EXPLODE');
    expect([...doc.entities.values()].every((e) => ['line', 'arc', 'circle', 'text', 'hatch'].includes(e.type))).toBe(true);
    expect([...doc.entities.values()].filter((e): e is TextEnt => e.type === 'text').map((t) => t.text)).toContain('szlifowane');
  });
});
