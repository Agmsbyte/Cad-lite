import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { COMMANDS } from '../src/commands';
import { arrange, collisions } from '../src/document/arrange';
import { dimLabel } from '../src/document/dimension';
import { Drawing } from '../src/document/document';
import { boundsOf } from '../src/document/entity';
import { addLayout, resizeLayout } from '../src/document/layout';
import type { LookName } from '../src/document/looks';
import { PARTS_COLS, partsOf } from '../src/document/parts';
import type { DimEnt, Draft, Entity, SolidEnt, TextEnt, ViewEnt } from '../src/document/types';
import { viewDraft, viewsOf } from '../src/document/viewSet';
import { seg } from '../src/geometry/curves';
import { I3 } from '../src/geometry/mat3d';
import { v } from '../src/geometry/vec';
import { CommandManager, Selection } from '../src/interaction/command';
import { View } from '../src/interaction/view';
import { ViewUpdater } from '../src/interaction/viewUpdater';
import { snapshot } from '../src/io/native';
import { runJob } from '../src/kernel/ops';
import type { Job, JobResult } from '../src/kernel/protocol';

let oc: OpenCascadeInstance;
beforeAll(async () => { oc = await loadForNode(); }, 30000);

let doc: Drawing; let sel: Selection; let cad: CommandManager; let log: string[]; let updater: ViewUpdater; let free: boolean;
const solve = (job: Job) => ({ done: (async (): Promise<JobResult> => runJob(oc, job))(), cancel: () => {} });
const type = (...rows: string[]) => rows.forEach((r) => cad.submit(r));
const state = () => JSON.stringify(snapshot(doc));
const sheet = () => doc.layoutList[0]!;
const views = () => viewsOf(doc, sheet().id);
const look = (l: LookName) => views().find((e) => e.look === l && !e.section)!;
const clear = () => expect(collisions(doc, sheet())).toEqual([]);
const same = (a: number, b: number) => expect(a).toBeCloseTo(b, 6);
/** Rzuty z przodu i z góry stoją jeden pod drugim, a z przodu i z lewej obok siebie. */
const aligned = () => { same(look('front').p.x, look('top').p.x); same(look('front').p.y, look('left').p.y); expect(look('top').p.y).toBeLessThan(look('front').p.y); expect(look('left').p.x).toBeGreaterThan(look('front').p.x); };

beforeEach(() => {
  doc = new Drawing(); sel = new Selection(doc); log = [];
  const view = new View();
  view.width = 1000; view.height = 700; view.center = v(210, 148); view.scale = 2;
  doc.onNotice((m) => log.push(m));
  free = true;
  updater = new ViewUpdater(doc, solve, (m) => log.push(m), () => free);
  cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: () => {}, changed: () => {}, solve }, COMMANDS);
});

