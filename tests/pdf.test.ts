import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadPdfLib } from '../scripts/pdfjs';
import { COMMANDS } from '../src/commands';
import { holdUnderlay } from '../src/commands/underlay';
import { Drawing } from '../src/document/document';
import { boundsOf } from '../src/document/entity';
import { sampleDrawing } from '../src/document/sample';
import { type CircleEnt, type Draft, type Entity, type HatchEnt, type ImageEnt, type InsertEnt, type LineEnt, MODEL, type Picture, type PolylineEnt, type TextEnt } from '../src/document/types';
import { UNDERLAY_LAYER, grayed, scaleInText } from '../src/document/underlay';
import { distanceTo, pathCurves } from '../src/geometry/curves';
import { v } from '../src/geometry/vec';
import { CommandManager, Selection } from '../src/interaction/command';
import { distanceToEntity, pickAt, pickBox } from '../src/interaction/pick';
import { findSnap } from '../src/interaction/snap';
import { View } from '../src/interaction/view';
import { readDxf } from '../src/io/dxfRead';
import { writeDxf } from '../src/io/dxfWrite';
import { parse, save } from '../src/io/native';
import { type PdfDrawing, type PdfLib, openPdf, readPage } from '../src/io/pdfRead';
import { layoutPage, writePdf } from '../src/io/plot';
import { type PdfSource, form, makePdf, raw } from './pdfFile';

const MM = 25.4 / 72;
let lib: PdfLib;
beforeAll(async () => { lib = await loadPdfLib(); }, 30000);

async function read(s: PdfSource | string | Uint8Array, page = 1): Promise<PdfDrawing> {
  const data = s instanceof Uint8Array ? s : makePdf(typeof s === 'string' ? { content: s } : s);
  const file = await openPdf(lib, data);
  try { return await readPage(lib, file, page); } finally { await file.close(); }
}
const only = async <T extends Draft>(s: PdfSource | string): Promise<T> => { const { drafts } = await read(s); expect(drafts).toHaveLength(1); return drafts[0] as T; };
const near = (p: { x: number; y: number }, x: number, y: number, digits = 3) => { expect(p.x).toBeCloseTo(x, digits); expect(p.y).toBeCloseTo(y, digits); };

