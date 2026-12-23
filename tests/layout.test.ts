import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { COMMANDS } from '../src/commands';
import { copyToClipboard } from '../src/commands/modify';
import { Drawing } from '../src/document/document';
import { addLayout, duplicateLayout, layoutFrame, mainScale, paperArea, paperName, resizeLayout, scaleLabel, viewportContext, viewportDraft, viewportMatrix, viewportsOf } from '../src/document/layout';
import { sampleDrawing } from '../src/document/sample';
import { DEFAULT_LAYER, type Layout, MODEL, type ViewportEnt } from '../src/document/types';
import { apply } from '../src/geometry/mat';
import { v } from '../src/geometry/vec';
import { CommandManager, Selection } from '../src/interaction/command';
import { gripsOf } from '../src/interaction/grips';
import { View } from '../src/interaction/view';
import { readDxf } from '../src/io/dxfRead';
import { writeDxf } from '../src/io/dxfWrite';
import { parse, save, snapshot } from '../src/io/native';
import { type Page, sheetPage, writePdf } from '../src/io/plot';

let doc: Drawing;
let sel: Selection;
let cad: CommandManager;
let log: string[];
const type = (...rows: string[]) => rows.forEach((r) => cad.submit(r));
const state = () => JSON.stringify(snapshot(doc));
const add = (info: Parameters<typeof addLayout>[2] = {}): Layout => doc.transact('Nowy arkusz', (tx) => addLayout(doc, tx, info));
const vps = (l: Layout) => viewportsOf(doc, l.id);
const lengths = (p: Page) => p.lines.map((l) => Math.hypot(l.x2 - l.x1, l.y2 - l.y1));

beforeEach(() => {
  doc = new Drawing();
  sel = new Selection(doc);
  log = [];
  cad = new CommandManager({ doc, view: new View(), selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: () => {}, changed: () => {} }, COMMANDS);
  // Budynek 10 × 5 m w milimetrach.
  doc.transact('model', (tx) => tx.add({ type: 'line', a: v(0, 0), b: v(10000, 5000) }));
});