describe('bryła rośnie', () => {
  const box = (w: number, d: number, h: number) => runJob(oc, { op: 'box', w, d, h }).shapes![0]!;
  const solid = () => [...doc.entitiesOf(0).values()].find((e): e is SolidEnt => e.type === 'solid')!;
  const grow = async (w: number, d: number, h: number) => { doc.activate(0); doc.transact('zmiana', (tx) => tx.replace({ ...solid(), shape: box(w, d, h) })); doc.activate(sheet().id); await updater.ready(); };
  const dims = () => [...doc.entitiesOf(sheet().id).values()].filter((e): e is DimEnt => e.type === 'dim').sort((a, b) => a.id - b.id);

  beforeEach(async () => {
    doc.transact('t', (tx) => tx.add({ type: 'solid', shape: box(100, 60, 40), m: I3 }));
    const l = doc.transact('a', (tx) => addLayout(doc, tx, {}, false));
    doc.activate(l.id);
    // Skala 1:1; z przodu 100 × 40, z góry 100 × 60, z lewej 60 × 40.
    type('RZUTY', 'S', '1', 'P', '100,220', 'G', '100,120', 'L', '220,220', 'I', '260,110', '');
    await updater.ready();
    const f = doc.views.lines(look('front')).body;
    type('DLI', `${f.minX},${f.maxY}`, `${f.maxX},${f.maxY}`, `100,${f.maxY + 12}`);
    expect(views()).toHaveLength(4);
    clear();
  });

  it('rozsuwa rzuty z zachowaniem osi, wymiary idą z nimi, a cofanie wraca co do bajta', async () => {
    const before = state();
    await grow(170, 60, 40);
    clear();
    aligned();
    expect(dimLabel(dims()[0]!, doc.contextOf(sheet().id).settings)).toBe('170');
    const f = doc.views.lines(look('front')).body;
    same(Math.min(dims()[0]!.a.x, dims()[0]!.b.x), f.minX);
    same(dims()[0]!.at.y - f.maxY, 12);
    expect(log.some((m) => m.startsWith('Rozsunięto rzuty'))).toBe(true);
    const after = state();
    expect(doc.undo()).toBe('Rozsunięcie rzutów');
    await updater.ready();
    expect(collisions(doc, sheet()).length).toBeGreaterThan(0);
    doc.undo();
    doc.activate(sheet().id);
    await updater.ready();
    expect(state()).toBe(before);
    while (doc.canRedo) { doc.redo(); await updater.ready(); }
    doc.activate(sheet().id);
    await updater.ready();
    expect(state()).toBe(after);
  });

  it('kolizji powstałej razem z wydłużonym wymiarem nie bierze za celową', async () => {
    doc.transact('bez izometrii', (tx) => tx.erase(look('iso').id));
    // Linie pomocnicze idą od dolnych narożników przez całą wysokość rzutu, więc wydłużony wymiar wchodzi na rzut z lewej.
    const b = doc.views.lines(look('front')).body;
    type('DLI', `${b.minX},${b.minY}`, `${b.maxX},${b.minY}`, `100,${b.maxY + 20}`);
    await grow(200, 60, 40);
    clear();
    aligned();
    const [f, l] = [doc.views.lines(look('front')).body, doc.views.lines(look('left')).body];
    expect(l.minX).toBeGreaterThan(f.maxX);
    expect(dimLabel(dims()[0]!, doc.contextOf(sheet().id).settings)).toBe('200');
  });

  it('niczego nie rusza, gdy po zmianie nadal jest miejsce', async () => {
    const before = JSON.stringify(views());
    await grow(110, 60, 40);
    expect(JSON.stringify(views())).toBe(before);
    expect(doc.undo()).toBe('zmiana');
  });

  it('nie wchodzi w drogę trwającej komendzie: rozsuwa po jej zakończeniu', async () => {
    free = false;
    await grow(170, 60, 40);
    expect(collisions(doc, sheet()).length).toBeGreaterThan(0);
    free = true;
    updater.queue();
    await updater.ready([sheet().id]);
    clear();
  });

  it('przed wydrukiem rozsuwa także na arkuszu, który nie jest otwarty', async () => {
    doc.activate(0);
    doc.transact('zmiana', (tx) => tx.replace({ ...solid(), shape: box(170, 60, 40) }));
    await updater.ready();
    clear();
    aligned();
    expect(doc.active).toBe(0);
  });

  it('rzut na zablokowanej warstwie stoi, a miejsce robią pozostałe', async () => {
    doc.transact('w', (tx) => { tx.setLayer({ ...doc.layers.get('0')!, name: 'Stałe', locked: true }); tx.replace({ ...look('iso'), layer: 'Stałe' }); });
    const p = look('iso').p;
    await grow(170, 60, 40);
    clear();
    expect(look('iso').p).toEqual(p);
    aligned();
  });

  it('rzutów, które ktoś celowo nałożył na siebie, nie rozdziela', async () => {
    doc.transact('ręcznie', (tx) => tx.replace({ ...look('iso'), p: v(230, 200) }));
    expect(collisions(doc, sheet())).toHaveLength(1);
    const before = JSON.stringify(views());
    await updater.ready();
    expect(JSON.stringify(views())).toBe(before);
    await grow(105, 60, 40);
    expect(JSON.stringify(views())).toBe(before);
  });

  it('gdy brakuje miejsca, mówi o tym i nie zmienia skali, a ROZSUN dobiera mniejszą', async () => {
    await grow(330, 150, 90);
    expect(new Set(views().map((e) => e.scale))).toEqual(new Set([1]));
    expect(log.at(-1)).toMatch(/nie mieszczą się.*ROZSUN/);
    expect(doc.undo()).toBe('zmiana');
    doc.redo();
    doc.activate(sheet().id);
    await updater.ready();
    type('ROZSUN');
    await updater.ready();
    clear();
    aligned();
    expect(look('front').scale).toBeGreaterThan(1);
    expect(log.at(-1)).toContain('1:2');
    expect(dimLabel(dims()[0]!, doc.contextOf(sheet().id).settings)).toBe('330');
  });

  it('przekrój zostaje w osi rzutu, przez który idzie', async () => {
    type('PRZEKROJ');
    cad.answer({ t: 'pick', e: look('top'), p: v(100, 120) });
    type('50,120', '150,120', '100,40');
    await updater.ready();
    const cut = () => views().find((e) => e.section)!;
    expect(cut()).toBeDefined();
    same(cut().p.x, look('top').p.x);
    await grow(100, 100, 45);
    clear();
    same(cut().p.x, look('top').p.x);
    aligned();
  });
});

