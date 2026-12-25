import { beforeEach, describe, expect, it } from 'vitest';
import { COMMANDS } from '../src/commands';
import { dimLabel, dimShape } from '../src/document/dimension';
import { Drawing } from '../src/document/document';
import { boundsOf } from '../src/document/entity';
import { deviations, parseFit } from '../src/document/fits';
import { formatTol, parseTol } from '../src/document/tolerance';
import { DEFAULT_SETTINGS, type DimEnt, type DimTol, type Draft, type Entity } from '../src/document/types';
import { v } from '../src/geometry/vec';
import { CommandManager, Selection } from '../src/interaction/command';
import { View } from '../src/interaction/view';
import { readDxf } from '../src/io/dxfRead';
import { writeDxf } from '../src/io/dxfWrite';
import { parse, save, snapshot } from '../src/io/native';

const S = DEFAULT_SETTINGS;
const dim = (o: Partial<DimEnt> = {}): DimEnt => ({ id: 1, layer: '0', color: null, linetype: null, weight: null, type: 'dim', kind: 'linear', a: v(0, 0), b: v(20, 0), at: v(10, 10), angle: 0, ...o }) as DimEnt;
const label = (o: Partial<DimEnt>, s = S) => dimLabel(dim(o), s);
const fit = (code: string, dev?: true): DimTol => ({ t: 'fit', code, ...(dev && { dev }) });

describe('pasowania ISO 286', () => {
  it('odchyłki z normy', () => {
    const um = (code: string, d: number) => { const r = deviations(code, d); return r && [Math.round(r.up * 1e4) / 10, Math.round(r.low * 1e4) / 10]; };
    // Wartości z ISO 286-2; całą tabelę porównano poza testami z czterema innymi zestawieniami.
    for (const [code, d, up, low] of [
      ['H7', 20, 21, 0], ['h6', 20, 0, -13], ['g6', 20, -7, -20], ['f7', 40, -25, -50], ['k6', 25, 15, 2], ['n6', 50, 33, 17], ['p6', 30, 35, 22], ['s6', 60, 72, 53], ['js6', 20, 6.5, -6.5],
      ['H8', 3, 14, 0], ['H8', 3.001, 18, 0], ['K7', 20, 6, -15], ['M6', 280, -9, -41], ['N7', 30, -7, -28], ['P7', 30, -14, -35], ['N9', 20, 0, -52], ['E9', 100, 159, 72], ['J7', 30, 12, -9], ['j6', 40, 11, -5], ['f6', 150, -43, -68], ['E7', 350, 182, 125], ['c11', 500, -480, -880], ['H18', 500, 9700, 0],
    ] as [string, number, number, number][]) expect([code, d, um(code, d)]).toEqual([code, d, [up, low]]);
  });

  it('czego norma nie podaje, tego nie zgaduje', () => {
    for (const [code, d] of [['H7', 0], ['H7', 501], ['t6', 20], ['K9', 20], ['H19', 20], ['za6', 20], ['a11', 1], ['Hh7', 20], ['H7x', 20]] as const) expect([code, d, deviations(code, d)]).toEqual([code, d, null]);
    expect(parseFit('w7')).toBeNull();
    expect(parseFit('H7')).toEqual({ letters: 'H', grade: 7, hole: true });
  });

  it('granica przedziału nie zależy od ułamka nanometra w rysunku', () => {
    expect(deviations('H7', 30 + 1e-9)).toEqual(deviations('H7', 30));
  });
});

