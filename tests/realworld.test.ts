import { leaderShape } from '../src/document/leader';
import { textBox } from '../src/document/strokeFont';
import type { LeaderEnt } from '../src/document/types';
import { describe, expect, it } from 'vitest';
import { Drawing } from '../src/document/document';
import { layoutFrame, viewportContext, viewportsOf } from '../src/document/layout';
import { type DimEnt, type Entity, MODEL } from '../src/document/types';
import { transform } from '../src/document/entity';
import { scaling } from '../src/geometry/mat';
import { type Vec, v } from '../src/geometry/vec';
import { type DxfResult, readDxf } from '../src/io/dxfRead';
import { writeDxf } from '../src/io/dxfWrite';
import { type Style, display } from '../src/render/display';

/** Małe pliki DXF odtwarzające konstrukcje, na których wykładał się import prawdziwych rysunków. */
type Tag = readonly [number, string | number];
const rec = (type: string, ...tags: Tag[]): Tag[] => [[0, type], ...tags];
const pt = (code: number, x: number, y: number): Tag[] => [[code, x], [code + 10, y], [code + 20, 0]];
const section = (name: string, body: Tag[]): Tag[] => [[0, 'SECTION'], [2, name], ...body, [0, 'ENDSEC']];
interface Parts { header?: Tag[]; tables?: Tag[]; blocks?: Tag[]; entities?: Tag[]; objects?: Tag[] }
const file = (p: Parts): string => [
  ...section('HEADER', [[9, '$ACADVER'], [1, 'AC1021'], ...(p.header ?? [])]), ...section('TABLES', p.tables ?? []), ...section('BLOCKS', p.blocks ?? []),
  ...section('ENTITIES', p.entities ?? []), ...section('OBJECTS', p.objects ?? []), [0, 'EOF'] as Tag,
].map(([c, x]) => `${c}\n${x}`).join('\n');
const block = (name: string, ...body: Tag[]): Tag[] => [...rec('BLOCK', [2, name], [70, 0], ...pt(10, 0, 0)), ...body, [0, 'ENDBLK']];
const line = (x1: number, y1: number, x2: number, y2: number, ...more: Tag[]) => rec('LINE', [8, '0'], ...pt(10, x1, y1), ...pt(11, x2, y2), ...more);

const load = (p: Parts): { d: Drawing; data: DxfResult; all: Entity[] } => {
  const data = readDxf(file(p));
  const d = new Drawing();
  d.load(data);
  return { d, data, all: [...d.entities.values()] };
};
const again = (d: Drawing): Drawing => { const n = new Drawing(); n.load(readDxf(writeDxf(d))); return n; };
const of = <T extends Entity['type']>(list: Iterable<Entity>, t: T) => [...list].filter((e): e is Extract<Entity, { type: T }> => e.type === t);
/** Długości narysowanych kresek obiektu. */
const strokes = (d: Drawing, e: Entity, ctx = d.contextOf(MODEL)): number[] => {
  const out: number[] = [];
  display(e, ctx, { px: 1e-3, exact: true }, { line: (ax, ay, bx, by, _: Style) => out.push(Math.hypot(ax - bx, ay - by)), fill: () => {} });
  return out;
};