describe('arkusze', () => {
  it('nowy arkusz dostaje rzut na całe pole w znormalizowanej skali', () => {
    const l = add();
    expect(l.name).toBe('Arkusz 1');
    const [vp] = vps(l);
    // Pole A3 z ramką: 390 × 253 mm; 10 000 / 390 = 25,6, więc następna skala to 1:50.
    expect(vp).toMatchObject({ w: 390, h: 253, scale: 50, center: { x: 5000, y: 2500 } });
    expect(add().name).toBe('Arkusz 2');
  });
  it('model i arkusz są osobne: komendy działają na otwartej zakładce', () => {
    const l = add();
    type('L', '0,0', '7,7', '');
    expect(doc.entities.size).toBe(2);
    doc.activate(l.id);
    type('C', '100,100', '20');
    type('E', 'W');
    expect(doc.entities.size).toBe(0);
    expect(doc.entitiesOf(MODEL).size).toBe(2);
    expect(doc.settings).toMatchObject({ units: 'mm', annoScale: 1 });
    expect(doc.search({ minX: -1, minY: -1, maxX: 9, maxY: 9 })).toHaveLength(0);
  });
  it('cofanie wraca na zakładkę, na której powstała zmiana', () => {
    const start = state();
    const l = add();
    doc.activate(l.id);
    type('C', '100,100', '20');
    doc.activate(MODEL);
    type('L', '0,0', '7,7', '');
    const end = state();
    doc.activate(l.id);
    doc.undo();
    expect(doc.active).toBe(MODEL);
    doc.undo();
    expect(doc.active).toBe(l.id);
    doc.undo();
    expect(doc.active).toBe(MODEL);
    expect(state()).toBe(start);
    while (doc.redo());
    expect(state()).toBe(end);
  });
  it('usunięcie arkusza zabiera jego zawartość, a cofnięcie ją oddaje', () => {
    const l = add();
    doc.activate(l.id);
    type('C', '100,100', '20');
    const before = state();
    doc.transact('Usuń', (tx) => tx.removeLayout(l.id));
    expect(doc.active).toBe(MODEL);
    expect([...doc.everything()]).toHaveLength(1);
    doc.undo();
    expect(state()).toBe(before);
  });
  it('kopia arkusza jest niezależna', () => {
    const l = add();
    const copy = doc.transact('Powiel', (tx) => duplicateLayout(doc, tx, l.id))!;
    expect(copy.name).toBe('Arkusz 1 2');
    doc.transact('x', (tx) => tx.replace({ ...vps(copy)[0]!, scale: 200 }));
    expect(vps(l)[0]!.scale).toBe(50);
  });
  it('zmiana formatu rozciąga rzut, który wypełniał kartkę, a inne zostawia', () => {
    const l = add();
    doc.transact('r', (tx) => tx.add(viewportDraft({ x: 30, y: 60, w: 50, h: 50 }, { scale: 5, center: v(0, 0) }), l.id));
    doc.transact('f', (tx) => resizeLayout(doc, tx, l, { width: 594, height: 420 }));
    const a = paperArea(594, 420, true);
    // Rzut pokazywał cały model, więc na większej kartce dostaje większą skalę.
    expect(vps(l)[0]).toMatchObject({ w: a.w, h: a.h, scale: 20 });
    expect(vps(l)[1]).toMatchObject({ w: 50, h: 50 });
    doc.transact('s', (tx) => tx.replace({ ...vps(l)[0]!, scale: 100 }));
    doc.transact('f', (tx) => resizeLayout(doc, tx, doc.layouts.get(l.id)!, { width: 420, height: 297 }));
    expect(vps(l)[0]!.scale).toBe(100);
    expect(paperName(594, 420)).toBe('A2');
    expect(paperName(300, 200)).toBe('300×200');
  });
  it('blok edytowany na arkuszu nie rusza modelu', () => {
    const l = add();
    doc.transact('b', (tx) => {
      tx.setBlock({ name: 'Pieczątka', base: v(0, 0), entities: [{ id: doc.newId(), type: 'circle', c: v(0, 0), r: 5, layer: '0', color: null, linetype: null, weight: null }] });
      tx.add({ type: 'insert', block: 'Pieczątka', p: v(50, 50), sx: 1, sy: 1, rot: 0 }, l.id);
    });
    doc.activate(l.id);
    const before = state();
    sel.replace([[...doc.entities.values()].find((e) => e.type === 'insert')!.id]);
    type('BEDIT', 'PO', '51,51', '');
    // Plik zapisany w trakcie edycji ma całe wstawienie na arkuszu.
    expect(parse(save(doc)).layouts[0]!.entities.map((e) => e.type)).toEqual(['viewport', 'insert']);
    type('BCLOSE', 'O');
    expect(state()).toBe(before);
  });
});

describe('rzuty', () => {
  it('przelicza model na papier', () => {
    const [vp] = vps(add());
    const m = viewportMatrix(vp!, doc.modelSettings);
    const [p, q] = [apply(m, v(0, 0)), apply(m, v(10000, 5000))];
    expect(q.x - p.x).toBeCloseTo(200);
    expect(q.y - p.y).toBeCloseTo(100);
    // W metrach ta sama skala daje tysiąc razy większy rysunek na jednostkę.
    doc.transact('m', (tx) => tx.set({ units: 'm' }));
    expect(apply(viewportMatrix(vp!, doc.modelSettings), v(5001, 2500)).x - vp!.p.x).toBeCloseTo(20);
  });
  it('MVIEW tylko na arkuszu, wymiary tylko w modelu', () => {
    type('MV');
    expect(log.at(-1)).toContain('na arkuszu');
    doc.activate(add().id);
    type('MV', '20,40', '120,100');
    expect([...sel.entities][0]).toMatchObject({ type: 'viewport', w: 100, h: 60, scale: 100 });
    type('DLI');
    expect(log.at(-1)).toContain('w zakładce Model');
    expect(cad.active).toBeNull();
  });
  it('rzutu nie da się wkleić do modelu ani zamknąć w bloku', () => {
    const l = add();
    doc.activate(l.id);
    sel.replace([vps(l)[0]!.id]);
    copyToClipboard({ doc, selection: sel });
    doc.activate(MODEL);
    type('PASTECLIP', '0,0');
    expect([...doc.entities.values()].some((e) => e.type === 'viewport')).toBe(false);
    doc.activate(l.id);
    type('B', 'X', 'W');
    expect(doc.blocks.size).toBe(0);
  });
  it('uchwyt narożnika zmienia okno, a model na papierze stoi w miejscu', () => {
    const [vp] = vps(add());
    const next = gripsOf(vp!, 1 / 50)[1]!.move(v(vp!.p.x - 100, vp!.p.y - 50)) as ViewportEnt;
    expect(next.w).toBeCloseTo(vp!.w / 2 + 100);
    const [a, b] = [vp!, next].map((e) => apply(viewportMatrix(e, doc.modelSettings), v(1234, 567)));
    expect(b!.x).toBeCloseTo(a!.x);
    expect(b!.y).toBeCloseTo(a!.y);
  });
  it('tabelka pokazuje skalę największego rzutu', () => {
    const l = add({ title: 'Rzut parteru' });
    doc.transact('r', (tx) => tx.add(viewportDraft({ x: 30, y: 60, w: 50, h: 50 }, { scale: 5, center: v(0, 0) }), l.id));
    expect(mainScale(doc, l.id)).toBe(50);
    const words = layoutFrame(doc, doc.layouts.get(l.id)!).flatMap((d) => (d.type === 'text' ? [d.text] : []));
    expect(words).toEqual(expect.arrayContaining(['Rzut parteru', '1:50', 'A3']));
    expect(scaleLabel(0.5)).toBe('2:1');
  });
});

