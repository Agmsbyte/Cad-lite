import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Drawing } from '../src/document/document';
import { boundsOf } from '../src/document/entity';
import { DEFAULT_LAYER, type Entity } from '../src/document/types';
import { v } from '../src/geometry/vec';
import { aciToColor, colorToAci } from '../src/io/aci';
import { evalSpline, plainMText, readDxf } from '../src/io/dxfRead';
import { writeDxf } from '../src/io/dxfWrite';
import { parse, save, snapshot } from '../src/io/native';
import { fullDrawing } from './drawing';
import { clipPolygon, fitScale, layoutPage, writePdf } from '../src/io/plot';

const load = (data: ReturnType<typeof parse>) => { const d = new Drawing(); d.load(data); return d; };

describe('format własny', () => {
  it('zapis i odczyt dają ten sam rysunek', () => {
    const d = fullDrawing();
    expect(snapshot(load(parse(save(d))))).toEqual(snapshot(d));
  });
  it('odrzuca obce, nowsze i uszkodzone pliki zrozumiałym komunikatem', () => {
    expect(() => parse('nie json')).toThrow('uszkodzony');
    expect(() => parse('{}')).toThrow('nie jest rysunek');
    expect(() => parse('{"format":"cad-lite","version":99}')).toThrow('nowszej');
  });
  it('otwiera pliki zapisane pod starą nazwą programu', () => {
    const text = readFileSync(new URL('./fixtures/stary-format.kreska', import.meta.url), 'utf8');
    expect(text).toContain('"format":"kreska"');
    const d = load(parse(text));
    expect(d.entities.size).toBe(42);
    expect(save(d)).toContain('"format":"cad-lite"');
    // Położenie odnośnika wymiaru promienia siedzi w danych rozszerzonych DXF ze starą nazwą.
    const dims = (s: string) => readDxf(s).entities.filter((e) => e.type === 'dim');
    expect(dims(writeDxf(d).replaceAll('CADLITE', 'KRESKA'))).toEqual(dims(writeDxf(d)));
  });
  it('pomija pojedyncze uszkodzone obiekty', () => {
    const good = { id: 1, type: 'circle', layer: '0', c: { x: 0, y: 0 }, r: 1, color: null, linetype: null, weight: null };
    const data = parse(JSON.stringify({ format: 'cad-lite', version: 1, entities: [good, { ...good, id: 2, r: null }, { id: 3, type: 'constructor', layer: '0' }, null] }));
    expect(data.entities).toHaveLength(1);
  });
});