describe('wykaz i format arkusza', () => {
  /** Rzut udający bryłę w × h milimetrów, bez silnika 3D. */
  const place = (l: LookName, x: number, y: number, w: number, h: number): ViewEnt => {
    const e = doc.transact('rzut', (tx) => tx.add(viewDraft(l, v(x, y), { x: 0, y: 0, z: 0 }, 1, null), sheet().id)) as ViewEnt;
    const [a, b, c, d] = [v(-w / 2, -h / 2), v(w / 2, -h / 2), v(w / 2, h / 2), v(-w / 2, h / 2)];
    sizes.set(l, [seg(a, b), seg(b, c), seg(c, d), seg(d, a)]);
    refresh();
    return doc.entitiesOf(sheet().id).get(e.id) as ViewEnt;
  };
  const sizes = new Map<LookName, ReturnType<typeof seg>[]>();
  const refresh = () => { for (const e of viewsOf(doc, sheet().id)) doc.views.set(doc.views.key(e), { visible: sizes.get(e.look)!, hidden: [], axes: [] }); doc.refreshViews(); };
  const rows = (n: number) => Array.from({ length: n }, (_, i) => [String(i + 1), 'Część', '1', '', '', '']);

  beforeEach(() => {
    sizes.clear();
    const l = doc.transact('a', (tx) => addLayout(doc, tx, {}, false));
    doc.activate(l.id);
  });

  it('wykaz odsuwa rzut, na który by zaszedł, w tym samym kroku cofania', () => {
    place('front', 100, 200, 80, 60);
    const iso = place('iso', 330, 90, 90, 70);
    const before = state();
    type('WYKAZ', '');
    doc.transact('wiersze', (tx) => tx.replace({ ...partsOf(doc, sheet().id)[0]!, rows: rows(12) }));
    clear();
    expect(look('iso').p).not.toEqual(iso.p);
    expect(look('front').p).toEqual(v(100, 200));
    expect(log.some((m) => m.startsWith('Rozsunięto rzuty'))).toBe(true);
    doc.undo();
    expect(look('iso').p).toEqual(iso.p);
    doc.undo();
    expect(state()).toBe(before);
  });

  it('po zmniejszeniu formatu rzuty wracają w ramkę', () => {
    place('front', 100, 200, 60, 40);
    place('top', 100, 130, 60, 40);
    place('left', 330, 200, 40, 40);
    doc.transact('format', (tx) => resizeLayout(doc, tx, sheet(), { width: 297, height: 210 }));
    clear();
    aligned();
  });

  it('dopisek przy rzucie jedzie razem z nim, a daleki jest przeszkodą', () => {
    place('front', 330, 90, 90, 40);
    const text = (t: string, x: number, y: number): Draft => ({ type: 'text', p: v(x, y), text: t, h: 5, rot: 0, ha: 'center', va: 'base' });
    doc.transact('t', (tx) => { tx.add(text('Widok A', 330, 114), sheet().id); tx.add(text('Uwagi ogólne do rysunku', 330, 190), sheet().id); });
    const note = (s: string) => [...doc.entitiesOf(sheet().id).values()].find((e): e is TextEnt => e.type === 'text' && e.text.startsWith(s))!;
    const [a, b] = [note('Widok').p, note('Uwagi').p];
    const p = look('front').p;
    doc.transact('w', (tx) => tx.add({ type: 'parts', p: v(230, 34), cols: PARTS_COLS, rows: rows(8), up: true, dock: true }));
    clear();
    expect(note('Uwagi').p).toEqual(b);
    const d = v(look('front').p.x - p.x, look('front').p.y - p.y);
    expect(Math.hypot(d.x, d.y)).toBeGreaterThan(5);
    same(note('Widok').p.x, a.x + d.x); same(note('Widok').p.y, a.y + d.y);
  });

  const label = () => { const d = [...doc.entitiesOf(sheet().id).values()].find((e): e is DimEnt => e.type === 'dim')!; return dimLabel(d, doc.contextOf(sheet().id).settings); };
  const loose = () => doc.transact('opisy', (tx) => {
    // Wymiar bez zaczepienia, 12 mm nad rzutem, i podpis 6 mm pod nim.
    tx.add({ type: 'dim', kind: 'linear', a: v(60, 230), b: v(140, 230), at: v(100, 242), angle: 0, factor: 1 }, sheet().id);
    tx.add({ type: 'text', p: v(100, 164), text: 'Podpis', h: 5, rot: 0, ha: 'center', va: 'middle' }, sheet().id);
  });
  const checkLoose = (k: number) => {
    const all = [...doc.entitiesOf(sheet().id).values()];
    const [d, t, b] = [all.find((e): e is DimEnt => e.type === 'dim')!, all.find((e): e is TextEnt => e.type === 'text')!, doc.views.lines(look('front')).body];
    same(b.maxX - b.minX, 80 / k);
    same(d.a.x, b.minX); same(d.b.x, b.maxX); same(d.a.y, b.maxY); same(d.at.y - b.maxY, 12);
    same(t.p.x, (b.minX + b.maxX) / 2); same(b.minY - t.p.y, 6); expect(t.h).toBe(5);
    expect(label()).toBe('80');
  };

  it('zmiana skali zabiera opisy stojące przy rzucie, a wymiar pokazuje to samo', () => {
    place('front', 100, 200, 80, 60);
    loose();
    const before = state();
    doc.transact('skala', (tx) => tx.replace({ ...look('front'), scale: 2 }));
    checkLoose(2);
    doc.undo();
    expect(state()).toBe(before);
    // Opis zmieniony w tej samej transakcji jest już na swoim miejscu.
    const t = [...doc.entitiesOf(sheet().id).values()].find((e): e is TextEnt => e.type === 'text')!;
    doc.transact('razem', (tx) => { tx.replace({ ...look('front'), scale: 2 }); tx.replace({ ...t, p: v(100, 180) }); });
    expect((doc.entitiesOf(sheet().id).get(t.id) as TextEnt).p).toEqual(v(100, 180));
  });

  it('ROZSUN ze zmianą skali też zabiera luźne opisy', () => {
    place('front', 100, 200, 80, 60);
    loose();
    place('left', 300, 200, 150, 60);
    place('top', 100, 60, 80, 230);
    type('ROZSUN');
    clear();
    aligned();
    expect(look('front').scale).toBeGreaterThan(1);
    checkLoose(look('front').scale);
  });

  it('przesunięty rzut zostawia odstęp od ramki', () => {
    place('iso', 300, 200, 200, 100);
    doc.transact('format', (tx) => resizeLayout(doc, tx, sheet(), { width: 297, height: 210 }));
    const b = doc.views.lines(look('iso')).box;
    expect(b.minX - 20).toBeGreaterThan(9.9); expect(287 - b.maxX).toBeGreaterThan(9.9); expect(200 - b.maxY).toBeGreaterThan(9.9);
  });

  it('losowo rosnące bryły z wymiarami: obrysy rzutów nigdy na siebie nie wchodzą', () => {
    let seed = 7;
    const r = (a: number, b: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return a + (seed / 2147483648) * (b - a); };
    const rect = (w: number, h: number) => { const q = [v(-w / 2, -h / 2), v(w / 2, -h / 2), v(w / 2, h / 2), v(-w / 2, h / 2)]; return q.map((p, i) => seg(p, q[(i + 1) % 4]!)); };
    // Pomiar wprost na obrysach, niezależny od wykrywania kolizji w programie.
    const over = () => { const b = views().map((e) => doc.views.lines(e).body); let n = 0; b.forEach((p, i) => b.slice(i + 1).forEach((q) => { if (Math.min(p.maxX, q.maxX) - Math.max(p.minX, q.minX) > 0.51 && Math.min(p.maxY, q.maxY) - Math.max(p.minY, q.minY) > 0.51) n++; })); return n; };
    let [moved, tight] = [0, 0];
    for (let k = 0; k < 40; k++) {
      doc.transact('czyść', (tx) => { for (const e of [...doc.entitiesOf(sheet().id).values()]) tx.erase(e.id); });
      const [w, d, h] = [r(40, 90), r(30, 60), r(20, 50)];
      place('front', 100, 230, w, h); place('top', 100, 170, w, d); place('left', 180, 230, d, h); place('iso', 250, 120, 70, 60);
      for (const l of ['front', 'top', 'left'] as const) { const b = doc.views.lines(look(l)).body; type('DLI', `${b.minX},${b.minY}`, `${b.maxX},${b.minY}`, `${b.minX + 5},${b.maxY + 12}`); }
      expect(over()).toBe(0);
      // Rysowanie dobiegło końca; porównujemy dopiero z tym stanem.
      doc.settleGrown(sheet().id);
      const [W, D, H] = [w * r(1, 2.2), d * r(1, 1.6), h * r(1, 1.6)];
      for (const [l, a, b] of [['front', W, H], ['top', W, D], ['left', D, H], ['iso', 70 * r(1, 1.5), 60 * r(1, 1.4)]] as const) sizes.set(l, rect(a, b));
      const at = JSON.stringify(views().map((e) => e.p));
      const hit = (refresh(), over());
      log.length = 0;
      updater.spread();
      if (log.some((m) => m.includes('nie mieszczą się'))) { tight++; expect(JSON.stringify(views().map((e) => e.p))).toBe(at); continue; }
      expect(over()).toBe(0);
      aligned();
      if (hit) moved++;
    }
    expect(moved).toBeGreaterThan(20);
    expect(tight).toBeLessThan(10);
  });

  it('losowe układy: nic na siebie nie zachodzi, osie zostają, a to, co dobre, stoi', () => {
    let seed = 11;
    const r = (a: number, b: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return a + (seed / 2147483648) * (b - a); };
    let [done, tight, longest] = [0, 0, 0];
    for (let k = 0; k < 60; k++) {
      doc.transact('czyść', (tx) => { for (const e of [...doc.entitiesOf(sheet().id).values()]) tx.erase(e.id); });
      const [w, d, h] = [r(20, 110), r(20, 80), r(20, 70)];
      const [x, y] = [r(60, 200), r(150, 250)];
      place('front', x, y, w, h); place('top', x, y - r(20, 100), w, d); place('left', x + r(20, 150), y, d, h); place('iso', r(200, 380), r(50, 200), r(30, 90), r(30, 80));
      doc.transact('teksty', (tx) => { for (let i = 0; i < 5; i++) tx.add({ type: 'text', p: v(r(30, 380), r(40, 280)), text: `Uwaga ${i}`, h: 3.5, rot: 0, ha: 'left', va: 'base' }, sheet().id); });
      const bad = collisions(doc, sheet()).length;
      const before = JSON.stringify(views());
      const t = performance.now();
      const result = doc.transact('układ', (tx) => arrange(doc, tx, sheet()));
      longest = Math.max(longest, performance.now() - t);
      if (result === 'tight') { tight++; expect(JSON.stringify(views())).toBe(before); continue; }
      if (!bad) { expect(result).toBe('fine'); expect(JSON.stringify(views())).toBe(before); }
      clear();
      aligned();
      for (const e of views()) { const b = boundsOf(e as Entity, doc.contextOf(sheet().id)); expect(b.minX).toBeGreaterThan(19.4); expect(b.maxX).toBeLessThan(410.6); expect(b.minY).toBeGreaterThan(9.4); expect(b.maxY).toBeLessThan(287.6); }
      done++;
    }
    expect(done).toBeGreaterThan(40);
    expect(tight).toBeLessThan(20);
    expect(longest).toBeLessThan(400);
  });
});
