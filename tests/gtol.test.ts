import { beforeEach, describe, expect, it } from 'vitest';
import { COMMANDS } from '../src/commands';
import { holdFrame } from '../src/commands/gtol';
import { Drawing } from '../src/document/document';
import { boundsOf, explode } from '../src/document/entity';
import { GEO, checkRow, joinValue, nextDatum, splitValue } from '../src/document/gtol';
import { addLayout } from '../src/document/layout';
import { leaderShape } from '../src/document/leader';
import { DEFAULT_SETTINGS, type Entity, type FrameRow, type GeoKind, type LeaderEnt } from '../src/document/types';
import { viewDraft, viewsOf } from '../src/document/viewSet';
import { type Curve, seg } from '../src/geometry/curves';
import { type Vec, v } from '../src/geometry/vec';
import { CommandManager, Selection } from '../src/interaction/command';
import { gripsOf } from '../src/interaction/grips';
import { View } from '../src/interaction/view';
import { readDxf } from '../src/io/dxfRead';
import { writeDxf } from '../src/io/dxfWrite';
import { parse, save, snapshot } from '../src/io/native';

const S = DEFAULT_SETTINGS;
const H = 3.5;
const UP = Math.PI / 2;
const row = (kind: GeoKind, value: string, ...refs: string[]): FrameRow => ({ kind, value, refs });
const base = { id: 1, layer: '0', color: null, linetype: null, weight: null, type: 'leader' as const, text: '' };
const frame = (o: Partial<LeaderEnt> = {}, ...rows: FrameRow[]): LeaderEnt => ({ ...base, tips: [v(0, 0)], at: v(30, 20), look: 'frame', frame: { n: UP, rows: rows.length ? rows : [row('square', '0,05', 'A')] }, ...o });
const datum = (o: Partial<LeaderEnt> = {}): LeaderEnt => ({ ...base, tips: [v(0, 0)], at: v(0, 14), text: 'A', look: 'datum', datum: { n: UP }, ...o });

let doc: Drawing; let sel: Selection; let cad: CommandManager; let log: string[]; let shown: string[];
const type = (...rows: string[]) => rows.forEach((r) => cad.submit(r));
const all = (look: 'frame' | 'datum', space = doc.active) => [...doc.entitiesOf(space).values()].filter((e): e is LeaderEnt => e.type === 'leader' && e.look === look).sort((a, b) => a.id - b.id);
const near = (a: Vec, b: Vec) => { expect(a.x).toBeCloseTo(b.x, 6); expect(a.y).toBeCloseTo(b.y, 6); };
const deg = (a: number) => ((Math.round((a * 180) / Math.PI * 1e6) / 1e6) % 360 + 360) % 360;
const segs = (e: LeaderEnt) => leaderShape(e, S).curves.filter((c): c is Extract<Curve, { t: 'seg' }> => c.t === 'seg');
const texts = (e: LeaderEnt) => leaderShape(e, S).extra!.map((t) => t.text);
beforeEach(() => {
  doc = new Drawing(); sel = new Selection(doc); log = []; shown = [];
  const view = new View(); view.width = 1000; view.height = 700; view.scale = 5; view.center = v(50, 30);
  doc.onNotice((m) => log.push(m));
  cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: (a) => shown.push(a), changed: () => {} }, COMMANDS);
  holdFrame(null);
});