describe('bloki', () => {
  it('daleki punkt wstawienia i pusty blok nie psują obrysu rysunku', () => {
    const { d } = load({
      blocks: [...block('DALEKO', ...line(1e6, 1e6, 1e6 + 10, 1e6 + 5)), ...block('PUSTY')],
      entities: [...rec('INSERT', [8, '0'], [2, 'DALEKO'], ...pt(10, -1e6, -1e6)), ...rec('INSERT', [8, '0'], [2, 'PUSTY'], ...pt(10, 9999, 9999))],
    });
    expect(d.extents()).toEqual({ minX: 0, minY: 0, maxX: 10, maxY: 5 });
  });
  it('niewidoczne obiekty i ukryte atrybuty znikają, a brakujący blok daje komunikat', () => {
    const { all, data } = load({
      blocks: block('B', ...line(0, 0, 1, 0), ...line(5, 5, 6, 6, [60, 1])),
      entities: [...rec('INSERT', [8, '0'], [2, 'B'], ...pt(10, 0, 0)), ...rec('ATTRIB', [8, '0'], ...pt(10, 0, 0), [40, 1], [1, 'tajne'], [70, 1]), ...rec('ATTRIB', [8, '0'], ...pt(10, 0, 0), [40, 1], [1, 'jawne'], [70, 0]), ...rec('INSERT', [8, '0'], [2, 'NIE_MA'], ...pt(10, 0, 0))],
    });
    expect(all.map((e) => e.type)).toEqual(['insert', 'text']);
    expect(data.blocks[0]!.entities).toHaveLength(1);
    expect(data.notes.join()).toContain('NIE_MA');
  });
  it('tabela rysuje się ze swojego bloku, a blok anonimowy zapisuje się poprawnie', () => {
    const { d, all } = load({ blocks: block('*T1', ...line(0, 0, 30, 0)), entities: rec('ACAD_TABLE', [8, '0'], [2, '*T1'], ...pt(10, 100, 50), ...pt(11, 1, 0)) });
    expect(all[0]).toMatchObject({ type: 'insert', block: '*T1', p: { x: 100, y: 50 } });
    expect(writeDxf(d)).toMatch(/\r\n2\r\n\*T1\r\n70\r\n1\r\n/);
  });
  it('nazwy ze znakami, których AutoCAD nie przyjmuje, zapisują się bezpiecznie i spójnie', () => {
    const { d } = load({ entities: rec('LINE', [8, 'Co? <to>'], ...pt(10, 0, 0), ...pt(11, 1, 1)) });
    const text = writeDxf(d);
    expect(text).not.toContain('Co?');
    expect(text.split('Co_ _to_')).toHaveLength(3);
  });
});

describe('teksty', () => {
  const mtext = (raw: string, ...more: Tag[]) => of(load({ entities: rec('MTEXT', [8, '0'], ...pt(10, 0, 0), [40, 10], [71, 1], [1, raw], ...more) }).all, 'text')[0]!;
  it('zawija akapity do szerokości ramki', () => {
    const t = mtext('{\\fArial|b0;jeden dwa trzy cztery}\\Pkoniec', [41, 110]);
    expect(t.text).toBe('jeden dwa\ntrzy cztery\nkoniec');
    expect(mtext('jeden dwa trzy cztery', [41, 0]).text).toBe('jeden dwa trzy cztery');
  });
  it('czyta wysokość z formatowania i ułamki', () => {
    expect(mtext('{\\H0.5x;mniejszy}').h).toBe(5);
    expect(mtext('\\H25;większy').h).toBe(25);
    expect(mtext('6\'-10{\\H0.7x;\\S1/2;}"').text).toBe('6\'-10 1/2"');
  });
  it('kierunek: wygrywa późniejszy kod, a obiekt osadzony się nie liczy', () => {
    expect(mtext('a', [50, 90]).rot).toBeCloseTo(Math.PI / 2);
    expect(mtext('a', [50, 90], ...pt(11, 1, 0)).rot).toBe(0);
    expect(mtext('a', [101, 'Embedded Object'], ...pt(11, 2613, 5529)).rot).toBe(0);
  });
  it('szerokość liter ze stylu i z obiektu wraca po zapisie', () => {
    const { d } = load({ tables: rec('STYLE', [2, 'WASKI'], [41, 0.7], [3, 'romans.shx']), entities: [...rec('TEXT', [8, '0'], ...pt(10, 0, 0), [40, 1], [1, 'a'], [7, 'WASKI']), ...rec('TEXT', [8, '0'], ...pt(10, 0, 0), [40, 1], [1, 'b'], [41, 1.5])] });
    for (const x of [d, again(d)]) expect(of(x.entities.values(), 'text').map((t) => t.width)).toEqual([0.7, 1.5]);
  });
});