describe('wydruk arkusza', () => {
  it('każdy rzut drukuje się w swojej skali i nie wychodzi poza okno', () => {
    const l = add({ frame: false });
    doc.transact('r', (tx) => {
      for (const vp of vps(l)) tx.erase(vp.id);
      tx.add(viewportDraft({ x: 10, y: 10, w: 250, h: 150 }, { scale: 50, center: v(5000, 2500) }), l.id);
      tx.add(viewportDraft({ x: 300, y: 10, w: 40, h: 40 }, { scale: 5, center: v(5000, 2500) }), l.id);
    });
    const p = sheetPage(doc, l);
    const [whole, detail] = lengths(p);
    expect(whole).toBeCloseTo(Math.hypot(200, 100));
    // Szczegół ucina krawędź okna: szerokość 40 mm przy nachyleniu 1:2.
    expect(detail).toBeCloseTo(Math.hypot(40, 20));
    expect(Math.min(p.lines[1]!.x1, p.lines[1]!.x2)).toBeCloseTo(300);
  });
  it('warstwa ukryta w rzucie znika tylko w nim, a obrys drukuje się na życzenie', () => {
    const l = add({ frame: false });
    doc.transact('r', (tx) => {
      tx.setLayer({ ...DEFAULT_LAYER, name: 'Meble' });
      tx.add({ type: 'line', a: v(0, 0), b: v(1000, 0), layer: 'Meble' }, MODEL);
      tx.replace({ ...vps(l)[0]!, hidden: ['Meble'] });
      tx.add(viewportDraft({ x: 30, y: 60, w: 100, h: 100 }, { scale: 100, center: v(5000, 2500) }), l.id);
    });
    expect(sheetPage(doc, l).lines).toHaveLength(3);
    doc.transact('b', (tx) => tx.replace({ ...vps(l)[0]!, border: true }));
    expect(sheetPage(doc, l).lines).toHaveLength(7);
  });
  it('wymiary mają na papierze tę samą wysokość w każdej skali', () => {
    doc.transact('d', (tx) => tx.add({ type: 'dim', kind: 'linear', a: v(0, 0), b: v(10000, 0), at: v(0, -500), angle: 0 }));
    const [vp] = vps(add());
    for (const scale of [50, 5]) {
      const ctx = viewportContext(doc, { ...vp!, scale });
      expect((ctx.settings.dimText * ctx.settings.annoScale) / scale).toBeCloseTo(3.5);
    }
  });
  it('PDF ma stronę na każdy arkusz, w jego formacie', async () => {
    const [a, b] = [add(), add({ width: 210, height: 297 })];
    const pdf = new TextDecoder('latin1').decode(await writePdf([sheetPage(doc, a), sheetPage(doc, b)], 'Dom'));
    expect(pdf).toContain('/Count 2');
    expect(pdf).toContain('/MediaBox [0 0 1190.551 841.89]');
    expect(pdf).toContain('/MediaBox [0 0 595.276 841.89]');
  });
});