describe('wygląd ramki', () => {
  it('komórki: symbol, wartość i bazy, wysokość dwa razy większa od pisma', () => {
    const e = frame({ at: v(0, 0) }, row('position', 'Ø0,1Ⓜ', 'A', 'B', 'C'));
    const b = boundsOf(e as Entity, doc);
    expect(b.maxY - b.minY).toBeCloseTo(2 * H, 6);
    // Punkt wstawienia to środek lewego boku, jak w innych programach.
    expect(b.minX).toBeCloseTo(0, 6); expect(b.maxY).toBeCloseTo(H, 6);
    expect(texts(e)).toEqual(['Ø0,1', 'M', 'A', 'B', 'C']);
    // Pionowe kreski: brzegi i cztery przegrody.
    const xs = [...new Set(segs(e).filter((s) => Math.abs(s.a.x - s.b.x) < 1e-9 && Math.abs(Math.abs(s.a.y - s.b.y) - 2 * H) < 1e-6).map((s) => s.a.x.toFixed(4)))];
    expect(xs).toHaveLength(6);
    // Litera w kółku ma swoje kółko, a napisy mieszczą się w komórkach.
    expect(leaderShape(e, S).curves.filter((c) => c.t === 'arc').length).toBe(2);
    for (const t of leaderShape(e, S).extra!) { expect(t.p.y).toBeGreaterThan(-H); expect(t.p.y + t.h).toBeLessThan(H); }
  });

  it('kilka wierszy stoi jeden pod drugim, a dopisek nad ramką', () => {
    const e = frame({ at: v(0, 0), text: '4×' }, row('position', 'Ø0,1', 'A'), row('square', '0,02', 'A'));
    const b = boundsOf(e as Entity, doc);
    expect(b.minY).toBeCloseTo(-3 * H, 6);
    expect(b.maxY).toBeGreaterThan(H + H);
    expect(texts(e)).toContain('4×');
  });

  it('każdy z 14 symboli ma własny rysunek w obrębie swojej komórki', () => {
    const seen = new Set<string>();
    expect(Object.keys(GEO)).toHaveLength(14);
    for (const kind of Object.keys(GEO) as GeoKind[]) {
      const plain = frame({ at: v(0, 0) }, row(kind, '0,1'));
      const s = leaderShape(plain, S);
      const inCell = (p: Vec) => p.x > 0.05 && p.x < 2 * H - 0.05 && Math.abs(p.y) < H - 0.05;
      const marks = s.curves.filter((c) => (c.t === 'arc' ? inCell(c.c) : inCell(c.a) && inCell(c.b)));
      expect([kind, marks.length > 0]).toEqual([kind, true]);
      for (const c of marks) if (c.t === 'arc') expect(c.r).toBeLessThan(H);
      seen.add(JSON.stringify(marks));
      expect(GEO[kind].label.length).toBeGreaterThan(3);
    }
    expect(seen.size).toBe(14);
  });

  it('strzałka pada prostopadle na krawędź, a do ramki dochodzi poziomo', () => {
    const check = (n: number, at: Vec) => {
      const e = frame({ at, frame: { n, rows: [row('flat', '0,1')] } });
      const s = leaderShape(e, S);
      const [first] = s.curves.filter((c): c is Extract<Curve, { t: 'seg' }> => c.t === 'seg');
      const dir = { x: first!.b.x - first!.a.x, y: first!.b.y - first!.a.y };
      near(first!.a, v(0, 0));
      expect(Math.abs(dir.x * Math.sin(n) - dir.y * Math.cos(n)) / Math.hypot(dir.x, dir.y)).toBeLessThan(1e-9);
      expect(s.fills).toHaveLength(1); near(s.fills[0]![0]!, v(0, 0));
      return boundsOf(e as Entity, doc);
    };
    check(UP, v(30, 20)); check(UP, v(-30, 20)); check(UP, v(30, -20)); check(0, v(40, 25)); check(0, v(40, 0.2)); check(Math.PI, v(-40, 25)); check(Math.PI / 4, v(40, 25)); check(UP, v(0, 20));
    // Ramka po lewej kończy się tam, gdzie wskazano, więc nie zasłania strzałki.
    expect(boundsOf(frame({ at: v(-30, 20) }) as Entity, doc).minX).toBeLessThan(-30 - 2 * H);
  });

  it('bez strzałki stoi sama ramka', () => {
    const e = frame({ tips: [v(10, 10)], at: v(10, 10), frame: { rows: [row('flat', '0,1')] } });
    expect(leaderShape(e, S).fills).toHaveLength(0);
    expect(boundsOf(e as Entity, doc).minX).toBeCloseTo(10, 6);
  });
});