describe('wymiary', () => {
  const style = (name: string, ...more: Tag[]) => rec('DIMSTYLE', [2, name], ...more);
  const dim = (st: string, blockName: string, ...more: Tag[]) => rec('DIMENSION', [8, '0'], [2, blockName], ...pt(10, 0, 5), [70, 32], [3, st], ...pt(13, 0, 0), ...pt(14, 126, 0), [50, 0], ...more);
  const label = (name: string, text: string) => block(name, ...rec('MTEXT', [8, '0'], ...pt(10, 0, 0), [40, 1], [1, text]));
  it('zostawia zapis z pliku, gdy różni się od naszego, a zwykły przelicza sam', () => {
    const { all, data } = load({ tables: style('S', [40, 1], [140, 2], [271, 2]), blocks: [...label('*D1', '10\'-6"'), ...label('*D2', '126,00')], entities: [...dim('S', '*D1'), ...dim('S', '*D2')] });
    expect(of(all, 'dim').map((e) => e.text)).toEqual(['10\'-6"', undefined]);
    expect(data.notes.join()).toContain('Przy wymiarach (1)');
  });
  it('każdy wymiar ma wielkość ze swojego stylu, nadpisania i mnożnik długości', () => {
    const { d, data } = load({
      tables: [...style('A', [40, 50], [140, 3], [41, 2]), ...style('B', [40, 100], [140, 3], [144, 0.5])],
      entities: [...dim('A', ''), ...dim('B', ''), ...dim('A', '', [1001, 'ACAD'], [1000, 'DSTYLE'], [1002, '{'], [1070, 140], [1040, 6], [1002, '}'])],
    });
    expect(data.settings).toMatchObject({ annoScale: 50, dimText: 3, dimArrow: 2 });
    const pick = (x: Drawing) => of(x.entities.values(), 'dim').map((e: DimEnt) => [e.size, e.factor]);
    expect(pick(d)).toEqual([[undefined, undefined], [2, 0.5], [2, undefined]]);
    expect(pick(again(d))).toEqual(pick(d));
  });
  it('pole pominięte w stylu ma wartość domyślną AutoCAD-a, nie naszą', () => {
    expect(load({ tables: style('S'), entities: dim('S', '') }).data.settings.dimText).toBe(0.18);
  });
  it('wymiar współrzędnej bez grafiki rysuje linię i liczbę', () => {
    const { all } = load({ tables: style('S', [140, 2], [271, 1]), entities: rec('DIMENSION', [8, '0'], ...pt(10, 100, 0), [70, 6 + 64], [3, 'S'], ...pt(13, 130, 20), ...pt(14, 130, 50)) });
    expect(all.map((e) => e.type)).toEqual(['polyline', 'text']);
    expect(all[1]).toMatchObject({ text: '30' });
  });
});