describe('zapis tolerancji', () => {
  it('rozumie to, co wpisze człowiek', () => {
    const cases: [string, DimTol | undefined | null][] = [
      ['', undefined], ['H7', fit('H7')], [' js6 ', fit('js6')], ['H7/g6', fit('H7/g6')], ['±0,1', { t: 'sym', v: 0.1 }], ['+-0.05', { t: 'sym', v: 0.05 }], ['+/-0,2', { t: 'sym', v: 0.2 }], ['0,1', { t: 'sym', v: 0.1 }],
      ['+0,2 -0,1', { t: 'dev', up: 0.2, low: -0.1 }], ['-0,1 +0,2', { t: 'dev', up: 0.2, low: -0.1 }], ['+0,2/−0,1', { t: 'dev', up: 0.2, low: -0.1 }], ['0 -0,05', { t: 'dev', up: 0, low: -0.05 }], ['+0,3', { t: 'dev', up: 0.3, low: 0 }], ['-0,3', { t: 'dev', up: 0, low: -0.3 }],
      ['+0,1 -0,1', { t: 'sym', v: 0.1 }], ['+0,05 +0,02', { t: 'dev', up: 0.05, low: 0.02 }],
      ['H77', null], ['abc', null], ['0', null], ['+0,1 -0,1 5', null], ['w7', null], ['H7/', null], ['0,1 0,1', null],
    ];
    for (const [s, want] of cases) expect([s, parseTol(s)]).toEqual([s, want]);
  });

  it('zapis i odczyt się zgadzają', () => {
    for (const t of [fit('H7'), fit('H7/g6'), { t: 'sym', v: 0.05 }, { t: 'dev', up: 0.2, low: -0.1 }, { t: 'dev', up: 0, low: -0.05 }, { t: 'dev', up: 0.05, low: 0.02 }] as DimTol[]) expect(parseTol(formatTol(t, S))).toEqual(t);
  });
});