describe('PDF: linie', () => {
  it('odcinek ma współrzędne w milimetrach papieru, grubość i kolor', async () => {
    const e = await only<LineEnt>('1 0 0 RG 1.417 w 72 144 m 360 144 l S');
    expect(e.type).toBe('line');
    near(e.a, 25.4, 50.8); near(e.b, 127, 50.8);
    expect([e.color, e.weight]).toEqual(['#ff0000', 0.5]);
  });

  it('strona zna swój rozmiar razem z obrotem, przycięciem i jednostką', async () => {
    expect(await read('')).toMatchObject({ w: 254, h: 254, drafts: [] });
    const turned = await read({ content: '0 0 m 72 0 l S', media: [0, 0, 720, 360], rotate: 90 });
    expect([turned.w, turned.h]).toEqual([127, 254]);
    const l = turned.drafts[0] as LineEnt;
    near(l.a, 0, 254); near(l.b, 0, 228.6);
    const cropped = await read({ content: '100 100 m 172 100 l S', crop: [100, 100, 460, 460], userUnit: 2 });
    expect([cropped.w, cropped.h]).toEqual([254, 254]);
    near((cropped.drafts[0] as LineEnt).b, 50.8, 0);
  });

  it('łamana, prostokąt i ścieżka z kilku kawałków', async () => {
    const { drafts } = await read('10 10 m 20 10 l 20 30 l S 100 100 50 20 re S 0 0 m 5 5 l 200 200 m 210 200 l S');
    expect(drafts.map((d) => d.type)).toEqual(['polyline', 'polyline', 'line', 'line']);
    expect((drafts[0] as PolylineEnt).closed).toBe(false);
    const r = drafts[1] as PolylineEnt;
    expect([r.closed, r.pts.length]).toEqual([true, 4]);
  });

  it('okrąg i łuk z krzywych Béziera wracają jako okrąg i łuk', async () => {
    const k = 0.5522847498 * 50;
    const [near4, far4] = [100 - k, 100 + k];
    const upper = `150 100 m 150 ${far4} ${far4} 150 100 150 c ${near4} 150 50 ${far4} 50 100 c`;
    const c = await only<CircleEnt>(`${upper} 50 ${near4} ${near4} 50 100 50 c ${far4} 50 150 ${near4} 150 100 c h S`);
    expect(c.type).toBe('circle');
    near(c.c, 100 * MM, 100 * MM); expect(c.r).toBeCloseTo(50 * MM, 2);
    const half = await only<Draft>(`${upper} S`);
    expect(half.type).toBe('arc');
    if (half.type === 'arc') { near(half.c, 100 * MM, 100 * MM, 2); expect(half.a0).toBeCloseTo(0, 2); expect(half.a1).toBeCloseTo(Math.PI, 2); }
  });

  it('dowolna krzywa odbiega od oryginału najwyżej o setne milimetra i nie jest pocięta na setki odcinków', async () => {
    const [a, b, c, d] = [[10, 10], [200, 400], [400, -300], [600, 200]].map(([x, y]) => v(x! * MM, y! * MM)) as [ReturnType<typeof v>, ReturnType<typeof v>, ReturnType<typeof v>, ReturnType<typeof v>];
    const e = await only<PolylineEnt>('10 10 m 200 400 400 -300 600 200 c S');
    const curves = pathCurves({ pts: e.pts, closed: false });
    for (let i = 0; i <= 50; i++) {
      const [t, s] = [i / 50, 1 - i / 50];
      const p = v(s ** 3 * a.x + 3 * s * s * t * b.x + 3 * s * t * t * c.x + t ** 3 * d.x, s ** 3 * a.y + 3 * s * s * t * b.y + 3 * s * t * t * c.y + t ** 3 * d.y);
      if (p.y < 0) continue; // poza kartką
      expect(Math.min(...curves.map((q) => distanceTo(q, p)))).toBeLessThan(0.03);
    }
    expect(e.pts.length).toBeLessThan(60);
  });

  it('przekształcenia składają się, także w obiekcie formularza', async () => {
    const e = await only<LineEnt>({ content: 'q 2 0 0 2 10 10 cm /X Do Q', resources: '/XObject << /X 10 0 R >>', objects: [form('1 w 0 0 m 10 0 l S', '/BBox [0 0 100 100] /Matrix [0 1 -1 0 50 0]')] });
    near(e.a, 110 * MM, 10 * MM); near(e.b, 110 * MM, 30 * MM);
    expect(e.weight).toBe(0.7);
  });

  it('linie kreskowe dostają rodzaj linii', async () => {
    const { drafts } = await read('[6 3] 0 d 0 10 m 100 10 l S [20 4 4 4] 0 d 0 20 m 100 20 l S [] 0 d 0 30 m 100 30 l S');
    expect(drafts.map((d) => d.linetype ?? null)).toEqual(['HIDDEN', 'CENTER', null]);
  });

  it('powtórzona linia trafia do rysunku raz', async () => {
    expect((await read('0 0 m 50 50 l S 0 0 m 50 50 l S 50 50 m 0 0 l S')).drafts).toHaveLength(1);
  });
});