describe('wygląd bazy', () => {
  it('trójkąt leży na krawędzi, a litera zawsze stoi prosto', () => {
    for (const n of [UP, 0, Math.PI, -UP, 1]) {
      const at = v(14 * Math.cos(n), 14 * Math.sin(n));
      const s = leaderShape(datum({ at, datum: { n } }), S);
      const [tri] = s.fills;
      expect(tri).toHaveLength(3);
      const along = tri!.map((p) => p.x * Math.cos(n) + p.y * Math.sin(n)).sort((a, b) => a - b);
      expect(along[0]).toBeCloseTo(0, 6); expect(along[1]).toBeCloseTo(0, 6); expect(along[2]).toBeGreaterThan(2);
      expect(s.text ?? s.extra![0]).toMatchObject({ text: 'A', rot: 0 });
      // Linia łączy wierzchołek trójkąta z ramką i nie wchodzi do jej środka.
      const box = { minX: at.x - H, maxX: at.x + H, minY: at.y - H, maxY: at.y + H };
      const [line] = s.curves as Extract<Curve, { t: 'seg' }>[];
      expect(line!.b.x > box.minX + 1e-6 && line!.b.x < box.maxX - 1e-6 && line!.b.y > box.minY + 1e-6 && line!.b.y < box.maxY - 1e-6).toBe(false);
    }
  });
});

describe('zapis wartości i zasady', () => {
  it('składa i rozkłada wartość', () => {
    expect(splitValue('Ø0,05Ⓜ')).toEqual({ dia: true, value: '0,05', mod: 'M' });
    expect(splitValue('0,1')).toEqual({ dia: false, value: '0,1', mod: '' });
    expect(joinValue({ dia: true, value: '0.05', mod: 'M' }, S)).toBe('Ø0,05Ⓜ');
    expect(joinValue({ dia: false, value: ' 0,1 ', mod: '' }, { ...S, comma: false })).toBe('0.1');
  });

  it('pilnuje wartości i baz', () => {
    expect(checkRow(row('square', '0,05', 'A'))).toBeNull();
    expect(checkRow(row('flat', '0,05'))).toBeNull();
    expect(checkRow(row('position', 'Ø0,1'))).toBeNull();
    expect(checkRow(row('square', '0,05'))).toContain('baz');
    expect(checkRow(row('runout', '0,05'))).toContain('baz');
    expect(checkRow(row('flat', '0,05', 'A'))).toContain('baz');
    expect(checkRow(row('flat', ''))).toContain('wartość');
    expect(checkRow(row('flat', 'abc'))).toContain('wartość');
    expect(checkRow(row('flat', '0'))).toContain('wartość');
    expect(checkRow(row('flat', 'Ø0,1'))).toContain('Ø');
    expect(checkRow(row('position', 'Ø0,1', 'A', 'A'))).toContain('powtarza');
    expect(checkRow(row('coaxial', 'Ø0,1', 'A-B'))).toBeNull();
  });

  it('litery baz pomijają te, które mylą się z cyframi', () => {
    expect(nextDatum([])).toBe('A');
    expect(nextDatum([datum(), datum({ text: 'B' })])).toBe('C');
    expect(nextDatum('ABCDEFGH'.split('').map((text) => datum({ text })))).toBe('J');
  });
});

