import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { COMMANDS } from '../src/commands';
import { Drawing } from '../src/document/document';
import { boundsOf, explode, transform } from '../src/document/entity';
import { leaderShape } from '../src/document/leader';
import { addLayout } from '../src/document/layout';
import { textBox, textWidth } from '../src/document/strokeFont';
import { DEFAULT_LAYER, DEFAULT_SETTINGS, type Draft, type Entity, type EntityId, type LeaderEnt, type SolidEnt } from '../src/document/types';
import { viewsOf } from '../src/document/viewSet';
import { mirroring, rotation } from '../src/geometry/mat';
import { I3 } from '../src/geometry/mat3d';
import { type Vec, dist, v } from '../src/geometry/vec';
import { CommandManager, Selection } from '../src/interaction/command';
import { gripsOf } from '../src/interaction/grips';
import { pickAt } from '../src/interaction/pick';
import { type SnapKind, findSnap } from '../src/interaction/snap';
import { View } from '../src/interaction/view';
import { ViewUpdater } from '../src/interaction/viewUpdater';
import { readDxf } from '../src/io/dxfRead';
import { writeDxf } from '../src/io/dxfWrite';
import { parse, save, snapshot } from '../src/io/native';
import { runJob } from '../src/kernel/ops';
import type { Job, JobResult } from '../src/kernel/protocol';

let oc: OpenCascadeInstance;
beforeAll(async () => { oc = await loadForNode(); }, 30000);

let doc: Drawing; let sel: Selection; let cad: CommandManager; let log: string[]; let updater: ViewUpdater;
const solve = (job: Job) => ({ done: (async (): Promise<JobResult> => runJob(oc, job))(), cancel: () => {} });
const type = (...rows: string[]) => rows.forEach((r) => cad.submit(r));
const add = (...d: Draft[]): Entity[] => doc.transact('t', (tx) => tx.addMany(d));
const set = (e: Entity) => doc.transact('zmiana', (tx) => tx.replace(e));
const line = (x1: number, y1: number, x2: number, y2: number): Draft => ({ type: 'line', a: v(x1, y1), b: v(x2, y2) });
const rect = (x: number, y: number, w: number, h: number): Draft => ({ type: 'polyline', closed: true, pts: [v(x, y), v(x + w, y), v(x + w, y + h), v(x, y + h)] });
const leaders = (d = doc) => [...d.entities.values()].filter((e): e is LeaderEnt => e.type === 'leader').sort((a, b) => a.id - b.id);
const near = (p: Vec, x: number, y: number, digits = 6) => { expect(p.x).toBeCloseTo(x, digits); expect(p.y).toBeCloseTo(y, digits); };
const state = () => JSON.stringify(snapshot(doc));
const move = (dx: number, dy: number, ...ids: EntityId[]) => { sel.replace(ids); type('M', '0,0', `${dx},${dy}`); sel.clear(); };
const note = (e: Partial<LeaderEnt> = {}): LeaderEnt => ({ id: 1, layer: '0', color: null, linetype: null, weight: null, type: 'leader', tips: [v(0, 0)], at: v(20, 20), text: 'Stal', ...e });

beforeEach(() => {
  doc = new Drawing(); sel = new Selection(doc); log = [];
  const view = new View();
  view.width = 1000; view.height = 700; view.center = v(210, 148); view.scale = 2;
  doc.onNotice((m) => log.push(m));
  updater = new ViewUpdater(doc, solve, (m) => log.push(m));
  cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: () => {}, changed: () => {}, solve }, COMMANDS);
});