describe('wymiar z tolerancją', () => {
  it('napis', () => {
    expect(label({ tol: fit('H7') })).toBe('20 H7');
    expect(label({ kind: 'diameter', a: v(0, 0), b: v(10, 0), at: v(20, 0), tol: fit('H7', true) })).toBe('Ø20 H7 ( +0,021 0 )');
    expect(label({ tol: fit('js6', true) })).toBe('20 js6 (±0,0065)');
    expect(label({ tol: { t: 'sym', v: 0.1 } })).toBe('20 ±0,1');
    // Obie odchyłki mają tyle samo miejsc po przecinku, a zero zostaje zerem.
    expect(label({ tol: { t: 'dev', up: 0.15, low: -0.1 } })).toBe('20 +0,15 -0,10');
    expect(label({ tol: { t: 'dev', up: 0, low: -0.05 } })).toBe('20 0 -0,05');
    expect(label({ tol: { t: 'lim', up: 0.2, low: -0.1 } })).toBe('20,2 19,9');
    expect(label({ kind: 'angular', a: v(10, 0), b: v(0, 10), c: v(0, 0), at: v(7, 7), tol: { t: 'sym', v: 0.5 } })).toBe('90° ±0,5°');
    // Dopisek użytkownika obejmuje tolerancję, a tekst bez <> zastępuje ją całą.
    expect(label({ text: '4× <>', tol: fit('H7') })).toBe('4× 20 H7');
    expect(label({ text: '(<>)', tol: undefined as never })).toBe('(20)');
    expect(label({ text: 'wg szablonu', tol: fit('H7') })).toBe('wg szablonu');
    // Pasowania nie da się policzyć dla promienia ani kąta, więc zostaje samo oznaczenie.
    expect(label({ kind: 'radius', a: v(0, 0), b: v(10, 0), at: v(20, 0), tol: fit('H7', true) })).toBe('R10 H7');
  });

  it('odchyłki liczą się w jednostce rysunku i z prawdziwego wymiaru', () => {
    const cm = { ...S, units: 'cm' as const, decimals: 3 };
    expect(label({ b: v(2, 0), tol: fit('H7', true) }, cm)).toBe('2 H7 ( +0,0021 0 )');
    expect(label({ b: v(40, 0), factor: 0.5, tol: fit('H7', true) })).toBe('20 H7 ( +0,021 0 )');
  });

  it('liczy się wymiar, który widać, a nie szum współrzędnych', () => {
    expect(label({ b: v(30.0004, 0), tol: fit('N7', true) })).toBe('30 N7 ( -0,007 -0,028 )');
    expect(label({ b: v(25.0033, 0), tol: { t: 'lim', up: 0.2, low: -0.1 } })).toBe('25,2 24,9');
    expect(label({ b: v(20, 0), tol: { t: 'lim', up: 0, low: -0.05 } })).toBe('20,00 19,95');
  });

  it('przecinek i kropka zależą od ustawień', () => {
    expect(label({ b: v(20.5, 0), tol: { t: 'sym', v: 0.1 } })).toBe('20,5 ±0,1');
    const { comma: _, ...dot } = S;
    expect(label({ b: v(20.5, 0), tol: { t: 'sym', v: 0.1 } }, dot)).toBe('20.5 ±0.1');
  });

  it('odchyłki stoją jedna nad drugą, mniejsze i nad linią wymiarową', () => {
    const e = dim({ b: v(60, 0), tol: { t: 'dev', up: 0.2, low: -0.1 } });
    const { texts, curves, textQuad } = dimShape(e, S);
    const [main, up, low] = texts as [typeof texts[0], typeof texts[0], typeof texts[0]];
    expect(texts.map((t) => t.text)).toEqual(['60', '+0,2', '-0,1']);
    expect(up.p.x).toBeCloseTo(low.p.x, 9);
    expect(low.p.y).toBeCloseTo(main.p.y, 9);
    expect(up.p.y).toBeGreaterThan(low.p.y + low.h);
    expect(low.h).toBeLessThan(main.h);
    const line = curves.find((c) => c.t === 'seg' && c.a.y === 10 && c.b.y === 10)!;
    expect(line).toBeDefined();
    expect(low.p.y).toBeGreaterThan(10);
    // Cały napis jest pośrodku linii, a obrys do klikania obejmuje wszystko.
    const xs = textQuad.map((p) => p.x); const ys = textQuad.map((p) => p.y);
    expect((Math.min(...xs) + Math.max(...xs)) / 2).toBeCloseTo(30, 6);
    expect(Math.max(...ys)).toBeGreaterThanOrEqual(up.p.y + up.h - 1e-9);
    expect(boundsOf(e as Entity, new Drawing()).maxY).toBeGreaterThanOrEqual(up.p.y + up.h - 1e-9);
  });

  it('odchyłki nie dotykają linii w żadnym rodzaju wymiaru', () => {
    const cases: Partial<DimEnt>[] = [
      { b: v(60, 0) }, { b: v(5, 0) }, { b: v(0, 60), at: v(-10, 30), angle: Math.PI / 2 }, { kind: 'aligned', b: v(40, 40), at: v(10, 40) },
      { kind: 'radius', b: v(30, 0), at: v(10, 0) }, { kind: 'diameter', b: v(20, 20), at: v(45, 40) }, { kind: 'diameter', b: v(20, 20), at: v(5, 5) },
      ...[0.3, 1.5, 3, 4, 4.7, 5.8].map((m): Partial<DimEnt> => ({ kind: 'angular', c: v(0, 0), a: v(40 * Math.cos(m - 0.5), 40 * Math.sin(m - 0.5)), b: v(40 * Math.cos(m + 0.5), 40 * Math.sin(m + 0.5)), at: v(40 * Math.cos(m), 40 * Math.sin(m)) })),
    ];
    for (const c of cases) {
      const s = dimShape(dim({ ...c, tol: { t: 'dev', up: 0.021, low: 0 } }), S);
      const q = s.textQuad;
      const inside = (p: { x: number; y: number }) => q.every((a, i) => { const b = q[(i + 1) % 4]!; return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) > 0.05; });
      for (const k of s.curves) for (let i = 0; i <= 200; i++) {
        const t = i / 200;
        const p = k.t === 'seg' ? { x: k.a.x + (k.b.x - k.a.x) * t, y: k.a.y + (k.b.y - k.a.y) * t } : { x: k.c.x + k.r * Math.cos(k.a0 + k.sweep * t), y: k.c.y + k.r * Math.sin(k.a0 + k.sweep * t) };
        expect([c.kind, inside(p)]).toEqual([c.kind, false]);
      }
    }
  });
});