describe('PDF: przycięcia i warstwy', () => {
  it('rysunek kończy się na granicy okna, a po nim przycięcie przestaje działać', async () => {
    const { drafts } = await read('q 100 100 200 200 re W n 0 150 m 720 150 l S 0 50 m 720 50 l S Q 0 50 m 720 50 l S');
    expect(drafts).toHaveLength(2);
    const cut = drafts[0] as LineEnt;
    expect([cut.a.x, cut.b.x].sort((a, b) => a - b).map((n) => +(n / MM).toFixed(2))).toEqual([100, 300]);
    expect((drafts[1] as LineEnt).b.x / MM).toBeCloseTo(720, 2);
  });

  it('treść poza kartką znika', async () => {
    expect((await read('800 800 m 900 900 l S')).drafts).toHaveLength(0);
  });

  it('ukryte warstwy PDF są pomijane', async () => {
    const { drafts } = await read({
      content: '/OC /A BDC 0 0 m 10 10 l S EMC /OC /B BDC 0 0 m 20 20 l S EMC', resources: '/Properties << /A 10 0 R /B 11 0 R >>',
      objects: ['<< /Type /OCG /Name (Meble) >>', '<< /Type /OCG /Name (Sciany) >>'], catalog: '/OCProperties << /OCGs [10 0 R 11 0 R] /D << /OFF [10 0 R] /Order [10 0 R 11 0 R] >> >>',
    });
    expect(drafts).toHaveLength(1);
    expect((drafts[0] as LineEnt).b.x).toBeCloseTo(20 * MM);
  });
});

describe('PDF: kształty przycięcia i desenie', () => {
  // Obszar w kształcie litery L: prostokąt 200×200 bez prawej górnej ćwiartki.
  const L = '100 100 m 300 100 l 300 200 l 200 200 l 200 300 l 100 300 l h';
  const pt = (p: { x: number; y: number }) => [Math.round(p.x / MM), Math.round(p.y / MM)];

  it('linia wychodzi z obszaru o dowolnym kształcie dokładnie na jego krawędzi', async () => {
    const { drafts } = await read(`q ${L} W n 0 250 m 720 250 l S 120 120 m 180 180 l S Q`);
    expect(drafts.map((d) => (d as LineEnt)).map((d) => [pt(d.a), pt(d.b)])).toEqual([[[100, 250], [200, 250]], [[120, 120], [180, 180]]]);
  });

  it('pole większe od obszaru przyjmuje jego kształt', async () => {
    const e = await only<HatchEnt>(`q ${L} W n 0 0 0 rg 0 0 720 720 re f Q`);
    expect(e.loops[0]!.pts).toHaveLength(6);
  });

  const pattern = (body: string, step: number, dict = '') => raw(`/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 ${step} ${step}] /XStep ${step} /YStep ${step} /Resources << ${dict} >>`, body);

  it('deseń z linii wypełnia obszar i nie wychodzi poza niego', async () => {
    const { drafts, skipped } = await read({ content: `/Pattern cs /P scn ${L} f`, resources: '/Pattern << /P 10 0 R >>', objects: [pattern('0 10 m 20 10 l S', 20)] });
    expect(skipped).toEqual({});
    const lines = drafts as LineEnt[];
    // 5 rzędów po 10 kafelków na dole i 5 rzędów po 5 u góry.
    expect(lines).toHaveLength(75);
    for (const l of lines) for (const p of [l.a, l.b]) { const [x, y] = pt(p) as [number, number]; expect(x >= 100 && y >= 100 && x <= (y > 200 ? 200 : 300) && y <= 300).toBe(true); }
  });

  it('obraz wklejony jako deseń nie ginie', async () => {
    const r = await read({
      content: '/Pattern cs /P scn 0 0 500 500 re f', resources: '/Pattern << /P 10 0 R >>',
      objects: [pattern('q 300 0 0 300 50 50 cm /I Do Q', 720, '/XObject << /I 11 0 R >>'), raw('/Type /XObject /Subtype /Image /Width 2 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceRGB', 'abcdef')],
    });
    expect(r.images).toHaveLength(1);
    expect(r.images[0]!.m.e).toBeCloseTo(50 * MM);
  });

  it('deseń z milionem kafelków jest pominięty i policzony', async () => {
    const r = await read({ content: '/Pattern cs /P scn 0 0 720 720 re f', resources: '/Pattern << /P 10 0 R >>', objects: [pattern('0 0 m 0.5 0.5 l S', 0.5)] });
    expect(r.drafts).toHaveLength(0);
    expect(r.skipped['desenie']).toBe(1);
  });
});