describe('kreskowanie i typy linii', () => {
  const square: Tag[] = [[91, 1], [92, 2], [72, 0], [73, 1], [93, 4], [10, 0], [20, 0], [10, 100], [20, 0], [10, 100], [20, 100], [10, 0], [20, 100], [97, 0]];
  it('nieznany wzór bierze definicję z pliku i zachowuje ją w zapisie', () => {
    // Linie pod kątem 30° co 20 jednostek, zapisane w skali 2 i obrocie 10°.
    const n = (30 * Math.PI) / 180;
    const { d, data, all } = load({ entities: rec('HATCH', [8, '0'], ...pt(10, 0, 0), [2, 'MOJ_WZOR'], [70, 0], ...square, [52, 10], [41, 2], [78, 1], [53, 30], [43, 0], [44, 0], [45, -Math.sin(n) * 20], [46, Math.cos(n) * 20], [79, 2], [49, 10], [49, -5]) });
    expect(data.notes).toEqual([]);
    const [h] = of(all, 'hatch');
    expect(h!.lines![0]).toMatchObject({ dashes: [5, -2.5] });
    expect(h!.lines![0]!.dy).toBeCloseTo(10);
    expect(h!.lines![0]!.angle).toBeCloseTo((20 * Math.PI) / 180);
    const total = (x: Drawing, e: Entity) => strokes(x, e).reduce((a, b) => a + b, 0);
    // Kreska zajmuje 2/3 wzoru, a linie leżą co 20: pole 10 000 daje ok. 333 jednostki.
    expect(total(d, h!)).toBeGreaterThan(300);
    expect(total(d, h!)).toBeLessThan(370);
    const back = again(d);
    expect(total(back, [...back.entities.values()][0]!)).toBeCloseTo(total(d, h!), 3);
  });
  it('typ linii z pliku ma swoje kreski, skalę ogólną i skalę obiektu', () => {
    const { d, all } = load({
      header: [[9, '$LTSCALE'], [40, 10]], tables: rec('LTYPE', [2, 'DASHED'], [70, 0], [3, '__ __'], [73, 2], [40, 0.75], [49, 0.5], [74, 0], [49, -0.25], [74, 0]),
      entities: [...line(0, 0, 100, 0, [6, 'DASHED']), ...line(0, 5, 100, 5, [6, 'DASHED'], [48, 2])],
    });
    const middle = (x: Drawing) => [...x.entities.values()].map((e) => strokes(x, e)[1]);
    expect(middle(d)).toEqual([5, 10]);
    expect(all[1]).toMatchObject({ ltScale: 2 });
    middle(again(d)).forEach((n, i) => expect(n).toBeCloseTo([5, 10][i]!));
  });
});