describe('arkusze z innych programów', () => {
  it('wczytuje dwa arkusze z ezdxf z marginesami, warstwami rzutu i arkuszem w calach', () => {
    const buf = readFileSync(new URL('./fixtures/ezdxf_layouts.dxf', import.meta.url));
    const data = readDxf(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) as ArrayBuffer);
    doc.load(data);
    const [plan, cale] = doc.layoutList;
    expect(doc.layoutList.map((l) => l.name)).toEqual(['Plan', 'Cale']);
    expect(plan).toMatchObject({ width: 420, height: 297, frame: false });
    const [a, b] = vps(plan!);
    // Papier zaczyna się w rogu pola wydruku, więc wszystko przesuwa się o marginesy 15 i 7 mm.
    expect(a).toMatchObject({ p: { x: 165, y: 107 }, w: 200, h: 100, center: { x: 5000, y: 2500 }, scale: 50, hidden: ['Meble'] });
    expect(b).toMatchObject({ scale: 0.5, center: { x: 12, y: 34 }, hidden: [] });
    expect([...doc.entitiesOf(plan!.id).values()].find((e) => e.type === 'text')).toMatchObject({ text: 'Opis na papierze', p: { x: 35, y: 17 }, h: 5 });
    // Arkusz w calach: 11 × 8,5 cala, okno 4 × 2 cale, widok o wysokości 2540 mm → 1:50.
    expect(cale!.width).toBeCloseTo(279.4);
    expect(vps(cale!)[0]!.scale).toBeCloseTo(50);
    expect(vps(cale!)[0]!.w).toBeCloseTo(101.6);
  });
});

describe('zapis arkuszy', () => {
  const rich = (): Drawing => {
    const d = new Drawing();
    sampleDrawing(d);
    d.transact('arkusze', (tx) => {
      for (const id of [...d.layouts.keys()]) tx.removeLayout(id);
      const a = addLayout(d, tx, { title: 'Kołnierz – zestawienie', author: 'J. Żak', date: '2026-12-23' });
      tx.add({ ...viewportDraft({ x: 30, y: 60, w: 80, h: 60 }, { scale: 0.5, center: v(200, 48) }), hidden: ['Wymiary', 'Osie'], border: true, layer: 'Opis' }, a.id);
      tx.add({ type: 'text', p: v(40, 50), text: 'Szczegół B, skala 2:1', h: 3.5, rot: 0, ha: 'left', va: 'base' }, a.id);
      const b = addLayout(d, tx, { width: 210, height: 297, frame: false, name: 'Tylko widok' });
      tx.add({ type: 'dim', kind: 'linear', a: v(10, 10), b: v(60, 10), at: v(60, 20), angle: 0 }, b.id);
    });
    return d;
  };
  it('format własny: arkusze wracają bez zmian, a pliki w wersji 1 dostają pustą listę', () => {
    const d = rich();
    const again = new Drawing();
    again.load(parse(save(d)));
    expect(snapshot(again)).toEqual(snapshot(d));
    expect(parse('{"format":"cad-lite","version":1,"entities":[]}').layouts).toEqual([]);
  });
  it('DXF: arkusze, rzuty, warstwy rzutu i ramka wracają takie same', () => {
    const d = rich();
    const back = readDxf(writeDxf(d));
    expect(back.notes).toEqual([]);
    const strip = (x: unknown): unknown => JSON.parse(JSON.stringify(x, (k, val) => (k === 'id' || k === 'order' ? undefined : typeof val === 'number' ? Number(val.toFixed(6)) : val)));
    expect(strip(back.layouts)).toEqual(strip(snapshot(d).layouts));
    expect(back.layers.map((l) => l.name)).toEqual([...d.layers.keys()]);
    expect(back.entities).toHaveLength(d.entitiesOf(MODEL).size);
  });
  it('DXF: ramka zmieniona w innym programie zostaje jako zwykłe obiekty', () => {
    const d = rich();
    const back = readDxf(writeDxf(d).replace(/\r\n1\r\nJ\. \\U\+017Bak/, '\r\n1\r\nA. Nowa'));
    const [first] = back.layouts;
    expect(first!.frame).toBe(false);
    expect(first!.entities.some((e) => e.type === 'text' && e.text === 'A. Nowa')).toBe(true);
  });
  it('DXF bez arkuszy nie tworzy ich przy imporcie', () => {
    expect(readDxf(writeDxf(doc)).layouts).toEqual([]);
  });
});