describe('PDF: wypełnienia', () => {
  it('ciemne pole staje się wypełnieniem, a białe tło strony znika', async () => {
    const { drafts } = await read('1 1 1 rg 0 0 720 720 re f 0 0 0 rg 100 100 m 200 100 l 150 200 l h f');
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ type: 'hatch', pattern: 'SOLID' });
    expect((drafts[0] as HatchEnt).loops[0]!.pts).toHaveLength(3);
  });

  it('białe pole na ciemnym wycina w nim otwór, a większe od niego zakrywa je w całości', async () => {
    const e = await only<HatchEnt>('0 0 720 720 re f 1 1 1 rg 2 2 716 716 re f');
    expect(e.loops).toHaveLength(2);
    const d = new Drawing();
    expect(distanceToEntity({ ...e, id: 1, layer: '0', linetype: null, weight: null, color: null } as Entity, v(127, 127), d, 1)).toBeGreaterThan(1);
    expect((await read('100 100 50 50 re f 1 1 1 rg 0 0 720 720 re f')).drafts).toHaveLength(0);
  });

  it('półprzezroczyste pole zostaje obrysem, żeby nie zasłonić planu pod spodem', async () => {
    const e = await only<PolylineEnt>({ content: '/G gs 0 0.6 0 rg 100 100 200 100 re f', resources: '/ExtGState << /G << /Type /ExtGState /ca 0.4 >> >>' });
    expect([e.type, e.closed, e.pts.length]).toEqual(['polyline', true, 4]);
    expect(e.color).toBe('#009900');
  });

  it('długi, cienki prostokąt to gruba linia', async () => {
    const e = await only<LineEnt>('100 100 300 1.417 re f');
    expect([e.type, e.weight]).toEqual(['line', 0.5]);
    near(e.a, 100 * MM, 100.7085 * MM, 2); near(e.b, 400 * MM, 100.7085 * MM, 2);
  });

  it('pole przecięte granicą okna jest przycięte', async () => {
    const e = await only<HatchEnt>('100 100 100 100 re W n 0 0 0 rg 50 50 100 100 re f');
    const b = boundsOf({ ...e, id: 1, layer: '0', color: null, linetype: null, weight: null } as Entity, new Drawing());
    expect([b.minX, b.minY, b.maxX, b.maxY].map((n) => +(n / MM).toFixed(2))).toEqual([100, 100, 150, 150]);
  });
});

