import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { COMMANDS } from '../src/commands';
import { holdPictures } from '../src/commands/images';
import { Drawing } from '../src/document/document';
import { boundsOf } from '../src/document/entity';
import { addLayout } from '../src/document/layout';
import { fillPictures, imageDraft, missingPictures, swapPicture, withPictures } from '../src/document/pictures';
import type { Draft, Entity, ImageEnt, Picture } from '../src/document/types';
import { v } from '../src/geometry/vec';
import { CommandManager, Selection } from '../src/interaction/command';
import { gripsOf } from '../src/interaction/grips';
import { findSnap } from '../src/interaction/snap';
import { View } from '../src/interaction/view';
import { readDxf } from '../src/io/dxfRead';
import { dxfPackage, writeDxf } from '../src/io/dxfWrite';
import { parse, save } from '../src/io/native';
import { layoutPage, sheetPage, writePdf } from '../src/io/plot';

const files = JSON.parse(readFileSync(new URL('fixtures/pictures.json', import.meta.url), 'utf8')) as { png: { file: string }[]; jpeg: Record<string, string> };
const photo: Picture = { name: 'Zdjęcie działki.jpg', mime: 'image/jpeg', data: files.jpeg['zwykły']!, w: 16, h: 8 };
const logo: Picture = { name: 'logo.png', mime: 'image/png', data: files.png[1]!.file, w: 7, h: 11 };
const lost: Picture = { name: 'C:\\Projekty\\Dom\\Plan.PNG', mime: 'image/png', data: null, w: 200, h: 100 };

let doc: Drawing;
let sel: Selection;
let cad: CommandManager;
let log: string[];
let asked: string[];
const add = (...d: Draft[]): Entity[] => doc.transact('t', (tx) => tx.addMany(d));
const images = (d = doc) => [...d.entities.values()].filter((e): e is ImageEnt => e.type === 'image');
const type = (...rows: string[]) => rows.forEach((r) => cad.submit(r));
const loaded = (text: string) => { const d = new Drawing(); d.load(parse(text)); return d; };
const count = (s: string, part: string) => s.split(part).length - 1;

beforeEach(() => {
  doc = new Drawing(); sel = new Selection(doc); log = []; asked = [];
  holdPictures([]);
  const view = new View();
  view.width = 1000; view.height = 700; view.center = v(210, 148); view.scale = 2;
  cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: (a) => asked.push(a), changed: () => {} }, COMMANDS);
});

describe('obraz w rysunku', () => {
  it('zachowuje proporcje pliku i daje się przesuwać, obracać i cofać', () => {
    add(imageDraft(photo, v(10, 20), 100));
    expect(boundsOf(images()[0]!, doc)).toEqual({ minX: 10, minY: 20, maxX: 110, maxY: 70 });
    const before = save(doc);
    sel.replace([images()[0]!.id]);
    type('RO', '10,20', '90');
    const b = boundsOf(images()[0]!, doc);
    [b.minX, b.minY, b.maxX, b.maxY].forEach((n, i) => expect(n).toBeCloseTo([-40, 20, 10, 120][i]!));
    doc.undo();
    expect(save(doc)).toBe(before);
  });

  it('kopie dzielą dane, więc plik zapisuje obraz raz i oddaje te same obiekty', () => {
    add(imageDraft(photo, v(0, 0), 100));
    sel.replace([images()[0]!.id]);
    type('CO', '0,0', '200,0', '');
    expect(images()).toHaveLength(2);
    expect(images()[1]!.picture).toBe(images()[0]!.picture);
    const text = save(doc);
    expect(count(text, photo.data!)).toBe(1);
    expect(JSON.parse(text).version).toBe(5);
    const back = loaded(text);
    expect(images(back)).toEqual(images());
    expect(images(back)[1]!.picture).toBe(images(back)[0]!.picture);
  });

  it('rysunek bez obrazów zapisuje się w starszej wersji, a obraz z zepsutymi danymi jest pomijany', () => {
    add({ type: 'line', a: v(0, 0), b: v(1, 1) });
    expect(JSON.parse(save(doc)).version).toBe(2);
    add(imageDraft(photo, v(0, 0), 100));
    const raw = JSON.parse(save(doc));
    raw.pictures[0].data = '<script>';
    expect(loaded(JSON.stringify(raw)).entities.size).toBe(1);
  });

  it('narożnik zmienia wielkość bez zniekształcenia, a przeciwległy stoi', () => {
    const [e] = add(imageDraft(photo, v(0, 0), 100));
    const grip = gripsOf(e!).find((g) => g.p.x === 100 && g.p.y === 50)!;
    const next = grip.move(v(200, 100)) as ImageEnt;
    expect([next.p, next.u, next.v]).toEqual([v(0, 0), v(200, 0), v(0, 100)]);
  });

  it('przyciąga narożnikiem', () => {
    add(imageDraft(photo, v(0, 0), 100));
    expect(findSnap(doc, v(99, 51), 1, { modes: new Set(['end']) })?.p).toEqual(v(100, 50));
  });
});