describe('wygląd odnośnika', () => {
  const s = DEFAULT_SETTINGS; // tekst 3,5 mm, strzałka 3 mm
  const shelf = (e: LeaderEnt) => leaderShape(e, s).curves.find((c) => c.t === 'seg' && c.a.y === c.b.y) as { a: Vec; b: Vec } | undefined;

  it('opis leży nad półką szeroką jak tekst, po stronie, w którą prowadzi linia', () => {
    const right = shelf(note())!;
    near(right.a, 20, 20);
    expect(right.b.x - 20).toBeCloseTo(textWidth('Stal') * 3.5 + 2);
    const { text } = leaderShape(note(), s);
    expect([text!.ha, text!.va, text!.rot, text!.h]).toEqual(['left', 'base', 0, 3.5]);
    near(text!.p, 21, 21);
    const left = shelf(note({ at: v(-20, 20) }))!;
    expect(left.b.x).toBeCloseTo(-20 - textWidth('Stal') * 3.5 - 2);
    expect(leaderShape(note({ at: v(-20, 20) }), s).text!.p.x).toBeCloseTo(left.b.x + 1);
  });

  it('kilka wierszy stoi w całości nad półką', () => {
    const { text } = leaderShape(note({ text: 'Beton\nC25/30' }), s);
    expect(Math.min(...textBox(text!).map((p) => p.y))).toBeCloseTo(21);
  });

  it('opis z boku stoi na wysokości krótkiej półki', () => {
    for (const x of [20, -20]) {
      const e = note({ at: v(x, 20), look: 'side' });
      const box = textBox(leaderShape(e, s).text!);
      const [lo, hi] = [Math.min(...box.map((p) => p.x)), Math.max(...box.map((p) => p.x))];
      const end = shelf(e)!.b.x;
      expect(x > 0 ? lo - end : end - hi).toBeCloseTo(1);
      expect((Math.min(...box.map((p) => p.y)) + Math.max(...box.map((p) => p.y))) / 2).toBeCloseTo(20, 0);
    }
  });

  it('przy kilku wierszach półka z boku trafia w pierwszy', () => {
    const one = leaderShape(note({ look: 'side', text: 'Profil' }), s).text!;
    const three = leaderShape(note({ look: 'side', text: 'Profil\nstal\nP.813' }), s).text!;
    expect(Math.max(...textBox(three).map((p) => p.y))).toBeCloseTo(Math.max(...textBox(one).map((p) => p.y)));
  });

  it('stronę opisu można wybrać, a lustro ją odwraca', () => {
    const e = note({ at: v(-1, 20), side: 'right' });
    expect(shelf(e)!.b.x).toBeGreaterThan(0);
    expect(shelf(transform(e, mirroring(v(0, 0), v(0, 1))))!.b.x).toBeLessThan(0);
    expect(transform(e, rotation(0.3)).side).toBe('right');
  });

  it('numer w kółku: linia kończy się na okręgu, a numer stoi w środku', () => {
    const shape = leaderShape(note({ text: '12', look: 'circle' }), s);
    const ring = shape.curves.find((c) => c.t === 'arc') as { c: Vec; r: number };
    near(ring.c, 20, 20);
    expect(ring.r).toBeGreaterThan((textWidth('12') * 3.5) / 2);
    const leg = shape.curves.find((c) => c.t === 'seg') as { a: Vec; b: Vec };
    expect(dist(leg.b, ring.c)).toBeCloseTo(ring.r);
    expect([shape.text!.ha, shape.text!.va]).toEqual(['center', 'middle']);
  });

  it('strzałka, kropka albo sam koniec linii, osobno dla każdego wskazanego miejsca', () => {
    const tips = [v(0, 0), v(10, 0)];
    expect(leaderShape(note({ tips }), s).fills).toHaveLength(2);
    expect(leaderShape(note({ tips }), s).fills[0]).toHaveLength(3);
    near(leaderShape(note({ tips }), s).fills[0]![0]!, 0, 0);
    expect(leaderShape(note({ tips, end: 'dot' }), s).fills[1]!.length).toBeGreaterThan(8);
    expect(leaderShape(note({ tips, end: 'none' }), s).fills).toHaveLength(0);
  });

  it('po obrocie opis nadal czyta się od dołu, a zasięg obejmuje tekst', () => {
    const e = transform(note(), rotation(Math.PI / 2));
    near(e.at, -20, 20);
    expect(leaderShape(e, s).text!.rot).toBe(0);
    const b = boundsOf(note(), doc);
    expect(b.maxY).toBeGreaterThan(24);
    expect(b.maxX).toBeGreaterThan(25);
  });

  it('klik w tekst zaznacza, uchwyty przestawiają opis i strzałkę, rozbicie daje linie i tekst', () => {
    const [e] = add(note()) as [LeaderEnt];
    expect(pickAt(doc, v(25, 22), 2)?.id).toBe(e.id);
    const grips = gripsOf(e);
    expect((grips.find((g) => g.p.x === 20)!.move(v(30, 40)) as LeaderEnt).at).toEqual(v(30, 40));
    expect((grips.find((g) => g.p.x === 0)!.move(v(5, 5)) as LeaderEnt).tips).toEqual([v(5, 5)]);
    expect(explode(e, doc)!.map((d) => d.type).sort()).toEqual(['hatch', 'line', 'line', 'text']);
  });
});