describe('arkusze', () => {
  const window = (...more: Tag[]) => rec('VIEWPORT', [67, 1], [8, 'V'], ...more);
  const view = (x: number, w: number, h: number, cx: number, height: number, id: number, status: number, flags = 32768) =>
    window(...pt(10, x, 100), [40, w], [41, h], [68, status], [69, id], [12, cx], [22, 0], [16, 0], [26, 0], [36, 1], ...pt(17, 0, 0), [45, height], [51, 0], [90, flags]);
  const sheet = (size: Tag[], limits: Tag[]) => ({
    tables: rec('BLOCK_RECORD', [5, 'A1'], [2, '*Paper_Space']),
    objects: rec('LAYOUT', [100, 'AcDbPlotSettings'], [1, ''], ...size, [100, 'AcDbLayout'], [1, 'Plan'], [71, 1], ...limits, [330, 'A1']),
  });
  const a4: Tag[] = [[40, 5], [41, 10], [42, 5], [43, 10], [44, 210], [45, 297], [72, 1], [73, 1]];
  const limits: Tag[] = [[10, -10], [20, -5], [11, 287], [21, 205]];
  it('nieotwarty arkusz ma okna o numerze 0: pierwsze to kartka, reszta to rzuty', () => {
    const { d } = load({ ...sheet(a4, limits), entities: [...line(0, 0, 1, 1), ...view(140, 300, 220, 140, 220, 0, 0), ...view(60, 100, 80, 500, 4000, 0, 0), ...view(200, 50, 50, 500, 100, 0, 0), ...view(250, 20, 20, 0, 20, 0, 0, 0x20000)] });
    const [l] = d.layoutList;
    expect(viewportsOf(d, l!.id).map((e) => e.scale)).toEqual([50, 2]);
    expect(l).toMatchObject({ name: 'Plan', width: 297, height: 210 });
    // Granice arkusza mówią, że róg kartki leży w (-10, -5).
    expect(viewportsOf(d, l!.id)[0]!.p).toEqual({ x: 70, y: 105 });
  });
  it('na otwartym arkuszu kartką jest okno nr 1, a okno ze statusem 0 jest wyłączone', () => {
    const { d } = load({ ...sheet(a4, limits), entities: [...view(140, 300, 220, 140, 220, 1, 1), ...view(60, 100, 80, 500, 4000, 2, 2), ...view(200, 50, 50, 500, 100, 3, 0)] });
    expect(viewportsOf(d, d.layoutList[0]!.id).map((e) => e.scale)).toEqual([50]);
  });
  it('rysunek, który mimo marginesów zaczyna się w rogu kartki, zostaje na niej', () => {
    const { d } = load({ ...sheet(a4, limits), entities: [...view(140, 300, 220, 140, 220, 1, 1), ...line(0, 0, 297, 210, [67, 1])] });
    expect(of(d.entitiesOf(d.layoutList[0]!.id).values(), 'line')[0]!.a).toEqual({ x: 0, y: 0 });
  });
  it('starszy plik bez opisu arkusza bierze kartkę z granic papieru, a widok z danych MVIEW', () => {
    const mview = (height: number, cx: number): Tag[] => [[1001, 'ACAD'], [1000, 'MVIEW'], [1002, '{'], [1070, 16], [1010, 0], [1020, 0], [1030, 0], [1010, 0], [1020, 0], [1030, 1], [1040, 0], [1040, height], [1040, cx], [1040, 7], [1040, 50], [1002, '{'], [1003, 'MEBLE'], [1002, '}'], [1002, '}']];
    const { d } = load({
      header: [[9, '$PLIMMIN'], [10, 0], [20, 0], [9, '$PLIMMAX'], [10, 420], [20, 297]],
      entities: [...window(...pt(10, 210, 148), [40, 500], [41, 300], [68, 1], [69, 1], ...mview(300, 210)), ...window(...pt(10, 100, 100), [40, 100], [41, 80], [68, 2], [69, 2], ...mview(1600, 33))],
    });
    const [l] = d.layoutList;
    expect(l).toMatchObject({ width: 420, height: 297 });
    expect(viewportsOf(d, l!.id)).toEqual([expect.objectContaining({ scale: 20, center: { x: 33, y: 7 }, hidden: ['MEBLE'] })]);
    expect(layoutFrame(d, l!)).toEqual([]);
  });
  it('cale: skala rzutu, tekst wymiarowy i kreski liczą się z cala, i wracają po zapisie', () => {
    const { d, data } = load({
      ...sheet([[44, 279.4], [45, 215.9], [72, 0], [73, 0]], [[10, 0], [20, 0], [11, 11], [21, 8.5]]), header: [[9, '$INSUNITS'], [70, 1]],
      tables: [...rec('BLOCK_RECORD', [5, 'A1'], [2, '*Paper_Space']), ...rec('DIMSTYLE', [2, 'S'], [40, 48], [140, 0.125]), ...rec('LTYPE', [2, 'KRESKI'], [49, 0.5], [49, -0.25])],
      entities: [...line(0, 0, 480, 0, [6, 'KRESKI']), ...rec('DIMENSION', [8, '0'], ...pt(10, 0, 5), [70, 32], [3, 'S'], ...pt(13, 0, 0), ...pt(14, 126, 0)), ...view(5, 10, 8, 0, 11, 1, 1), ...window(...pt(10, 5, 4), [40, 8], [41, 6], [68, 2], [69, 2], [12, 0], [22, 0], ...pt(17, 0, 0), [45, 288], [90, 0])],
    });
    expect(data.settings).toMatchObject({ units: 'in', annoScale: 48, dimText: 3.175 });
    for (const x of [d, again(d)]) {
      expect(x.modelSettings).toMatchObject({ units: 'in', annoScale: 48 });
      expect(x.modelSettings.dimText).toBeCloseTo(3.175);
      const [vp] = viewportsOf(x, x.layoutList[0]!.id);
      expect(vp!.scale).toBeCloseTo(48);
      // Kreska 0,5 cala na papierze to w skali 1:48 24 cale w modelu.
      expect(strokes(x, of(x.entities.values(), 'line')[0]!, viewportContext(x, vp!))[1]).toBeCloseTo(24);
    }
  });
});