describe('komendy', () => {
  beforeEach(() => type('REC', '0,0', '60,40'));
  const rect = () => [...doc.entities.values()].find((e) => e.type === 'polyline')!;
  const put = (...rows: FrameRow[]) => { holdFrame({ rows, note: '' }); type('RAMKA', '45,40', '80,60'); };

  it('bez treści otwiera okno, a z treścią pyta o miejsce', () => {
    type('RAMKA');
    expect(shown).toEqual(['gtol']); expect(cad.active).toBeNull();
    type('BAZA', '10,0', '10,-12', '');
    type('');
    put(row('square', '0,05', 'A'));
    const [f] = all('frame');
    near(f!.tips[0]!, v(45, 40)); near(f!.at, v(80, 60)); expect(deg(f!.frame!.n!)).toBe(90);
    expect(f!.links).toEqual({ 0: rect().id });
    expect(log.some((m) => m.includes('Bazy'))).toBe(false);
    // Treść jest jednorazowa.
    type('RAMKA');
    expect(shown).toEqual(['gtol', 'gtol']);
  });

  it('ostrzega o bazie, której nie ma na rysunku', () => {
    put(row('position', 'Ø0,1', 'A', 'BⓂ'));
    expect(log.at(-1)).toMatch(/Baz A, B nie ma.*BAZA/);
  });

  it('ramka bez strzałki', () => {
    holdFrame({ rows: [row('flat', '0,1')], note: '2×' });
    type('RAMKA', 'B', '100,10');
    const [f] = all('frame');
    near(f!.tips[0]!, v(100, 10)); near(f!.at, v(100, 10)); expect(f!.text).toBe('2×'); expect(f!.links).toBeUndefined();
  });

  it('bazy dostają kolejne litery i stoją prostopadle do krawędzi', () => {
    type('BAZA', '10,0', '10,-3', '', '0,30', '-25,33', '', '');
    const [a, b] = all('datum');
    expect([a!.text, b!.text]).toEqual(['A', 'B']);
    expect(deg(a!.datum!.n!)).toBe(270); expect(deg(b!.datum!.n!)).toBe(180);
    // Ramka litery leży na prostopadłej, także gdy wskazano miejsce z boku.
    expect(a!.at.x).toBeCloseTo(10, 6); expect(a!.at.y).toBeLessThan(-2 * H);
    near(b!.at, v(-25, 30));
    expect(a!.links).toEqual({ 0: rect().id });
  });

  it('jadą i obracają się z obiektem, a cofanie wraca co do bajta', () => {
    type('BAZA', '10,0', '10,-20', '', '');
    put(row('square', '0,05', 'A'));
    const before = JSON.stringify(snapshot(doc));
    sel.replace([rect().id]); type('MOVE', '0,0', '10,5');
    near(all('datum')[0]!.tips[0]!, v(20, 5)); near(all('datum')[0]!.at, v(20, -15));
    near(all('frame')[0]!.tips[0]!, v(55, 45)); near(all('frame')[0]!.at, v(90, 65));
    doc.undo(); expect(JSON.stringify(snapshot(doc))).toBe(before);
    sel.replace([rect().id]); type('ROTATE', '0,0', '90');
    const d = all('datum')[0]!;
    near(d.tips[0]!, v(0, 10)); expect(deg(d.datum!.n!)).toBe(0); near(d.at, v(20, 10));
    expect(deg(all('frame')[0]!.frame!.n!)).toBe(180);
    doc.undo(); expect(JSON.stringify(snapshot(doc))).toBe(before);
  });

  it('uchwyt przestawia bazę na drugą stronę i zmienia długość linii', () => {
    type('BAZA', '10,0', '10,-20', '', '');
    const grips = gripsOf(all('datum')[0]!, 1, S);
    expect(grips).toHaveLength(2);
    const up = grips[1]!.move(v(13, 25)) as LeaderEnt;
    near(up.at, v(10, 25)); expect(deg(up.datum!.n!)).toBe(90);
    const moved = grips[0]!.move(v(30, 0)) as LeaderEnt;
    near(moved.tips[0]!, v(30, 0)); near(moved.at, v(30, -20));
  });

  it('zmiana litery bazy poprawia ramki, także przy zamianie dwóch liter', () => {
    type('BAZA', '10,0', '10,-20', '', '0,30', '-20,30', '', '');
    put(row('position', 'Ø0,1', 'A', 'BⓂ', 'A-B'));
    const [a, b] = all('datum');
    doc.transact('litera', (tx) => tx.replace({ ...a!, text: 'D' }));
    expect(all('frame')[0]!.frame!.rows[0]!.refs).toEqual(['D', 'BⓂ', 'D-B']);
    doc.undo();
    doc.transact('zamiana', (tx) => { tx.replace({ ...a!, text: 'B' }); tx.replace({ ...b!, text: 'A' }); });
    expect(all('frame')[0]!.frame!.rows[0]!.refs).toEqual(['B', 'AⓂ', 'B-A']);
    doc.undo();
    expect(all('frame')[0]!.frame!.rows[0]!.refs).toEqual(['A', 'BⓂ', 'A-B']);
  });

  it('druga baza o tej samej literze chroni ramki przed zmianą, a usunięcie ostatniej ostrzega', () => {
    type('BAZA', '10,0', '10,-20', '', '30,0', '30,-20', 'A', '');
    put(row('square', '0,05', 'A'));
    const [a, b] = all('datum');
    doc.transact('litera', (tx) => tx.replace({ ...a!, text: 'C' }));
    expect(all('frame')[0]!.frame!.rows[0]!.refs).toEqual(['A']);
    doc.undo(); log.length = 0;
    doc.transact('u', (tx) => tx.erase(a!.id));
    expect(log).toEqual([]);
    doc.transact('u', (tx) => tx.erase(b!.id));
    expect(log.at(-1)).toMatch(/Bazy A nie ma już.*1/);
  });

  it('do ramki można dodać strzałkę, do bazy nie', () => {
    type('BAZA', '10,0', '10,-20', '', '');
    put(row('square', '0,05', 'A'));
    sel.replace([all('frame')[0]!.id]);
    type('LEADERADD', '60,20', '');
    expect(all('frame')[0]!.tips).toHaveLength(2);
    expect(leaderShape(all('frame')[0]!, S).fills).toHaveLength(2);
    sel.replace([all('datum')[0]!.id]); type('LEADERADD');
    expect(cad.ask?.prompt).toContain('odnośnik');
  });
});