describe('DXF', () => {
  it('eksport i ponowny import zachowują geometrię, styl i warstwy', () => {
    const d = fullDrawing();
    const back = readDxf(writeDxf(d));
    const e = load(back);
    expect(back.notes).toEqual([]);
    const a = snapshot(d);
    const b = snapshot(e);
    expect(b.entities.map((x) => x.type)).toEqual(a.entities.map((x) => x.type));
    expect(b.layers).toEqual(a.layers);
    expect(b.settings).toEqual(a.settings);
    expect(b.blocks.map((x) => [x.name, x.entities.length])).toEqual(a.blocks.map((x) => [x.name, x.entities.length]));
    a.entities.forEach((x, i) => {
      const y = b.entities[i]!;
      const [p, q] = [boundsOf(x, d), boundsOf(y, e)];
      const digits = x.type === 'dim' ? 1 : 5;
      for (const k of ['minX', 'minY', 'maxX', 'maxY'] as const) expect(q[k], `${x.type} nr ${i} ${k}`).toBeCloseTo(p[k], digits);
      expect([y.layer, y.color, y.linetype, y.weight]).toEqual([x.layer, x.color, x.linetype, x.weight]);
      if (x.type === 'text' && y.type === 'text') expect(y.text).toBe(x.text);
      if (x.type === 'dim' && y.type === 'dim') expect([y.kind, y.text]).toEqual([x.kind, x.text]);
      if (x.type === 'hatch' && y.type === 'hatch') { expect(y.pattern).toBe(x.pattern); expect(y.scale).toBeCloseTo(x.pattern === 'SOLID' ? 1 : x.scale); }
    });
  });
  it('jest czystym ASCII', () => expect(/^[\x20-\x7e\r\n]*$/.test(writeDxf(fullDrawing()))).toBe(true));
  it('kolory ACI wracają na swój indeks', () => {
    for (let i = 1; i < 256; i++) expect(aciToColor(colorToAci(aciToColor(i)))).toBe(aciToColor(i));
  });
  it('czyści formatowanie MTEXT', () => {
    expect(plainMText('{\\fArial|b0|i0;Tytuł}\\PLinia \\H2.5x;druga\\~\\S1/2;')).toBe('Tytuł\nLinia druga 1/2');
    expect(plainMText('a\\\\b \\{x\\}')).toBe('a\\b {x}');
  });
  it('splajn liniowy i krzywa Béziera', () => {
    expect(evalSpline(1, [0, 0, 1, 1], [v(0, 0), v(10, 0)], [])).toEqual([v(0, 0), v(10, 0)]);
    const pts = evalSpline(3, [0, 0, 0, 0, 1, 1, 1, 1], [v(0, 0), v(0, 10), v(10, 10), v(10, 0)], []);
    const m = pts[(pts.length - 1) / 2]!;
    expect(m.x).toBeCloseTo(5);
    expect(m.y).toBeCloseTo(7.5);
  });
  it('odrzuca pliki, które nie są DXF', () => {
    expect(() => readDxf('')).toThrow('nie jest plik DXF');
    expect(() => readDxf(new TextEncoder().encode('AC1032....').buffer as ArrayBuffer)).toThrow('DWG');
  });
  it('uszkodzony plik nigdy nie zawiesza ani nie wywala parsera', () => {
    const src = writeDxf(fullDrawing());
    const rows = src.split('\r\n');
    let s = 42;
    const r = (n: number) => { s = (s * 1103515245 + 12345) % 2147483648; return s % n; };
    for (let k = 0; k < 400; k++) {
      const bad = [...rows];
      for (let i = 0; i <= r(12); i++) {
        const at = r(bad.length);
        const op = r(5);
        if (op === 0) bad.splice(at, 1 + r(40));
        else if (op === 1) bad[at] = String(r(1100) - 20);
        else if (op === 2) bad[at] = 'śmieć\u0000';
        else if (op === 3) bad.splice(at, 0, '0', ['SECTION', 'ENDSEC', 'POLYLINE', 'BLOCK', 'HATCH', 'VERTEX', 'EOF'][r(7)]!);
        else bad[at] = '1e308';
      }
      const text = r(4) ? bad.join('\n') : bad.join('\n').slice(0, r(src.length));
      try {
        const d = new Drawing();
        d.load(readDxf(text));
        d.extents();
      } catch (e) {
        // Jedyny dopuszczalny błąd to świadome odrzucenie pliku.
        expect((e as Error).message).toMatch(/DXF/);
      }
    }
  }, 60000);

  const dir = new URL('./fixtures/', import.meta.url);
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.dxf') && existsSync(new URL(f.replace('.dxf', '.json'), dir))) : [];
  for (const f of files) it(`wczytuje ${f} z ezdxf`, () => {
    const buf = readFileSync(new URL(f, dir));
    const expected = JSON.parse(readFileSync(new URL(f.replace('.dxf', '.json'), dir), 'utf8')) as { types: Record<string, number>; box: number[]; text: string };
    const data = readDxf(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) as ArrayBuffer);
    const d = load(data);
    const types: Record<string, number> = {};
    for (const e of d.entities.values()) types[e.type] = (types[e.type] ?? 0) + 1;
    expect(types).toEqual(expected.types);
    const lines = [...d.entities.values()].filter((e): e is Extract<Entity, { type: 'text' }> => e.type === 'text').map((e) => e.text).join('|');
    expect(lines).toBe(expected.text);
    const g = [...d.entities.values()].filter((e) => !['text', 'dim'].includes(e.type)).map((e) => boundsOf(e, d));
    const box = [Math.min(...g.map((b) => b.minX)), Math.min(...g.map((b) => b.minY)), Math.max(...g.map((b) => b.maxX)), Math.max(...g.map((b) => b.maxY))];
    box.forEach((n, i) => expect(n).toBeCloseTo(expected.box[i]!, 1));
  });
});

describe('druk', () => {
  const opts = { paper: 'A3', landscape: true, scale: 1, center: v(80, 0), mono: false, frame: true, title: 'Kołnierz', author: '', date: '2026-01-01' };
  it('1 mm w rysunku to 1 mm na papierze w skali 1:1, a 0,5 mm w 1:2', () => {
    const d = new Drawing();
    d.transact('l', (tx) => tx.add({ type: 'line', a: v(0, 0), b: v(100, 0) }));
    for (const [scale, want] of [[1, 100], [2, 50], [0.5, 200]] as const) {
      const p = layoutPage(d, { ...opts, frame: false, scale, center: v(50, 0) });
      expect(p.lines).toHaveLength(1);
      expect(p.lines[0]!.x2 - p.lines[0]!.x1).toBeCloseTo(want);
    }
  });
  it('dobiera znormalizowaną skalę', () => {
    const d = new Drawing();
    d.transact('l', (tx) => tx.add({ type: 'line', a: v(0, 0), b: v(15000, 0) }));
    expect(fitScale(d, { paper: 'A4', landscape: true, frame: true })).toBe(100);
  });
  it('nie drukuje warstw ukrytych i wyłączonych z druku', () => {
    const d = new Drawing();
    d.transact('l', (tx) => { tx.setLayer({ ...DEFAULT_LAYER, name: 'P', print: false }); tx.add({ type: 'line', a: v(0, 0), b: v(1, 0), layer: 'P' }); });
    expect(layoutPage(d, { ...opts, frame: false }).lines).toHaveLength(0);
  });
  it('wielokąt przycięty do strony', () => {
    expect(clipPolygon([-5, -5, 15, -5, 15, 15, -5, 15], { minX: 0, minY: 0, maxX: 10, maxY: 10 })).toHaveLength(8);
    expect(clipPolygon([20, 20, 30, 20, 30, 30], { minX: 0, minY: 0, maxX: 10, maxY: 10 })).toHaveLength(0);
  });
  it('tworzy plik PDF', async () => {
    const pdf = await writePdf([layoutPage(fullDrawing(), opts)], 'Kołnierz');
    const s = new TextDecoder('latin1').decode(pdf);
    expect(s.startsWith('%PDF-1.4')).toBe(true);
    expect(s).toContain('/MediaBox [0 0 1190.551 841.89]');
  });
});