describe('polilinie z szerokością', () => {
  const area = (d: Drawing, e: Entity): number => {
    let sum = 0;
    display(e, d.contextOf(MODEL), { px: 1e-3, exact: true }, { line: () => {}, fill: (c, idx) => { for (let i = 0; i < idx.length; i += 3) { const [a, b, q] = [0, 1, 2].map((k) => ({ x: c[idx[i + k]! * 2]!, y: c[idx[i + k]! * 2 + 1]! })) as [Vec, Vec, Vec]; sum += Math.abs((b.x - a.x) * (q.y - a.y) - (b.y - a.y) * (q.x - a.x)) / 2; } } });
    return sum;
  };
  it('stała szerokość, strzałka ze zwężeniem i łuk wypełniają właściwe pole, także po zapisie i skalowaniu', () => {
    const { d } = load({
      entities: [
        ...rec('LWPOLYLINE', [8, '0'], [90, 2], [70, 0], [43, 5], [10, 0], [20, 0], [10, 100], [20, 0]),
        ...rec('LWPOLYLINE', [8, '0'], [90, 2], [70, 0], [10, 0], [20, 50], [40, 12], [41, 0], [10, 30], [20, 50]),
        ...rec('POLYLINE', [8, '0'], [70, 0], [40, 2], [41, 2]), ...rec('VERTEX', [8, '0'], ...pt(10, 0, 100), [42, 1]), ...rec('VERTEX', [8, '0'], ...pt(10, 20, 100)), ...rec('SEQEND'),
      ],
    });
    const want = [500, 180, Math.PI * 10 * 2];
    for (const x of [d, again(d)]) [...x.entities.values()].forEach((e, i) => expect(area(x, e) / want[i]!).toBeCloseTo(1, 3));
    const [bar] = [...d.entities.values()];
    expect(d.boxOf(bar!.id)).toMatchObject({ minY: -2.5, maxY: 2.5 });
    expect(area(d, transform(bar!, scaling(2)))).toBeCloseTo(2000);
  });
  it('narożnik szerokiej ramki nie ma szczeliny', () => {
    const { d, all } = load({ entities: rec('LWPOLYLINE', [8, '0'], [90, 4], [70, 1], [43, 2], [10, 0], [20, 0], [10, 10], [20, 0], [10, 10], [20, 10], [10, 0], [20, 10]) });
    // Na zewnątrz kwadrat od -1 do 11, w środku otwór od 1 do 9.
    expect(area(d, all[0]!)).toBeCloseTo(12 * 12 - 8 * 8);
  });
});