describe('na rzucie bryły', () => {
  it('idą za krawędzią, choć silnik zmienia ich kolejność', () => {
    const l = doc.transact('a', (tx) => addLayout(doc, tx, {}, false)); doc.activate(l.id);
    doc.transact('rzut', (tx) => tx.add(viewDraft('front', v(150, 150), { x: 0, y: 0, z: 0 }, 1, null), l.id));
    const show = (x: number, k: number) => { const q = [v(-50, -30), v(x, -30), v(x, 30), v(-50, 30)]; doc.views.set(doc.views.key(viewsOf(doc, l.id)[0]!), { visible: q.map((_, i) => seg(q[(i + k) % 4]!, q[(i + k + 1) % 4]!)), hidden: [], axes: [] }); doc.refreshViews(); };
    show(50, 0);
    type('BAZA', '120,120', '120,100', '', '');
    holdFrame({ rows: [row('square', '0,05', 'A')], note: '' }); type('RAMKA', '200,140', '230,160');
    for (const k of [1, 2, 3]) {
      show(70, k);
      const [d, f] = [all('datum')[0]!, all('frame')[0]!];
      expect(d.tips[0]!.y).toBeCloseTo(120, 6); expect(deg(d.datum!.n!)).toBe(270); expect(d.at.y).toBeCloseTo(100, 6);
      expect(f.tips[0]!.x).toBeCloseTo(220, 6); expect(deg(f.frame!.n!)).toBe(0); expect(f.at.x).toBeCloseTo(250, 6);
      show(50, 0);
    }
  });
});