describe('PDF: teksty', () => {
  const text = async (content: string) => (await read(content)).drafts as TextEnt[];

  it('tekst ma treść, położenie, wysokość wielkich liter i obrót', async () => {
    const [t] = await text('BT /F1 20 Tf 1 0 0 1 100 200 Tm (Kuchnia 12,5) Tj ET');
    expect(t).toMatchObject({ type: 'text', text: 'Kuchnia 12,5', ha: 'left', va: 'base' });
    near(t!.p, 100 * MM, 200 * MM);
    expect(t!.h / MM).toBeCloseTo(14.4, 0);
    expect(t!.rot).toBeCloseTo(0);
    const [r] = await text('BT /F1 20 Tf 0 1 -1 0 100 200 Tm (A) Tj ET');
    expect(r!.rot).toBeCloseTo(Math.PI / 2);
  });

  it('szerokość napisu zgadza się z PDF, niezależnie od kroju', async () => {
    for (const [font, chars] of [['F1', 0], ['F2', 0.6]] as const) {
      const [t] = await text(`BT /${font} 30 Tf 100 200 Td (HHHHHHHHHH) Tj ET`);
      const b = boundsOf({ ...t!, id: 1 } as Entity, new Drawing());
      // Szerokość dziesięciu liter: Courier ma 600/1000 kroju, Helvetica 722/1000.
      expect((b.maxX - b.minX) / MM / 300).toBeCloseTo(chars || 0.722, 1);
    }
  });

  it('kawałki jednego wiersza łączą się, a odległe zostają osobno', async () => {
    expect((await text('BT /F1 10 Tf 100 200 Td (Po) Tj (koj) Tj ET')).map((t) => t.text)).toEqual(['Pokoj']);
    expect((await text('BT /F1 10 Tf 100 200 Td [(Pokoj) -300 (dzienny)] TJ ET')).map((t) => t.text)).toEqual(['Pokoj dzienny']);
    expect((await text('BT /F1 10 Tf 100 200 Td [(Pokoj) -9000 (24 m2)] TJ 0 -20 Td (Hol) Tj ET')).map((t) => t.text)).toEqual(['Pokoj', '24 m2', 'Hol']);
  });

  it('tekst użyty jako okno na kolorowe pole zostaje tekstem, a nie prostokątem', async () => {
    const { drafts } = await read('q BT 7 Tr /F1 40 Tf 100 200 Td (OKNO) Tj ET 0 0 1 rg 0 0 720 720 re f Q');
    expect(drafts.map((d) => d.type)).toEqual(['text']);
  });

  it('czcionka z własną skalą (Type3) daje zwykłą wysokość pisma', async () => {
    const glyph = raw('', '500 0 0 0 400 700 d1 0 0 400 700 re f');
    const font = '<< /Type /Font /Subtype /Type3 /FontBBox [0 0 50 70] /FontMatrix [1 0 0 1 0 0] /CharProcs << /A 11 0 R >> /Encoding << /Type /Encoding /Differences [65 /A] >> /FirstChar 65 /LastChar 65 /Widths [50] /Resources << >> >>';
    const { drafts } = await read({ content: 'BT /T 0.2 Tf 100 200 Td (AAAA) Tj ET', resources: '/Font << /T 10 0 R >>', objects: [font, glyph] });
    const t = drafts.find((d) => d.type === 'text') as TextEnt;
    expect(t.text).toBe('AAAA');
    expect(t.h / MM).toBeGreaterThan(9); expect(t.h / MM).toBeLessThan(20);
  });

  it('napis w alfabecie, którego nie ma nasza czcionka, jest policzony zamiast ramek', async () => {
    const font = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding << /Type /Encoding /Differences [65 /uni3042 /uni3044] >> >>';
    const r = await read({ content: 'BT /J 20 Tf 100 200 Td (ABAB) Tj ET', resources: '/Font << /J 10 0 R >>', objects: [font] });
    expect(r.drafts).toHaveLength(0);
    expect(r.skipped['teksty w innym alfabecie']).toBe(1);
  });

  it('napis bez opisu znaków jest policzony, a nie gubiony po cichu', async () => {
    const font = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding << /Type /Encoding /Differences [65 /g1 /g2] >> /ToUnicode 11 0 R >>';
    const map = raw('', '/CIDInit /ProcSet findresource begin begincmap 1 begincodespacerange <00> <FF> endcodespacerange 2 beginbfchar <41> <0001> <42> <0002> endbfchar endcmap end');
    const r = await read({ content: 'BT /J 20 Tf 100 200 Td (ABAB) Tj ET', resources: '/Font << /J 10 0 R >>', objects: [font, map] });
    expect(r.drafts).toHaveLength(0);
    expect(r.skipped['teksty bez opisu znaków']).toBe(1);
  });

  it('niewidoczny tekst rozpoznany ze skanu jest pomijany', async () => {
    expect(await text('BT 3 Tr /F1 10 Tf 100 200 Td (OCR) Tj ET')).toHaveLength(0);
  });
});