describe('komendy', () => {
  it('wskazanie linii daje strzałkę powiązaną z tą linią', () => {
    const [l] = add(line(0, 0, 100, 0));
    type('ODNOSNIK', '37,0', '60,30', 'Blacha\\Pt=8');
    expect(leaders()[0]).toMatchObject({ tips: [v(37, 0)], at: v(60, 30), text: 'Blacha\nt=8', links: { 0: l!.id } });
    expect(leaders()[0]!.end).toBeUndefined();
  });

  it('wskazanie wnętrza obszaru daje kropkę powiązaną z tym obszarem', () => {
    const [, small] = add(rect(0, 0, 100, 100), rect(20, 20, 30, 30));
    type('ODNOSNIK', '30,33', '120,60', 'Beton');
    expect(leaders()[0]).toMatchObject({ end: 'dot', links: { 0: small!.id } });
  });

  it('wskazując krawędź okręgu, strzałka trafia w krawędź, a nie w środek', () => {
    add({ type: 'circle', c: v(50, 50), r: 20 });
    const modes = new Set<SnapKind>(['end', 'cen', 'qua']);
    const p = v(50 + 20.1 * Math.cos(0.7), 50 + 20.1 * Math.sin(0.7));
    expect(findSnap(doc, p, 4, { modes })?.kind).toBe('cen');
    const hit = findSnap(doc, p, 4, { modes, edge: true })!;
    expect(hit.kind).toBe('nea');
    expect(dist(hit.p, v(50, 50))).toBeCloseTo(20);
    // Sam środek nadal da się wskazać, celując w niego.
    expect(findSnap(doc, v(51, 50), 4, { modes, edge: true })?.kind).toBe('cen');
  });

  it('na warstwie z grubą linią odnośnik jest cienki, żeby grot był widoczny', () => {
    doc.transact('w', (tx) => { tx.setLayer({ ...DEFAULT_LAYER, weight: 0.7 }); });
    type('ODNOSNIK', '0,0', '20,20', 'Uwaga');
    expect(leaders()[0]!.weight).toBe(0.25);
    doc.transact('w', (tx) => { tx.setLayer({ ...DEFAULT_LAYER, weight: 0.18 }); });
    type('ODNOSNIK', '0,50', '20,70', 'Uwaga');
    expect(leaders()[1]!.weight).toBeNull();
  });

  it('w pustym miejscu powstaje zwykła strzałka bez powiązania', () => {
    type('ODNOSNIK', '0,0', '20,20', 'Uwaga');
    expect(leaders()[0]!.links).toBeUndefined();
    expect(leaders()[0]!.end).toBeUndefined();
  });

  it('jeden opis może mieć kilka strzałek, a później dostać następne', () => {
    const [a, b, c] = add(line(0, 0, 10, 0), line(20, 0, 30, 0), line(40, 0, 50, 0));
    type('ODNOSNIK', '5,0', 'K', '25,0', '60,30', '2 płaskowniki');
    expect(leaders()[0]!.links).toEqual({ 0: a!.id, 1: b!.id });
    sel.replace([leaders()[0]!.id]);
    type('DODAJSTRZALKE', '45,0', '');
    expect(leaders()[0]!.tips).toHaveLength(3);
    expect(leaders()[0]!.links).toEqual({ 0: a!.id, 1: b!.id, 2: c!.id });
  });

  it('bez opisu nic nie powstaje', () => {
    type('ODNOSNIK', '0,0', '20,20', '');
    expect(leaders()).toHaveLength(0);
    expect(cad.active).toBeNull();
  });

  it('numery pozycji liczą się same, aż do Entera', () => {
    type('POZYCJA', '0,0', '20,20', '', '5,0', '40,20', '', '9,0', '60,20', '7', '');
    expect(leaders().map((e) => [e.text, e.look])).toEqual([['1', 'circle'], ['2', 'circle'], ['7', 'circle']]);
    type('POZYCJA', '0,50', '20,70', '', '');
    expect(leaders().at(-1)!.text).toBe('8');
  });

  it('POWIAZ wiąże też odnośniki wczytane bez powiązania', () => {
    const [l] = add(line(0, 0, 100, 0));
    const [e] = add(note({ tips: [v(40, 0)] }));
    sel.replace([e!.id]);
    type('POWIAZ');
    expect(leaders()[0]!.links).toEqual({ 0: l!.id });
  });
});