describe('komenda i pliki', () => {
  let doc: Drawing; let sel: Selection; let cad: CommandManager; let log: string[];
  const type = (...rows: string[]) => rows.forEach((r) => cad.submit(r));
  const all = () => [...doc.entities.values()].filter((e): e is DimEnt => e.type === 'dim').sort((a, b) => a.id - b.id);
  beforeEach(() => {
    doc = new Drawing(); sel = new Selection(doc); log = [];
    const view = new View(); view.width = 1000; view.height = 700; view.scale = 5; view.center = v(50, 30);
    cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: () => {}, changed: () => {} }, COMMANDS);
    type('DLI', '0,0', '20,0', '10,10', 'DLI', '0,0', '60,0', '30,20');
  });

  it('TOLERANCJA nadaje ją kilku wymiarom, błędny zapis pyta ponownie, a pusty usuwa', () => {
    sel.replace(all().map((e) => e.id));
    type('TOLERANCJA', 'H77');
    expect(log.at(-1)).toContain('np.');
    type('H7');
    expect(all().map((e) => dimLabel(e, S))).toEqual(['20 H7', '60 H7']);
    sel.replace([all()[0]!.id]);
    type('TOL', '+0,2 -0,1');
    expect(all().map((e) => dimLabel(e, S))).toEqual(['20 +0,2 -0,1', '60 H7']);
    doc.undo();
    expect(all().map((e) => dimLabel(e, S))).toEqual(['20 H7', '60 H7']);
    sel.replace(all().map((e) => e.id));
    type('TOL', '-');
    expect(all().map((e) => dimLabel(e, S))).toEqual(['20', '60']);
    expect(all().every((e) => !('tol' in e))).toBe(true);
  });

  it('nie działa na zaznaczeniu bez wymiarów', () => {
    type('L', '0,0', '5,5', '');
    sel.replace([...doc.entities.values()].filter((e) => e.type === 'line').map((e) => e.id));
    type('TOL');
    expect(cad.active).toBeNull();
    expect(log.at(-1)).toContain('wymiar');
  });

  const tols: DimTol[] = [fit('H7'), fit('H7', true), fit('js6', true), fit('H7/g6'), { t: 'sym', v: 0.1 }, { t: 'dev', up: 0.2, low: -0.1 }, { t: 'dev', up: 0, low: -0.05 }, { t: 'dev', up: 0.05, low: 0.02 }, { t: 'lim', up: 0.2, low: -0.1 }];
  const withAll = () => {
    doc.transact('czyść', (tx) => { for (const e of all()) tx.erase(e.id); });
    doc.transact('t', (tx) => tols.forEach((tol, i) => {
      tx.add({ type: 'dim', kind: 'linear', a: v(0, i * 30), b: v(20, i * 30), at: v(10, i * 30 + 10), angle: 0, tol } as Draft);
      tx.add({ type: 'dim', kind: 'diameter', a: v(100, i * 30), b: v(110, i * 30), at: v(120, i * 30 + 5), tol, text: '4× <>' } as Draft);
    }));
  };

  it('własny plik', () => {
    withAll();
    const before = JSON.stringify(snapshot(doc));
    const text = save(doc);
    const next = new Drawing();
    next.load(parse(text));
    expect(JSON.stringify(snapshot(next))).toBe(before);
    for (const bad of [{ t: 'fit', code: 5 }, { t: 'sym' }, { t: 'dev', up: 1 }, { t: 'x' }, 7]) {
      const raw = JSON.parse(text); raw.entities[0].tol = bad;
      let ok = true;
      try { ok = parse(JSON.stringify(raw)).entities.length === tols.length * 2; } catch { ok = false; }
      expect([bad, ok]).toEqual([bad, false]);
    }
  });

  it('starszy plik zachowuje kropkę, a nowy rysunek ma przecinek', () => {
    const raw = JSON.parse(save(doc)); delete raw.settings.comma;
    expect('comma' in parse(JSON.stringify(raw)).settings).toBe(false);
    expect(new Drawing().settings.comma).toBe(true);
  });

  it('DXF: tolerancje wracają takie same, a inne programy dostają je jako tolerancje', () => {
    withAll();
    const text = writeDxf(doc);
    const back = readDxf(text).entities.filter((e): e is DimEnt => e.type === 'dim');
    expect(back.map((e) => e.tol)).toEqual(tols.flatMap((t) => [t, t]));
    expect(back.map((e) => e.text)).toEqual(tols.flatMap(() => [undefined, '4× <>']));
    // DIMTOL, DIMTP i DIMTM w nadpisaniach stylu; odchyłka dolna ma w nich odwrotny znak.
    const rec = text.split(/\r\n/);
    const over = (k: string) => rec.flatMap((x, i) => (rec[i - 1] === '1070' && x === k && rec[i + 1]?.startsWith('10') ? [Number(rec[i + 2])] : []));
    expect(over('71').length).toBe(8);
    expect(over('72').length).toBe(2);
    expect(over('48')).toEqual([0.1, 0.1, 0.1, 0.1, 0.05, 0.05, -0.02, -0.02, 0.1, 0.1]);
    expect(text).toContain('<> H7 ({\\H0.7x;\\S+0,021^ 0;})');
  });

  it('DXF z innych programów', () => {
    const file = (tags: string) => `0\nSECTION\n2\nHEADER\n9\n$DIMDSEP\n70\n44\n0\nENDSEC\n0\nSECTION\n2\nTABLES\n0\nTABLE\n2\nDIMSTYLE\n0\nDIMSTYLE\n2\nTOL\n140\n3.5\n41\n3\n271\n2\n71\n1\n47\n0.2\n48\n0.1\n278\n44\n0\nENDTAB\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nDIMENSION\n8\n0\n10\n10\n20\n10\n13\n0\n23\n0\n14\n20\n24\n0\n70\n32\n${tags}0\nENDSEC\n0\nEOF\n`;
    const one = (tags: string) => { const d = readDxf(file(tags)).entities[0] as DimEnt; return [d.tol, d.text]; };
    expect(one('3\nTOL\n')).toEqual([{ t: 'dev', up: 0.2, low: -0.1 }, undefined]);
    expect(one('3\nX\n1\n<> H7\n')).toEqual([fit('H7'), undefined]);
    expect(one('3\nX\n1\n\\A1;%%c<>H7{\\H0.7x;\\S+0.021^ 0;}\n')).toEqual([fit('H7', true), 'Ø<>']);
    expect(one('3\nX\n1\n\\A1;<>\\S+0.2^ 0;\n')).toEqual([{ t: 'dev', up: 0.2, low: 0 }, undefined]);
    expect(one('3\nX\n1\n<>%%p0.1\n')).toEqual([{ t: 'sym', v: 0.1 }, undefined]);
    // Bez znaków nie wiadomo, co jest odchyłką, więc tekst zostaje taki, jaki był.
    expect(one('3\nX\n1\n<>\\S0.1^ 0.2;\n')).toEqual([undefined, '<>0.1/0.2']);
    expect(one('3\nX\n1\n<> szt\n')).toEqual([undefined, '<> szt']);
    // Styl z tolerancją, ale tekst wpisany ręcznie: liczy się tekst.
    expect(one('3\nTOL\n1\n31.83%%p0.1\n')).toEqual([undefined, '31.83±0.1']);
  });
});