describe('PDF: obrazy i reszta', () => {
  it('obraz podaje miejsce na kartce', async () => {
    const r = await read({ content: 'q 144 0 0 72 36 36 cm /I Do Q', resources: '/XObject << /I 10 0 R >>', objects: [raw('/Type /XObject /Subtype /Image /Width 2 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceRGB', 'abcdef')] });
    expect(r.drafts).toHaveLength(0);
    expect(r.images).toHaveLength(1);
    const { m } = r.images[0]!;
    [m.a, m.b, m.c, m.d, m.e, m.f].forEach((n, i) => expect(n).toBeCloseTo([50.8, 0, 0, 25.4, 12.7, 12.7][i]!));
  });

  it('uwagi naniesione na rysunek też się wczytują, na swoim miejscu', async () => {
    const e = await only<LineEnt>({
      content: '', annots: '10 0 R', objects: [
        '<< /Type /Annot /Subtype /Stamp /Rect [100 100 200 200] /F 4 /AP << /N 11 0 R >> >>', form('0 50 m 100 50 l S', '/BBox [0 0 100 100]')],
    });
    near(e.a, 100 * MM, 150 * MM); near(e.b, 200 * MM, 150 * MM);
  });

  it('formularz nie psuje stanu strony, nawet gdy ma za dużo znaków końca', async () => {
    const e = await only<LineEnt>({ content: 'q 1 0 0 1 100 0 cm /X Do 0 0 m 10 0 l S Q', resources: '/XObject << /X 10 0 R >>', objects: [form('Q Q')] });
    near(e.a, 100 * MM, 0);
  });

  it('wypełnienie pod maską przezroczystości jest pominięte, bo zakryłoby rysunek', async () => {
    const r = await read({
      content: '/G gs 0 0 0 rg 0 0 720 720 re f', resources: '/ExtGState << /G 10 0 R >>',
      objects: ['<< /Type /ExtGState /SMask << /Type /Mask /S /Luminosity /G 11 0 R >> >>', form('0 g 0 0 10 10 re f', '/BBox [0 0 720 720] /Group << /S /Transparency /CS /DeviceGray >>')],
    });
    expect(r.drafts).toHaveLength(0);
    expect(r.skipped['maski przezroczystości']).toBe(1);
  });

  it('cieniowanie jest pominięte i policzone', async () => {
    const r = await read({ content: '/S sh', resources: '/Shading << /S << /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 100 0] /Function << /FunctionType 2 /Domain [0 1] /C0 [1 0 0] /C1 [0 0 1] /N 1 >> >> >>' });
    expect(r.skipped['cieniowania']).toBe(1);
  });

  it('wybiera właściwą stronę, a zły plik i hasło dają zrozumiały błąd', async () => {
    const two = makePdf({ content: '', pages: ['0 0 m 10 0 l S', '0 0 m 20 0 l S'] });
    expect(((await read(two, 2)).drafts[0] as LineEnt).b.x).toBeCloseTo(20 * MM);
    await expect(openPdf(lib, new TextEncoder().encode('nie pdf'))).rejects.toThrow('PDF');
  });

  it('własny wydruk wraca z tą samą geometrią', async () => {
    const d = new Drawing();
    sampleDrawing(d);
    const o = { paper: 'A3', landscape: true, scale: 1, center: v(78, 0), mono: true, frame: false, title: '', author: '', date: '' };
    const page = layoutPage(d, o);
    const back = await read(await writePdf([page], 'x'));
    expect([Math.round(back.w), Math.round(back.h)]).toEqual([420, 297]);
    const curves = back.drafts.flatMap((e) => (e.type === 'line' ? pathCurves({ pts: [e.a, e.b], closed: false }) : e.type === 'polyline' ? pathCurves(e) : []));
    expect(curves.length).toBeGreaterThan(500);
    // Co dziesiąty odcinek wydruku ma swój odpowiednik.
    for (const l of page.lines.filter((_, i) => i % 10 === 0)) expect(Math.min(...curves.map((c) => distanceTo(c, v((l.x1 + l.x2) / 2, (l.y1 + l.y2) / 2))))).toBeLessThan(0.02);
  });
});