describe('strzałka idzie za obiektem', () => {
  it('z dowolnego miejsca na linii, a opis zachowuje odstęp; jedno undo cofa oba', () => {
    const [l] = add(line(0, 0, 100, 0));
    type('ODNOSNIK', '25,0', '45,30', 'Opis');
    const before = state();
    set({ ...l!, a: v(0, 10), b: v(200, 10) } as Entity);
    near(leaders()[0]!.tips[0]!, 50, 10);
    near(leaders()[0]!.at, 70, 40);
    doc.undo();
    expect(state()).toBe(before);
  });

  it('po obrocie i po zmianie kształtu obrysu', () => {
    const [r] = add(rect(0, 0, 100, 50));
    type('ODNOSNIK', '100,20', '130,40', 'Krawędź');
    set(transform(r!, rotation(Math.PI / 2)));
    near(leaders()[0]!.tips[0]!, -20, 100);
    doc.undo();
    // Dołożony wierzchołek zmienia budowę obrysu; prawy bok przesuwa się na x = 140.
    set({ ...r!, pts: [v(0, 0), v(50, 0), v(140, 0), v(140, 50), v(0, 50)] } as Entity);
    near(leaders()[0]!.tips[0]!, 140, 20, 3);
  });

  it('kropka w środku pola zostaje w tym samym miejscu pola, także kreskowanego', () => {
    const [r] = add(rect(0, 0, 100, 100));
    type('BH', '50,50', '');
    type('ODNOSNIK', '25,25', '150,60', 'Beton');
    set({ ...r!, pts: [v(0, 0), v(200, 0), v(200, 100), v(0, 100)] } as Entity);
    near(leaders()[0]!.tips[0]!, 50, 25);
  });

  it('z dwiema strzałkami rusza się tylko ta, której obiekt się przesunął, a opis stoi', () => {
    const [a] = add(line(0, 0, 10, 0), line(20, 0, 30, 0));
    type('ODNOSNIK', '5,0', 'K', '25,0', '60,30', 'Dwa');
    move(0, -7, a!.id);
    const [e] = leaders();
    near(e!.tips[0]!, 5, -7); near(e!.tips[1]!, 25, 0); near(e!.at, 60, 30);
  });

  it('usunięcie obiektu zostawia odnośnik i mówi o tym', () => {
    const [l] = add(line(0, 0, 100, 0));
    type('ODNOSNIK', '25,0', '45,30', 'Opis');
    const before = state();
    doc.transact('u', (tx) => tx.erase(l!.id));
    expect(leaders()[0]!.links).toBeUndefined();
    expect(log.join()).toContain('Odnośnik stracił powiązanie');
    doc.undo();
    expect(state()).toBe(before);
  });

  it('przeciągnięta strzałka wiąże się z nowym obiektem, a przesunięty opis nic nie zmienia', () => {
    const [l, m] = add(line(0, 0, 100, 0), line(0, 50, 100, 50));
    type('ODNOSNIK', '25,0', '45,30', 'Opis');
    const e = leaders()[0]!;
    set({ ...e, at: v(80, 20) });
    expect(leaders()[0]!.links).toEqual({ 0: l!.id });
    set({ ...leaders()[0]!, tips: [v(33, 50)] });
    expect(leaders()[0]!.links).toEqual({ 0: m!.id });
    move(1, 1, m!.id);
    near(leaders()[0]!.tips[0]!, 34, 51);
  });

  it('kopia razem z obiektem trzyma się kopii, a blok zachowuje powiązanie w środku', () => {
    const [l] = add(line(0, 0, 100, 0));
    type('ODNOSNIK', '25,0', '45,30', 'Opis');
    sel.replace([l!.id, leaders()[0]!.id]);
    type('CO', '0,0', '0,200', '');
    const [, copy] = leaders();
    expect(copy!.links![0]).not.toBe(l!.id);
    move(0, 5, copy!.links![0]!);
    near(leaders()[1]!.tips[0]!, 25, 205);
    near(leaders()[0]!.tips[0]!, 25, 0);
  });
});