describe('pliki', () => {
  const list = (): LeaderEnt[] => [
    frame(), frame({ tips: [v(0, 100)], at: v(-30, 120), text: '4×', frame: { n: UP, rows: [row('position', 'Ø0,1Ⓜ', 'A', 'BⓂ', 'C'), row('square', '0,02', 'A')] } }),
    frame({ tips: [v(100, 0)], at: v(100, 0), frame: { rows: [row('flat', '0,1')] } }), datum({ tips: [v(200, 0)], at: v(200, 15) }), datum({ tips: [v(200, 50)], at: v(180, 50), text: 'B', size: 1.4, datum: { n: Math.PI } }),
    frame({ tips: [v(300, 0), v(320, 0)], at: v(340, 20), end: 'dot', frame: { rows: [row('total', '0,03', 'A-B')] } }),
  ];
  const fill = () => doc.transact('t', (tx) => list().forEach(({ id: _, layer: __, ...d }) => tx.add(d)));
  const leaders = (d: Drawing) => [...d.entities.values()].filter((e): e is LeaderEnt => e.type === 'leader').map(({ id: _, ...e }) => e);

  it('własny format', () => {
    fill();
    const text = save(doc);
    expect(JSON.parse(text).version).toBe(9);
    const next = new Drawing(); next.load(parse(text));
    expect(JSON.stringify(snapshot(next))).toBe(JSON.stringify(snapshot(doc)));
    for (const bad of [undefined, {}, { rows: [] }, { rows: [{ kind: 'x', value: '1', refs: [] }] }, { rows: [{ kind: 'flat', value: 1, refs: [] }] }, { rows: [{ kind: 'flat', value: '1', refs: [2] }] }, { n: 'a', rows: [row('flat', '1')] }]) {
      const raw = JSON.parse(text); raw.entities[0].frame = bad;
      expect([bad, parse(JSON.stringify(raw)).entities.length]).toEqual([bad, list().length - 1]);
    }
  });

  it('DXF: bloki, które u nas wracają jako ramki i bazy', () => {
    fill();
    const text = writeDxf(doc);
    const back = new Drawing(); back.load(readDxf(text));
    expect(leaders(back)).toEqual(leaders(doc));
    expect([...back.blocks.keys()]).toEqual([]);
    expect(text).toContain('RAMKA_1'); expect(text).toContain('BAZA_1');
    const changed = new Drawing(); changed.load(readDxf(text.replace('\r\n0,02\r\n', '\r\n0,09\r\n')));
    expect(leaders(changed)).toHaveLength(list().length - 1);
  });

  it('rozbicie daje linie, okręgi i teksty', () => {
    for (const e of list()) expect(explode(e as Entity, doc)!.every((d) => ['line', 'arc', 'circle', 'text', 'hatch'].includes(d.type))).toBe(true);
  });

  const file = (...ents: string[]) => `0\nSECTION\n2\nHEADER\n9\n$DIMTXT\n40\n3.5\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n${ents.join('')}0\nENDSEC\n0\nEOF\n`;
  const tol = (text: string, extra = '') => `0\nTOLERANCE\n5\nAA\n8\nRamki\n3\nStandard\n10\n10\n20\n20\n1\n${text}\n${extra}`;
  it('TOLERANCE z innych programów', () => {
    const one = (text: string, extra = '') => readDxf(file(tol(text, extra)));
    const get = (text: string) => { const [e] = one(text).entities as LeaderEnt[]; expect(e!.look).toBe('frame'); near(e!.at, v(10, 20)); return e!.frame!.rows; };
    expect(get('{\\Fgdt;j}%%v{\\Fgdt;n}0.1{\\Fgdt;m}%%v%%vA%%vB{\\Fgdt;m}%%vC')).toEqual([row('position', 'Ø0.1Ⓜ', 'A', 'BⓂ', 'C')]);
    expect(get('{\\Fgdt;b}%%v0.05%%vA%%v%%v')).toEqual([row('square', '0.05', 'A')]);
    expect(get('{\\Fgdt;r}%%v{\\Fgdt;n}S1_tol')).toEqual([row('coaxial', 'ØS1_tol')]);
    expect(get('{\\Fgdt;j}%%v{\\Fgdt;n}1.2%%v%%v%%v%%v^J{\\Fgdt;j}%%v{\\Fgdt;n}3.4%%v%%v%%v%%v')).toEqual([row('position', 'Ø1.2'), row('position', 'Ø3.4')]);
    // Druga tolerancja w wierszu ma własną komórkę przed bazami.
    expect(get('{\\Fgdt;r}%%v1%%v2%%v%%v%%v')).toEqual([row('coaxial', '1', '2')]);
    for (const [c, kind] of Object.entries({ a: 'angle', b: 'square', c: 'flat', d: 'surface', e: 'round', f: 'parallel', g: 'cylinder', h: 'runout', i: 'symmetry', j: 'position', k: 'line', r: 'coaxial', t: 'total', u: 'straight' })) expect([c, get(`{\\Fgdt;${c}}%%v0.1%%v%%v%%v%%v`)[0]!.kind]).toEqual([c, kind]);
    // Dopisek pod ramką i zapis bez symbolu nie giną.
    const extra = one('{\\Fgdt;r}%%v1%%v%%v%%v%%v^J10').entities;
    expect(extra.map((e) => e.type)).toEqual(['leader', 'text']); expect(extra[1]).toMatchObject({ text: '10' });
    expect(one('A').entities).toMatchObject([{ type: 'text', text: 'A' }]);
    expect(one('{\\Fgdt;c}%%v0.1%%v%%v%%v%%v').notes.join()).not.toContain('TOLERANCE');
    // Obrócona ramka wraca jako linie i teksty, bo ramka w programie jest zawsze pozioma.
    const turned = one('{\\Fgdt;c}%%v0.1%%v%%v%%v%%v', '11\n0\n21\n1\n').entities;
    expect(turned.length).toBeGreaterThan(4); expect(turned.some((e) => e.type === 'leader')).toBe(false);
    expect(turned.filter((e) => e.type === 'text')).toMatchObject([{ text: '0.1', rot: UP }]);
  });
});