describe('wstawianie', () => {
  it('bez wybranego pliku komenda prosi interfejs o plik i nie zostawia śladu', () => {
    type('OBRAZ');
    expect(asked).toEqual(['image']);
    expect(cad.active).toBeNull();
    expect(doc.canUndo).toBe(false);
  });

  it('pyta o róg i szerokość każdego obrazu; Enter przyjmuje proponowaną', () => {
    holdPictures([photo, logo]);
    type('OBRAZ', '10,20', '160', '300,0', '');
    const [a, b] = images();
    expect([a!.p, a!.u, a!.v]).toEqual([v(10, 20), v(160, 0), v(0, 80)]);
    expect(b!.picture).toBe(logo);
    expect(b!.u.x).toBeGreaterThan(0);
    expect(b!.v.y / b!.u.x).toBeCloseTo(11 / 7);
    // Wybrany plik jest jednorazowy: następne wywołanie znów pyta o plik.
    type('OBRAZ');
    expect(asked).toEqual(['image']);
  });

  it('skalowanie według wymiaru: dwa punkty na obrazie i prawdziwa odległość', () => {
    add(imageDraft(photo, v(0, 0), 100));
    sel.replace([images()[0]!.id]);
    type('KALIBRUJ', '10,10', '60,10', '500');
    const [e] = images();
    expect(e!.u.x).toBeCloseTo(1000);
    // Pierwszy wskazany punkt nie ucieka spod kursora.
    expect(e!.p.x).toBeCloseTo(-90);
    expect(e!.p.y).toBeCloseTo(-90);
    expect(e!.v.y).toBeCloseTo(500);
  });
});

describe('PDF', () => {
  const opts = { paper: 'A4', landscape: true, scale: 1, center: v(50, 25), mono: false, frame: false, title: '', author: '', date: '' };
  const latin = (b: Uint8Array) => new TextDecoder('latin1').decode(b);

  it('obraz trafia na stronę w skali, pod liniami, przycięty do pola', () => {
    add({ type: 'line', a: v(0, 0), b: v(100, 0) }, imageDraft(photo, v(0, 0), 100));
    const page = layoutPage(doc, opts);
    expect(page.images).toHaveLength(1);
    const [a, b, c, d] = page.images[0]!.m;
    [a, b, c, d].forEach((n, i) => expect(n).toBeCloseTo([100, 0, 0, 50][i]!));
    // Obrys obrazu widać na ekranie, ale nie na wydruku.
    expect(page.lines).toHaveLength(1);
  });

  it('ten sam obraz na dwóch stronach jest w pliku raz, a przezroczystość i wyblaknięcie są zapisane', async () => {
    doc.transact('a', (tx) => {
      const s = addLayout(doc, tx, { title: '', author: '', date: '' });
      const t = addLayout(doc, tx, { title: '', author: '', date: '' });
      for (const l of [s, t]) tx.add({ ...imageDraft(logo, v(10, 10), 30), fade: 0.6 } as Draft, l.id);
    });
    const pdf = latin(await writePdf(doc.layoutList.map((l) => sheetPage(doc, l)), 'x'));
    expect(count(pdf, '/Subtype /Image')).toBe(2); // obraz i jego maska
    expect(count(pdf, '/SMask')).toBe(1);
    expect(pdf).toContain('/ca 0.4');
    expect(count(pdf, '/XObject <<')).toBe(2);
  });

  it('obraz bez pliku nie psuje wydruku', async () => {
    add(imageDraft(lost, v(0, 0), 100));
    const page = layoutPage(doc, opts);
    expect(page.images).toHaveLength(0);
    expect(latin(await writePdf([page], 'x'))).not.toContain('/Image');
  });
});