describe('odnośnik na rzucie bryły', () => {
  /** Płyta w × 50 × 20 z otworem w x; w widoku z góry lewy dolny róg leży w 150,75. */
  const plate = (w: number, x: number, r = 10) => runJob(oc, { op: 'extrude', height: 20, profiles: [{ outer: { closed: true, pts: [v(0, 0), v(w, 0), v(w, 50), v(0, 50)] }, holes: r ? [{ closed: true, pts: [{ x: x + r, y: 25, bulge: 1 }, { x: x - r, y: 25, bulge: 1 }] }] : [] }] }).shapes![0]!;
  const solid = () => [...doc.entitiesOf(0).values()].find((e): e is SolidEnt => e.type === 'solid')!;
  const top = () => viewsOf(doc, doc.layoutList[0]!.id)[0]!;
  const sheet = () => doc.activate(doc.layoutList[0]!.id);
  const change = async (shape: SolidEnt['shape']) => { doc.activate(0); set({ ...solid(), shape }); sheet(); await updater.ready(); };
  beforeEach(async () => {
    add({ type: 'solid', shape: plate(100, 30), m: I3 });
    const l = doc.transact('a', (tx) => addLayout(doc, tx, {}, false));
    doc.activate(l.id);
    type('RZUTY', 'S', '1', 'G', '200,100', '');
    await updater.ready();
  });

  it('wskazuje krawędź otworu, prostą krawędź i pole; wszystko idzie za bryłą i wraca po cofnięciu co do bajta', async () => {
    const d = 10 * Math.SQRT1_2;
    type('ODNOSNIK', `${180 + d},${100 + d}`, '200,140', 'Ø20');
    type('ODNOSNIK', '220,75', '240,60', 'Krawędź');
    type('ODNOSNIK', '225,100', '270,120', 'Stal');
    expect(leaders().map((e) => [e.end, e.links![0] === top().id])).toEqual([[undefined, true], [undefined, true], ['dot', true]]);
    const before = JSON.stringify(leaders());
    await change(plate(200, 60, 20));
    const [hole, edge, field] = leaders();
    near(hole!.tips[0]!, 210 + 2 * d, 100 + 2 * d, 3);
    near(edge!.tips[0]!, 290, 75, 3);
    near(field!.tips[0]!, 300, 100, 3);
    doc.undo();
    sheet();
    expect(JSON.stringify(leaders())).toBe(before);
  });

  it('usunięty otwór zostawia odnośnik na miejscu z komunikatem', async () => {
    type('ODNOSNIK', '190,100', '200,140', 'Ø20');
    await change(plate(100, 30, 0));
    near(leaders()[0]!.tips[0]!, 190, 100);
    expect(log.some((m) => /^Odnośnik został na miejscu/.test(m))).toBe(true);
  });

  it('przesunięcie i skala rzutu zabierają odnośnik ze sobą', () => {
    type('ODNOSNIK', '190,100', '210,140', 'Ø20');
    move(20, -10, top().id);
    near(leaders()[0]!.tips[0]!, 210, 90);
    near(leaders()[0]!.at, 230, 130);
  });
});