describe('pozostałe obiekty', () => {
  it('linie konstrukcyjne przycinają się do obrysu reszty', () => {
    const { d, all, data } = load({ entities: [...line(0, 0, 100, 100), ...rec('XLINE', [8, '0'], ...pt(10, 50, 50), ...pt(11, 1, 0)), ...rec('RAY', [8, '0'], ...pt(10, 50, 50), ...pt(11, 0, 1))] });
    expect(all.slice(1)).toMatchObject([{ a: { x: -5, y: 50 }, b: { x: 105, y: 50 } }, { a: { x: 50, y: 50 }, b: { x: 50, y: 105 } }]);
    expect(d.extents()!.maxX).toBe(105);
    expect(data.notes.join()).toContain('XLINE');
  });
  it('multilinia: elementy odsunięte wzdłuż dwusiecznych', () => {
    const vertex = (x: number, y: number, mx: number, my: number, off: number): Tag[] => [...pt(11, x, y), ...pt(12, 1, 0), ...pt(13, mx, my), [74, 2], [41, 0], [41, 0], [75, 0], [74, 2], [41, off], [41, 0], [75, 0]];
    const { all } = load({ entities: rec('MLINE', [8, '0'], [71, 1], [72, 2], [73, 2], ...vertex(0, 0, 0, 1, -20), ...vertex(100, 0, 0, 1, -20)) });
    expect(of(all, 'polyline').map((p) => p.pts)).toEqual([[v(0, 0), v(100, 0)], [v(0, -20), v(100, -20)]]);
  });
  const mleader = (...line: Tag[]) => load({ entities: rec('MULTILEADER', [8, '0'], [300, 'CONTEXT_DATA{'], [40, 1], ...pt(10, 0, 0), [41, 2], [140, 3], [290, 1], [304, 'Uwaga \\P2'], ...pt(12, 40, 10), ...pt(13, 1, 0), [170, 1], [171, 3], [302, 'LEADER{'], ...pt(10, 50, 9), ...pt(11, -1, 0), [40, 5], [304, 'LEADER_LINE{'], ...line, [91, 0], [305, '}'], [303, '}'], [301, '}'], [340, 'D8']) });
  it('odnośnik wielokrotny staje się odnośnikiem, a tekst zostaje na swoim miejscu', () => {
    const { all, data } = mleader(...pt(10, 90, 0));
    expect(all.map((e) => e.type)).toEqual(['leader']);
    expect(all[0]).toMatchObject({ tips: [v(90, 0)], text: 'Uwaga \n2' });
    const { text } = leaderShape(all[0] as LeaderEnt, data.settings);
    expect(text!.h).toBeCloseTo(2, 3);
    expect(Math.max(...textBox(text!).map((p) => p.x))).toBeCloseTo(40, 3);
  });
  it('odnośnik wielokrotny z łamaną linią: linia z grotem i tekst po właściwej stronie', () => {
    const { all } = mleader(...pt(10, 90, 0), ...pt(10, 70, 0));
    expect(all.map((e) => e.type)).toEqual(['polyline', 'hatch', 'text']);
    expect(all[0]).toMatchObject({ pts: [v(90, 0), v(70, 0), v(50, 9), v(45, 9)] });
    expect(all[2]).toMatchObject({ text: 'Uwaga \n2', ha: 'right', p: { x: 40, y: 10 }, h: 2 });
  });
  it('siatka i bryła ze ścian rysują krawędzie, wspólne tylko raz', () => {
    const vertex = (x: number, y: number, ...more: Tag[]) => rec('VERTEX', [8, '0'], ...pt(10, x, y), ...more);
    const grid = [...rec('POLYLINE', [8, '0'], [70, 16], [71, 2], [72, 2]), ...[[0, 0], [0, 9], [9, 0], [9, 9]].flatMap(([x, y]) => vertex(x!, y!, [70, 64])), ...rec('SEQEND')];
    const faces = [...rec('POLYLINE', [8, '0'], [70, 64]), ...[[0, 0], [5, 0], [5, 5], [0, 5]].flatMap(([x, y]) => vertex(x!, y!, [70, 192])), ...vertex(0, 0, [70, 128], [71, 1], [72, 2], [73, 3]), ...vertex(0, 0, [70, 128], [71, 1], [72, 3], [73, -4]), ...rec('SEQEND')];
    const { all, data } = load({ entities: [...grid, ...faces] });
    expect(of(all, 'polyline')).toHaveLength(4);
    // Dwa trójkąty: pięć krawędzi, z czego jedna ukryta.
    expect(of(all, 'line')).toHaveLength(4);
    expect(data.notes).toEqual([]);
  });
  it('obiekty w innych płaszczyznach widać z góry', () => {
    const circle = (nx: number, ny: number, nz: number) => rec('CIRCLE', [8, '0'], ...pt(10, 30, 0), [40, 5], [210, nx], [220, ny], [230, nz]);
    const { d, all } = load({ entities: [...circle(0, 0, -1), ...circle(0, 0.6, 0.8), ...circle(1, 0, 0)] });
    expect(all[0]).toMatchObject({ type: 'circle', c: { x: -30, y: 0 }, r: 5 });
    // Pochylony o 53° okrąg spłaszcza się do elipsy, a ustawiony na sztorc do kreski.
    expect(all[1]).toMatchObject({ type: 'ellipse' });
    expect((all[1] as Extract<Entity, { type: 'ellipse' }>).ratio).toBeCloseTo(0.8);
    const b = d.boxOf(all[2]!.id)!;
    expect(b.maxX - b.minX).toBeCloseTo(0);
    expect(b.maxY - b.minY).toBeCloseTo(10, 1);
  });
});