describe('DXF', () => {
  it('obraz wraca w tym samym miejscu, a paczka zawiera jego plik', () => {
    add({ type: 'image', picture: photo, p: v(5, 6), u: v(60, 80), v: v(-40, 30), fade: 0.5 }, imageDraft(photo, v(300, 0), 20), imageDraft(logo, v(0, 0), 14));
    const list = dxfPackage(doc, 'Dom');
    expect(list.map((e) => e.name)).toEqual(['Dom.dxf', 'Zdjecie dzialki.jpg', 'logo.png']);
    expect(Buffer.from(list[1]!.data).toString('base64')).toBe(photo.data);
    const data = readDxf(list[0]!.data.buffer as ArrayBuffer);
    const got = data.entities.filter((e): e is ImageEnt => e.type === 'image');
    expect(got).toHaveLength(3);
    const [a, b, c] = got;
    for (const [p, q] of [[a!.p, v(5, 6)], [a!.u, v(60, 80)], [a!.v, v(-40, 30)]] as const) { expect(p.x).toBeCloseTo(q.x); expect(p.y).toBeCloseTo(q.y); }
    expect(a!.fade).toBeCloseTo(0.5);
    expect(a!.picture).toMatchObject({ name: 'Zdjecie dzialki.jpg', data: null, w: 16, h: 8 });
    expect(b!.picture).toBe(a!.picture);
    expect(c!.picture.name).toBe('logo.png');
    doc.load(data);
    expect(missingPictures(doc)).toEqual(['Zdjecie dzialki.jpg', 'logo.png']);
  });

  it('dwa różne obrazy o tej samej nazwie dostają różne pliki, a brakujący zachowuje swoją ścieżkę', () => {
    add(imageDraft(logo, v(0, 0), 10), imageDraft({ ...photo, name: 'LOGO.png' }, v(20, 0), 10), imageDraft({ ...logo, name: 'Logo.PNG' }, v(30, 0), 10), imageDraft(lost, v(40, 0), 10));
    const names = dxfPackage(doc, 'Dom').map((e) => e.name.toLowerCase());
    expect(names).toHaveLength(4);
    expect(new Set(names).size).toBe(4);
    // Rozszerzenie wynika z zawartości, a nie z nazwy.
    expect(names[2]).toMatch(/\.jpg$/);
    expect(writeDxf(doc)).toContain(lost.name);
  });

  it('rysunek bez obrazów daje paczkę z samym DXF bez śladu obrazów', () => {
    add({ type: 'line', a: v(0, 0), b: v(1, 1) });
    expect(dxfPackage(doc, 'Dom')).toHaveLength(1);
    expect(writeDxf(doc)).not.toContain('IMAGE');
  });

  it('obrazy w bloku i na arkuszu też przechodzą', () => {
    doc.transact('b', (tx) => {
      tx.setBlock({ name: 'Tabela', base: v(0, 0), entities: [{ ...imageDraft(logo, v(1, 2), 7), id: 900, layer: '0', color: null, linetype: null, weight: null } as Entity] });
      tx.add({ type: 'insert', block: 'Tabela', p: v(0, 0), sx: 1, sy: 1, rot: 0 });
      const s = addLayout(doc, tx, { title: '', author: '', date: '' });
      tx.add(imageDraft(photo, v(10, 10), 40), s.id);
    });
    const back = new Drawing();
    back.load(readDxf(writeDxf(doc)));
    const inBlock = back.blocks.get('Tabela')!.entities[0] as ImageEnt;
    expect([inBlock.type, inBlock.picture.name]).toEqual(['image', 'logo.png']);
    const sheet = [...back.entitiesOf(back.layoutList[0]!.id).values()].find((e): e is ImageEnt => e.type === 'image')!;
    expect(sheet.u.x).toBeCloseTo(40);
    const out = process.env['CADLITE_OUT'];
    if (out) { mkdirSync(out, { recursive: true }); writeFileSync(`${out}/obrazy.dxf`, writeDxf(doc)); }
  });
});

describe('brakujące pliki', () => {
  it('uzupełnia je według nazwy we wszystkich miejscach, także w blokach, w jednym kroku cofania', () => {
    doc.transact('b', (tx) => {
      tx.setBlock({ name: 'B', base: v(0, 0), entities: [{ ...imageDraft(lost, v(0, 0), 7), id: 901, layer: '0', color: null, linetype: null, weight: null } as Entity] });
      tx.addMany([imageDraft(lost, v(0, 0), 50), imageDraft({ ...lost, name: 'inny.png' }, v(0, 0), 50)]);
    });
    expect(missingPictures(doc)).toEqual(['Plan.PNG', 'inny.png']);
    const before = save(doc);
    const found: Picture = { ...logo, name: 'plan.png' };
    expect(doc.transact('Pliki obrazów', (tx) => fillPictures(doc, tx, [found, { ...photo }]))).toEqual([found]);
    expect(images()[0]!.picture).toBe(found);
    // Miejsce na rysunku się nie zmienia, nawet gdy plik ma inne proporcje.
    expect(images()[0]!.u).toEqual(v(50, 0));
    expect((doc.blocks.get('B')!.entities[0] as ImageEnt).picture).toBe(found);
    expect(missingPictures(doc)).toEqual(['inny.png']);
    doc.undo();
    expect(save(doc)).toBe(before);
  });

  it('przyjmuje ten sam plik z innym rozszerzeniem, np. TIFF zapisany jako PNG', () => {
    add(imageDraft({ ...lost, name: 'X:/skan.tif' }, v(0, 0), 50));
    const data = withPictures(parse(save(doc)), [{ ...logo, name: 'skan.png' }]);
    expect((data.entities[0] as ImageEnt).picture.data).toBe(logo.data);
  });

  it('zamiana pliku zostawia szerokość i dopasowuje wysokość we wszystkich kopiach', () => {
    add(imageDraft(photo, v(0, 0), 100), imageDraft(photo, v(200, 0), 50), imageDraft(logo, v(0, 200), 7));
    doc.transact('z', (tx) => swapPicture(doc, tx, photo, { ...logo, w: 10, h: 10 }));
    expect(images().map((e) => [e.u.x, e.v.y])).toEqual([[100, 100], [50, 50], [7, 11]]);
  });
});