describe('podkład w rysunku', () => {
  let doc: Drawing; let sel: Selection; let cad: CommandManager; let log: string[]; let asked: string[];
  const type = (...rows: string[]) => rows.forEach((r) => cad.submit(r));
  const insert = () => [...doc.entities.values()].find((e): e is InsertEnt => e.type === 'insert')!;
  const drafts: Draft[] = [{ type: 'line', a: v(10, 10), b: v(110, 10) }, { type: 'line', a: v(110, 10), b: v(110, 60) }];
  const base = { name: 'Rzut parteru', w: 420, h: 297, factor: 50, locked: true, calibrate: false };

  beforeEach(() => {
    doc = new Drawing(); sel = new Selection(doc); log = []; asked = [];
    holdUnderlay(null);
    const view = new View();
    view.width = 1000; view.height = 700; view.center = v(210, 148); view.scale = 2;
    cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: (a) => asked.push(a), changed: () => {} }, COMMANDS);
  });

  it('bez pliku komenda prosi interfejs o PDF', () => {
    type('PODKLAD');
    expect(asked).toEqual(['pdf']);
    expect(doc.canUndo).toBe(false);
  });

  it('jest jednym obiektem w skali, na zablokowanej warstwie, a jedno undo usuwa wszystko', () => {
    const before = save(doc);
    holdUnderlay({ ...base, drafts });
    type('PODKLAD', '1000,2000');
    expect(doc.entities.size).toBe(1);
    const e = insert();
    expect([e.block, e.p, e.sx, e.layer]).toEqual(['Rzut parteru', v(1000, 2000), 50, UNDERLAY_LAYER]);
    expect(doc.layers.get(UNDERLAY_LAYER)!.locked).toBe(true);
    // Nowe linie nie mogą trafić na warstwę podkładu.
    expect(doc.settings.currentLayer).not.toBe(UNDERLAY_LAYER);
    expect(boundsOf(e, doc)).toEqual({ minX: 1500, minY: 2500, maxX: 6500, maxY: 5000 });
    expect(log.join()).toContain(UNDERLAY_LAYER);
    doc.undo();
    expect(save(doc)).toBe(before);
  });

  it('przyciąga do linii podkładu, ale nie daje się przypadkiem zaznaczyć', () => {
    holdUnderlay({ ...base, factor: 1, drafts });
    type('PODKLAD', '0,0');
    expect(findSnap(doc, v(109, 11), 1, { modes: new Set(['end']) })?.p).toEqual(v(110, 10));
    expect(pickAt(doc, v(50, 10), 5, (e) => doc.isEditable(e))).toBeNull();
    expect(pickBox(doc, { minX: 0, minY: 0, maxX: 200, maxY: 200 }, 'window').filter((e) => doc.isEditable(e))).toHaveLength(0);
  });

  it('skalowanie według wymiaru od razu po wstawieniu', () => {
    holdUnderlay({ ...base, factor: 1, calibrate: true, drafts });
    type('PODKLAD', '0,0', '10,10', '110,10', '5000');
    const b = boundsOf(insert(), doc);
    expect(b.maxX - b.minX).toBeCloseTo(5000);
    expect(b.minX).toBeCloseTo(10);
    doc.undo();
    expect(doc.entities.size).toBe(0);
  });

  it('linie kreskowe mają na podkładzie tę samą gęstość co na kartce, także po skalowaniu według wymiaru', () => {
    const dashed: Draft[] = [{ ...drafts[0]!, linetype: 'HIDDEN' }];
    const period = () => (doc.blocks.get(insert().block)!.entities[0]!.ltScale ?? 1) / insert().sx;
    holdUnderlay({ ...base, factor: 50, drafts: dashed });
    type('PODKLAD', '0,0');
    expect(period()).toBeCloseTo(1);
    type('KALIBRUJ', '500,500', '5500,500', '10000');
    expect(insert().sx).toBeCloseTo(100);
    expect(period()).toBeCloseTo(1);
  });

  it('czyta skalę z opisu, ale tylko gdy jest jednoznaczna', () => {
    const say = (...list: string[]) => scaleInText(list.map((text): Draft => ({ type: 'text', text, p: v(0, 0), h: 3, rot: 0, ha: 'left', va: 'base' })));
    expect(say('Rzut parteru', 'skala 1:50')).toBe(50);
    expect(say('1 : 100', 'SKALA 1:100')).toBe(100);
    expect(say('Rzut 1:50', 'Detal 1:10')).toBeNull();
    expect(say('spadek 1:37', 'godz. 11:50')).toBeNull();
    expect(say('Rzut')).toBeNull();
  });

  it('KALIBRUJ działa później także na zablokowanym podkładzie', () => {
    holdUnderlay({ ...base, factor: 1, drafts });
    type('PODKLAD', '0,0', 'KALIBRUJ', '10,10', '110,10', '200');
    expect(insert().sx).toBeCloseTo(2);
  });

  it('strona jako obraz ma rozmiar kartki w skali', () => {
    const picture: Picture = { name: 'x.png', mime: 'image/png', data: null, w: 4200, h: 2969 };
    holdUnderlay({ ...base, factor: 100, drafts: null, picture });
    type('PODKLAD', '0,0');
    const [e] = doc.entities.values() as Iterable<ImageEnt>;
    expect([e!.type, e!.u.x, e!.v.y, e!.layer]).toEqual(['image', 42000, 29700, UNDERLAY_LAYER]);
  });

  it('druga strona tego samego pliku dostaje osobny blok', () => {
    holdUnderlay({ ...base, drafts });
    type('PODKLAD', '0,0');
    holdUnderlay({ ...base, drafts });
    type('PODKLAD', '50000,0');
    expect([...doc.blocks.keys()]).toEqual(['Rzut parteru', 'Rzut parteru 2']);
  });

  it('przechodzi przez własny format i DXF', () => {
    holdUnderlay({ ...base, drafts });
    type('PODKLAD', '0,0');
    const d = new Drawing();
    d.load(parse(save(doc)));
    expect(d.blocks.get('Rzut parteru')).toEqual(doc.blocks.get('Rzut parteru'));
    d.load(readDxf(writeDxf(doc)));
    expect(d.blocks.get('Rzut parteru')!.entities).toHaveLength(2);
    expect(d.layers.get(UNDERLAY_LAYER)!.locked).toBe(true);
    expect(d.entitiesOf(MODEL).size).toBe(1);
  });

  it('szary podkład zachowuje jasność, czerń idzie za kolorem warstwy', () => {
    const colors = grayed([{ ...drafts[0]!, color: 'fg' }, { ...drafts[0]!, color: '#ff0000' }, { ...drafts[0]!, color: '#eeeeee' }] as Draft[]).map((d) => d.color);
    expect(colors[0]).toBeNull();
    const level = (c: string) => Number.parseInt(c.slice(1, 3), 16);
    expect(colors[1]).toMatch(/^#(..)\1\1$/);
    expect(level(colors[2]!)).toBeGreaterThan(level(colors[1]!));
  });

  it('przyciąganie i wskazywanie w bloku ze 100 tysiącami linii trwa milisekundy', () => {
    const many: Draft[] = Array.from({ length: 100_000 }, (_, i) => ({ type: 'line', a: v((i % 400) * 1, Math.floor(i / 400)), b: v((i % 400) + 0.8, Math.floor(i / 400)) }));
    holdUnderlay({ ...base, factor: 1, locked: false, drafts: many });
    type('PODKLAD', '0,0');
    const at = v(200.79, 120.02);
    findSnap(doc, at, 20, { modes: new Set(['end']) });
    const t = performance.now();
    for (let i = 0; i < 20; i++) {
      expect(findSnap(doc, at, 20, { modes: new Set(['end']) })?.p).toEqual(v(200.8, 120));
      expect(pickAt(doc, at, 0.3)?.type).toBe('insert');
    }
    expect((performance.now() - t) / 20).toBeLessThan(15);
  });
});