describe('pliki', () => {
  const all5 = (): Draft[] => [
    note({ text: 'Stal „S355”\nżółty', tips: [v(0, 0), v(10, 0)] }), note({ tips: [v(100, 0)], at: v(80, 30), look: 'side', end: 'dot', text: 'Beton' }),
    note({ tips: [v(200, 0)], at: v(230, 20), look: 'circle', text: '12' }), note({ tips: [v(300, 0)], at: v(330, 20), end: 'none', size: 2, text: 'Duży' }), note({ tips: [v(400, 0)], at: v(399, 20), side: 'right', text: 'W prawo' }),
  ].map(({ id: _, ...d }) => d as Draft);

  it('własny format: ta sama treść i numer wersji tylko tam, gdzie potrzeba', () => {
    expect(JSON.parse(save(doc)).version).toBe(2);
    add(...all5());
    const text = save(doc);
    expect(JSON.parse(text).version).toBe(6);
    const d = new Drawing();
    d.load(parse(text));
    expect(leaders(d)).toEqual(leaders());
    const raw = JSON.parse(text);
    raw.entities[0].tips = [];
    raw.entities[1].links = { 0: 'x' };
    raw.entities[2].look = 'gwiazda';
    raw.entities[4].side = 'góra';
    d.load(parse(JSON.stringify(raw)));
    expect(leaders(d)).toHaveLength(1);
  });

  it('własny DXF wraca jako te same odnośniki, bez zostawionych kawałków', () => {
    add(...all5());
    const d = new Drawing();
    d.load(readDxf(writeDxf(doc)));
    expect([...d.entities.values()].map((e) => e.type)).toEqual(['leader', 'leader', 'leader', 'leader', 'leader']);
    leaders(d).forEach((e, i) => {
      const o = leaders()[i]!;
      expect([e.text, e.look, e.end, e.size, e.side]).toEqual([o.text, o.look, o.end, o.size, o.side]);
      expect(e.tips).toHaveLength(o.tips.length);
      e.tips.forEach((p, k) => near(p, o.tips[k]!.x, o.tips[k]!.y));
      near(e.at, o.at.x, o.at.y);
    });
  });

  it('w DXF jest zwykły LEADER z opisem MTEXT, który da się edytować w innym programie', () => {
    add(...all5());
    const text = writeDxf(doc);
    expect(text.split('AcDbLeader').length - 1).toBe(6);
    const changed = text.replace('Beton', 'Beton B500');
    const d = new Drawing();
    d.load(readDxf(changed));
    expect(leaders(d).map((e) => e.text)).toContain('Beton B500');
  });

  it('odnośniki z innego programu stają się odnośnikami, a krzywoliniowy zostaje taki, jaki był', () => {
    const data = readDxf(readFileSync(new URL('fixtures/ezdxf_leaders.dxf', import.meta.url), 'utf8'));
    const got = data.entities.filter((e): e is LeaderEnt => e.type === 'leader');
    expect(got.map((e) => [e.text, e.tips.length, e.look])).toEqual([['Stal S355', 1, 'side'], ['Otwory\nM12', 2, 'side'], ['Beton C25/30', 1, 'side']]);
    near(got[0]!.tips[0]!, 10, 10);
    // Tekst stoi dokładnie tam, gdzie w pliku: zaczyna się w x = 52, a w pionie jest wyśrodkowany na y = 30.
    const box = textBox(leaderShape(got[0]!, data.settings).text!);
    expect(Math.min(...box.map((p) => p.x))).toBeCloseTo(52);
    expect((Math.min(...box.map((p) => p.y)) + Math.max(...box.map((p) => p.y))) / 2).toBeCloseTo(30);
    expect(got[0]!.layer).toBe('Opis');
    expect(data.entities.filter((e) => e.type !== 'leader').map((e) => e.type).sort()).toEqual(['hatch', 'polyline', 'text']);
  });
});
