import type { Path } from '../geometry/curves';
import { type Vec3, apply3 } from '../geometry/mat3d';
import { type Vec, DEG, TAU, add, dist, dot, len, mul, normAngle, perp, polar, sub } from '../geometry/vec';
import { boxOf, isEmpty } from '../geometry/bbox';
import { STACK, dimRuns, dimShape, dimValue, nominal } from '../document/dimension';
import { tolRuns } from '../document/tolerance';
import { isMark } from '../document/finish';
import { isDatum, isFrame } from '../document/gtol';
import { leaderShape, leaderSide } from '../document/leader';
import type { Drawing } from '../document/document';
import { type Context, explode } from '../document/entity';
import { interiorPoint, loopSources } from '../document/hatch';
import { layoutFrame, viewportFactor } from '../document/layout';
import { baseName, picturesOf } from '../document/pictures';
import { LINE_SPACING } from '../document/strokeFont';
import { type BlockDef, DEFAULT_LAYER, type DimEnt, type Settings, type Entity, type HatchEnt, type HoleTableEnt, type Layout, MODEL, type Units, paperMm, paperUnit, type Shape, type SolidEnt, type ImageEnt, type Picture, type Draft, type LeaderEnt, type PartsEnt } from '../document/types';
import { HATCHES, LINETYPES } from '../render/patterns';
import { colorToAci } from './aci';
import { fromBase64 } from './base64';
import type { ZipEntry } from './zip';

/** Nazwa, pod którą program zapisuje własne dane rozszerzone. */
export const APP = 'CADLITE';
/** Nazwa z plików zapisanych przed zmianą nazwy programu. */
export const OLD_APP = 'KRESKA';
/** Znak ramki arkusza w danych rozszerzonych. */
export const FRAME_MARK = 'RAMKA';
/** Znaki naszych odnośników: na obiekcie LEADER i na dołożonych do niego kółkach i kropkach. */
export const LEADER_MARK = 'ODNOSNIK';
export const LEADER_PART = 'ODNOSNIK-CZESC';
/** Znak wstawienia, które jest wykazem części; po nim idzie treść wykazu. */
export const PARTS_MARK = 'WYKAZ';
export const NO_PLOT = 'Defpoints';
const INSUNITS: Record<Units, number> = { mm: 4, cm: 5, m: 6, in: 1, ft: 2 };
/** Dopuszczalne grubości linii w DXF, w setnych milimetra. */
const LW = [0, 5, 9, 13, 15, 18, 20, 25, 30, 35, 40, 50, 53, 60, 70, 80, 90, 100, 106, 120, 140, 158, 200, 211];

/**
 * Zapis DXF w wersji R2004 (AC1018): najstarsza z kolorem 24-bitowym, czytana przez praktycznie każdy program.
 * Plik jest czystym ASCII, a polskie litery idą jako \U+XXXX, więc strona kodowa nie ma znaczenia.
 */
export function writeDxf(doc: Drawing): string {
  return new Writer(doc).write();
}

/** DXF nie przechowuje obrazów, tylko nazwy plików, więc paczka zawiera rysunek i obrazy obok niego. */
export function dxfPackage(doc: Drawing, name: string): ZipEntry[] {
  const pictures = [...pictureFiles(doc)].filter(([p]) => p.data).map(([p, file]) => ({ name: file, data: fromBase64(p.data!) }));
  return [{ name: `${name}.dxf`, data: new TextEncoder().encode(writeDxf(doc)) }, ...pictures];
}

/** Nazwy plików obrazów: bez polskich liter, bo nie każdy program je odczyta, i bez powtórzeń. */
function pictureFiles(doc: Drawing): Map<Picture, string> {
  const out = new Map<Picture, string>();
  const used = new Set<string>();
  for (const p of picturesOf(doc)) {
    // Brakujący plik zachowuje ścieżkę z oryginału, żeby nadal dało się go odnaleźć.
    if (!p.data) { out.set(p, p.name); continue; }
    const plain = baseName(p.name).replace(/\.[^.]*$/, '').replace(/ł/g, 'l').replace(/Ł/g, 'L').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w .-]/g, '_').trim() || 'obraz';
    const ext = p.mime === 'image/png' ? 'png' : 'jpg';
    let file = `${plain}.${ext}`;
    for (let n = 2; used.has(file.toLowerCase()); n++) file = `${plain}-${n}.${ext}`;
    used.add(file.toLowerCase());
    out.set(p, file);
  }
  return out;
}

class Writer {
  private out: string[] = [];
  private next = 0x100;
  /** Uchwyty rekordów BLOCK_RECORD według nazwy. */
  private readonly records = new Map<string, string>();
  private dimBlocks: { name: string; def: BlockDef }[] = [];
  private dimNames = new Map<DimEnt, string>();
  private readonly layerHandles = new Map<string, string>();
  /** Uchwyty obiektów, do których ktoś się odwołuje, i kreskowania zależne od każdego obrysu. */
  private readonly known = new Map<number, string>();
  private readonly dependants = new Map<number, number[]>();
  private readonly siblings = new Map<number, { list: ReadonlyMap<number, Entity>; ctx: Context }>();
  private readonly sheets: SheetOut[];
  /** Definicje obrazów i ich użycia; każde użycie ma w sekcji OBJECTS swój obiekt pośredni. */
  private readonly pictures = new Map<Picture, { file: string; def: string; uses: { image: string; reactor: string }[] }>();

  constructor(private readonly doc: Drawing) {
    // Każdy plik ma co najmniej jeden arkusz, bo tego oczekują inne programy; pusty przy imporcie pomijamy.
    const list = doc.layoutList;
    const blank: Layout = { id: -1, name: 'Layout1', order: 1, width: 420, height: 297, frame: false, title: '', author: '', date: '' };
    this.sheets = (list.length ? list : [blank]).map((layout, i) => ({
      layout, block: i ? `*Paper_Space${i - 1}` : '*Paper_Space', handle: this.handle(), viewport: this.handle(),
      entities: list.length ? [...doc.entitiesOf(layout.id).values()].sort((a, b) => a.id - b.id) : [],
    }));
  }

  private handle(): string { return (this.next++).toString(16).toUpperCase(); }
  private g(code: number, value: string | number): void {
    let s = value;
    if (typeof s === 'number') s = Number.isInteger(s) ? String(s) : String(Number(s.toPrecision(16)));
    this.out.push(String(code), s);
  }
  private real(code: number, n: number): void {
    const s = String(Number((Object.is(n, -0) ? 0 : n).toPrecision(16)));
    this.out.push(String(code), /[.e]/.test(s) ? s : `${s}.0`);
  }
  private pt(code: number, p: Vec): void { this.real(code, p.x); this.real(code + 10, p.y); this.real(code + 20, 0); }

  write(): string {
    const { doc } = this;
    // Wymiary dostają anonimowe bloki *D z gotowym wyglądem, bo tego oczekują inne programy.
    let n = 1;
    const collect = (list: Iterable<Entity>, ctx: Context) => {
      for (const e of list) {
        if (e.type === 'parts' || e.type === 'holes') { this.markBlock(e, e.p, e.type === 'parts' ? 'WYKAZ' : 'OTWORY', ctx); continue; }
        const symbol = isMark(e) ? 'CHROPOWATOSC' : isFrame(e) ? 'RAMKA' : isDatum(e) ? 'BAZA' : null;
        if (symbol) { const s = e as LeaderEnt; this.markBlock(s, s.tips[0]!, symbol, ctx); continue; }
        if (e.type !== 'dim') continue;
        const name = `*D${n++}`;
        this.dimNames.set(e, name);
        const parts = (explode(e, ctx) ?? []).map((d, i) => ({ layer: e.layer, color: null, linetype: null, weight: null, ...d, id: -1 - i }) as Entity);
        this.dimBlocks.push({ name, def: { name, base: { x: 0, y: 0 }, entities: parts } });
      }
    };
    const base = doc.contextOf(MODEL);
    collect(doc.entitiesOf(MODEL).values(), base);
    for (const b of doc.blocks.values()) collect(b.entities, base);
    for (const s of this.sheets) collect(s.entities, doc.contextOf(s.layout.id));

    // Kreskowanie i jego obrys wskazują na siebie nawzajem, więc uchwyty muszą być znane przed zapisem.
    const link = (list: ReadonlyMap<number, Entity>, ctx: Context) => {
      for (const h of list.values()) {
        if (h.type !== 'hatch' || !h.assoc) continue;
        this.siblings.set(h.id, { list, ctx });
        this.known.set(h.id, this.handle());
        for (const id of h.assoc) {
          if (!this.known.has(id)) this.known.set(id, this.handle());
          this.dependants.set(id, [...(this.dependants.get(id) ?? []), h.id]);
        }
      }
    };
    link(doc.entitiesOf(MODEL), base);
    for (const b of doc.blocks.values()) link(new Map(b.entities.map((e) => [e.id, e])), base);
    for (const s of this.sheets) link(new Map(s.entities.map((e) => [e.id, e])), doc.contextOf(s.layout.id));

    this.header();
    for (const [p, file] of pictureFiles(doc)) this.pictures.set(p, { file, def: this.handle(), uses: [] });
    this.g(0, 'SECTION'); this.g(2, 'CLASSES');
    // Obrazy nie należą do podstawowych typów DXF, więc plik musi opisać ich klasy.
    if (this.pictures.size) for (const [name, cls, flags, entity] of [['IMAGE', 'AcDbRasterImage', 2175, 1], ['IMAGEDEF', 'AcDbRasterImageDef', 0, 0], ['IMAGEDEF_REACTOR', 'AcDbRasterImageDefReactor', 1, 0]] as const) {
      this.g(0, 'CLASS'); this.g(1, name); this.g(2, cls); this.g(3, 'ISM'); this.g(90, flags); this.g(91, 0); this.g(280, 0); this.g(281, entity);
    }
    this.g(0, 'ENDSEC');
    this.tables();
    this.blocks();
    this.g(0, 'SECTION'); this.g(2, 'ENTITIES');
    const model = this.records.get('*Model_Space')!;
    for (const e of doc.entitiesOf(MODEL).values()) this.entity(e, model);
    // Zawartość pierwszego arkusza leży w sekcji ENTITIES, pozostałych w ich blokach.
    this.sheet(this.sheets[0]!);
    this.g(0, 'ENDSEC');
    this.objects();
    this.g(0, 'EOF');
    // Zapas uchwytów znamy dopiero teraz.
    return `${this.out.join('\r\n').replace('@SEED@', this.handle())}\r\n`;
  }

  /** Wykaz i znak chropowatości idą do pliku jako bloki z linii i tekstów, więc w każdym programie wyglądają tak samo i są jednym obiektem. */
  private markBlock(e: PartsEnt | HoleTableEnt | LeaderEnt, base: Vec, prefix: string, ctx: Context): void {
    let k = 1;
    const taken = (n: string) => [...this.doc.blocks.keys(), ...this.dimBlocks.map((b) => b.name)].some((x) => x.toUpperCase() === n);
    while (taken(`${prefix}_${k}`)) k++;
    const name = `${prefix}_${k}`;
    const entities = (explode(e, ctx) ?? []).map((d, i) => ({ ...d, layer: '0', color: null, linetype: null, id: -1 - i }) as Entity);
    this.dimBlocks.push({ name, def: { name, base, entities } });
    this.markNames.set(e, name);
  }
  private readonly markNames = new Map<Entity, string>();

  private parts(e: PartsEnt | HoleTableEnt, owner: string): void {
    const { id, layer, color, linetype, weight } = e;
    this.entity({ id, layer, color, linetype, weight, type: 'insert', block: this.markNames.get(e)!, p: e.p, sx: 1, sy: 1, rot: 0 }, owner);
    // Rzuty wracają z DXF jako zwykłe linie, więc tabela otworów nie miałaby za czym iść i zostaje blokiem.
    if (e.type === 'holes') return;
    const { cols, rows, up, dock, size } = e;
    this.markData({ cols, rows, up, dock, size });
  }

  /** Znak chropowatości, ramka tolerancji albo baza. */
  private symbol(e: LeaderEnt, owner: string): void {
    const { id, layer, color, linetype, weight, tips, at, text, end, side, size, look, finish, frame, datum } = e;
    this.entity({ id, layer, color, linetype, weight, type: 'insert', block: this.markNames.get(e)!, p: tips[0]!, sx: 1, sy: 1, rot: 0 }, owner);
    this.markData({ tips, at, text, end, side, size, look, finish, frame, datum });
  }

  /** Treść, po której nasz import odtworzy obiekt z bloku. */
  private markData(what: object): void {
    const data = JSON.stringify(what).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
    // Dane rozszerzone jednego obiektu mają limit 16 KB; bardzo długi wykaz wróci jako zwykły blok.
    if (data.length > 14000) return;
    this.g(1001, APP); this.g(1000, PARTS_MARK);
    for (let i = 0; i < data.length; i += 240) this.g(1000, `|${data.slice(i, i + 240)}|`);
  }

  private header(): void {
    const settings = this.doc.modelSettings;
    const ext = this.doc.extents(MODEL);
    const u = paperUnit(settings);
    this.g(0, 'SECTION'); this.g(2, 'HEADER');
    const v = (name: string, fn: () => void) => { this.g(9, name); fn(); };
    v('$ACADVER', () => this.g(1, 'AC1018'));
    v('$DWGCODEPAGE', () => this.g(3, 'ANSI_1250'));
    v('$INSBASE', () => this.pt(10, { x: 0, y: 0 }));
    if (ext && !isEmpty(ext)) {
      v('$EXTMIN', () => this.pt(10, { x: ext.minX, y: ext.minY }));
      v('$EXTMAX', () => this.pt(10, { x: ext.maxX, y: ext.maxY }));
    }
    v('$LTSCALE', () => this.real(40, u));
    v('$TEXTSTYLE', () => this.g(7, 'Standard'));
    v('$CLAYER', () => this.g(8, tableName(settings.currentLayer)));
    const pm = paperMm(settings.units);
    v('$DIMSCALE', () => this.real(40, u * pm));
    v('$DIMASZ', () => this.real(40, settings.dimArrow / pm));
    v('$DIMTXT', () => this.real(40, settings.dimText / pm));
    v('$DIMSTYLE', () => this.g(2, 'Standard'));
    v('$DIMDEC', () => this.g(70, settings.decimals));
    v('$DIMDSEP', () => this.g(70, settings.comma ? 44 : 46));
    v('$TILEMODE', () => this.g(70, 1));
    v('$PSLTSCALE', () => this.g(70, settings.ltPaper === false ? 0 : 1));
    v('$MEASUREMENT', () => this.g(70, pm === 1 ? 1 : 0));
    v('$INSUNITS', () => this.g(70, INSUNITS[settings.units]));
    v('$LWDISPLAY', () => this.g(290, 1));
    v('$HANDSEED', () => this.g(5, '@SEED@'));
    this.g(0, 'ENDSEC');
  }

  private table(name: string, count: number, body: (owner: string) => void): void {
    const h = this.handle();
    this.g(0, 'TABLE'); this.g(2, name); this.g(5, h); this.g(330, '0'); this.g(100, 'AcDbSymbolTable'); this.g(70, count);
    body(h);
    this.g(0, 'ENDTAB');
  }

  private record(type: string, owner: string, cls: string, name: string, code = 5): string {
    const h = this.handle();
    this.g(0, type); this.g(code, h); this.g(330, owner); this.g(100, 'AcDbSymbolTableRecord'); this.g(100, cls); this.g(2, tableName(name));
    return h;
  }

  private tables(): void {
    const { doc } = this;
    const settings = doc.modelSettings;
    const ext = doc.extents(MODEL) ?? { minX: 0, minY: 0, maxX: 420, maxY: 297 };
    this.g(0, 'SECTION'); this.g(2, 'TABLES');

    this.table('VPORT', 1, (o) => {
      this.record('VPORT', o, 'AcDbViewportTableRecord', '*Active');
      const two = (c: number, x: number, y: number) => { this.real(c, x); this.real(c + 10, y); };
      this.g(70, 0);
      two(10, 0, 0); two(11, 1, 1);
      two(12, (ext.minX + ext.maxX) / 2, (ext.minY + ext.maxY) / 2);
      two(13, 0, 0); two(14, 10, 10); two(15, 10, 10);
      this.pt(16, { x: 0, y: 0 }); this.out[this.out.length - 1] = '1.0';
      this.pt(17, { x: 0, y: 0 });
      this.real(40, Math.max(ext.maxY - ext.minY, (ext.maxX - ext.minX) / 1.6, 1) * 1.1);
      this.real(41, 1.6); this.real(42, 50);
      for (const [c, n] of [[43, 0], [44, 0], [50, 0], [51, 0]] as const) this.real(c, n);
      for (const [c, n] of [[71, 0], [72, 1000], [73, 1], [74, 3], [75, 0], [76, 0], [77, 0], [78, 0]] as const) this.g(c, n);
    });

    const types = Object.entries(LINETYPES).filter(([k]) => k !== 'CONTINUOUS');
    // Wzory wczytane z pliku mają własną jednostkę, a LTSCALE jest w pliku jeden, więc przeliczamy długości.
    const k = (settings.ltScale ?? 1) / paperUnit(settings);
    const own = [...doc.linetypes.values()].map((t) => [t.name, t.label, t.dashes.map((d) => d * k)] as const);
    const taken = new Set(own.map(([n]) => n));
    this.table('LTYPE', types.length + own.length + 3 - types.filter(([n]) => taken.has(n)).length, (o) => {
      for (const [name, label, dashes] of [['ByBlock', '', []], ['ByLayer', '', []], ['Continuous', 'Solid line', []], ...types.filter(([n]) => !taken.has(n)).map(([n, t]) => [n, t.label, t.dashes] as const), ...own] as [string, string, readonly number[]][]) {
        this.record('LTYPE', o, 'AcDbLinetypeTableRecord', linetypeName(name));
        this.g(70, 0); this.g(3, encode(label)); this.g(72, 65); this.g(73, dashes.length);
        this.real(40, dashes.reduce((s, d) => s + Math.abs(d), 0));
        for (const d of dashes) { this.real(49, d); this.g(74, 0); }
      }
    });

    // Niedrukowane obrysy rzutów trafiają na Defpoints, warstwę, której programy CAD nie drukują.
    const layers = [...doc.layers.values()];
    if (!doc.layers.has(NO_PLOT) && this.sheets.some((s) => s.entities.some((e) => e.type === 'viewport' && !e.border))) layers.push({ ...DEFAULT_LAYER, name: NO_PLOT, print: false });
    this.table('LAYER', layers.length, (o) => {
      for (const l of layers) {
        this.layerHandles.set(l.name, this.record('LAYER', o, 'AcDbLayerTableRecord', l.name));
        this.g(70, l.locked ? 4 : 0);
        this.g(62, l.visible ? colorToAci(l.color) : -colorToAci(l.color));
        if (l.color !== 'fg') this.g(420, Number.parseInt(l.color.slice(1), 16));
        this.g(6, linetypeName(l.linetype));
        this.g(290, l.print ? 1 : 0);
        this.g(370, lineweight(l.weight));
        this.g(390, 'F');
      }
    });

    this.table('STYLE', 1, (o) => {
      this.record('STYLE', o, 'AcDbTextStyleTableRecord', 'Standard');
      this.g(70, 0); this.real(40, 0); this.real(41, 1); this.real(50, 0); this.g(71, 0); this.real(42, 2.5); this.g(3, 'isocp.shx'); this.g(4, '');
    });
    this.table('VIEW', 0, () => {});
    this.table('UCS', 0, () => {});
    this.table('APPID', 2, (o) => { for (const n of ['ACAD', APP]) { this.record('APPID', o, 'AcDbRegAppTableRecord', n); this.g(70, 0); } });

    const h = this.handle();
    this.g(0, 'TABLE'); this.g(2, 'DIMSTYLE'); this.g(5, h); this.g(330, '0'); this.g(100, 'AcDbSymbolTable'); this.g(70, 1); this.g(100, 'AcDbDimStyleTable'); this.g(71, 1);
    this.record('DIMSTYLE', h, 'AcDbDimStyleTableRecord', 'Standard', 105);
    this.g(70, 0);
    const pm = paperMm(settings.units);
    this.real(40, paperUnit(settings) * pm); this.real(41, settings.dimArrow / pm); this.real(42, 1 / pm); this.real(44, 2 / pm);
    this.g(73, 0); this.g(74, 0); this.g(77, 1); this.real(140, settings.dimText / pm); this.real(147, 1 / pm);
    this.g(78, 8); this.g(271, settings.decimals); this.g(278, settings.comma ? 44 : 46);
    this.g(0, 'ENDTAB');

    this.modelLayout = this.handle();
    const layouts = new Map([['*Model_Space', this.modelLayout], ...this.sheets.map((s) => [s.block, s.handle] as const)]);
    const names = ['*Model_Space', ...this.sheets.map((s) => s.block), ...doc.blocks.keys(), ...this.dimBlocks.map((b) => b.name)];
    this.table('BLOCK_RECORD', names.length, (o) => {
      for (const n of names) {
        this.records.set(n, this.record('BLOCK_RECORD', o, 'AcDbBlockTableRecord', n));
        this.g(340, layouts.get(n) ?? '0');
      }
    });
    this.g(0, 'ENDSEC');
  }

  private modelLayout = '';

  private blocks(): void {
    this.g(0, 'SECTION'); this.g(2, 'BLOCKS');
    const origin = { x: 0, y: 0 };
    const all: BlockDef[] = [
      { name: '*Model_Space', base: origin, entities: [] }, ...this.sheets.map((s) => ({ name: s.block, base: origin, entities: [] })),
      ...this.doc.blocks.values(), ...this.dimBlocks.map((b) => b.def),
    ];
    for (const b of all) {
      const owner = this.records.get(b.name)!;
      this.g(0, 'BLOCK'); this.g(5, this.handle()); this.g(330, owner); this.g(100, 'AcDbEntity');
      if (b.name.startsWith('*Paper_Space')) this.g(67, 1);
      this.g(8, '0'); this.g(100, 'AcDbBlockBegin');
      this.g(2, tableName(b.name)); this.g(70, /^\*(?!Model_Space|Paper_Space)/i.test(b.name) ? 1 : 0); this.pt(10, b.base); this.g(3, tableName(b.name)); this.g(1, '');
      for (const e of b.entities) this.entity(e, owner);
      const sheet = this.sheets.findIndex((s) => s.block === b.name);
      if (sheet > 0) this.sheet(this.sheets[sheet]!);
      this.g(0, 'ENDBLK'); this.g(5, this.handle()); this.g(330, owner); this.g(100, 'AcDbEntity');
      if (b.name.startsWith('*Paper_Space')) this.g(67, 1);
      this.g(8, '0'); this.g(100, 'AcDbBlockEnd');
    }
    this.g(0, 'ENDSEC');
  }

  private onPaper = false;
  /** Numery obiektów, które powstają dopiero przy zapisie. */
  private loose = -1e9;

  /** Obiekty arkusza: główne okno (wymagane przez format), rzuty, rysunek na papierze i ramka. */
  private sheet(s: SheetOut): void {
    const owner = this.records.get(s.block)!;
    const { layout } = s;
    this.onPaper = true;
    const c = { x: layout.width / 2, y: layout.height / 2 };
    this.window(s.viewport, owner, '0', { p: c, w: layout.width * 1.1, h: layout.height * 1.1, center: c, height: layout.height * 1.1, hidden: [] }, 1);
    let id = 2;
    for (const e of s.entities) {
      if (e.type !== 'viewport') { this.entity(e, owner, layout.id); continue; }
      const factor = viewportFactor(e, this.doc.modelSettings);
      this.window(this.handle(), owner, e.border ? e.layer : NO_PLOT, { p: e.p, w: e.w, h: e.h, center: e.center, height: e.h / factor, hidden: e.hidden }, id++);
      this.g(1001, APP); this.g(1000, encode(e.layer)); this.g(1070, e.border ? 1 : 0);
    }
    const frame = layout.id > 0 ? layoutFrame(this.doc, layout) : [];
    for (const d of frame) {
      this.entity({ color: null, linetype: null, weight: null, ...d, layer: '0', id: 0 } as Entity, owner, layout.id);
      // Po tym znaku nasz import odróżnia ramkę arkusza od zwykłych linii.
      this.g(1001, APP); this.g(1000, FRAME_MARK);
    }
    this.onPaper = false;
  }

  private window(handle: string, owner: string, layer: string, w: { p: Vec; w: number; h: number; center: Vec; height: number; hidden: readonly string[] }, id: number): void {
    this.g(0, 'VIEWPORT'); this.g(5, handle); this.g(330, owner); this.g(100, 'AcDbEntity'); this.g(67, 1); this.g(8, tableName(layer));
    this.g(100, 'AcDbViewport');
    const two = (code: number, p: Vec) => { this.real(code, p.x); this.real(code + 10, p.y); };
    this.pt(10, w.p); this.real(40, w.w); this.real(41, w.h); this.g(68, id); this.g(69, id);
    two(12, w.center); two(13, { x: 0, y: 0 }); two(14, { x: 10, y: 10 }); two(15, { x: 10, y: 10 });
    this.real(16, 0); this.real(26, 0); this.real(36, 1); this.pt(17, { x: 0, y: 0 });
    this.real(42, 50); this.real(43, 0); this.real(44, 0); this.real(45, w.height); this.real(50, 0); this.real(51, 0); this.g(72, 1000);
    for (const name of w.hidden) { const h = this.layerHandles.get(name); if (h) this.g(331, h); }
    this.g(90, 32768 + (id > 1 ? 16384 : 0)); this.g(1, ''); this.g(281, 0); this.g(71, 1); this.g(74, 0);
    this.pt(110, { x: 0, y: 0 }); this.pt(111, { x: 1, y: 0 }); this.pt(112, { x: 0, y: 1 }); this.g(79, 0); this.real(146, 0);
  }

  private common(type: string, e: Entity, owner: string, cls: string | null): void {
    this.g(0, type); this.g(5, this.known.get(e.id) ?? this.handle());
    const hatches = this.dependants.get(e.id);
    if (hatches) { this.g(102, '{ACAD_REACTORS'); for (const h of hatches) this.g(330, this.known.get(h)!); this.g(102, '}'); }
    this.g(330, owner); this.g(100, 'AcDbEntity');
    if (this.onPaper) this.g(67, 1);
    this.g(8, tableName(e.layer));
    if (e.linetype) this.g(6, linetypeName(e.linetype));
    if (e.ltScale) this.real(48, e.ltScale);
    if (e.color) { this.g(62, colorToAci(e.color)); if (e.color !== 'fg') this.g(420, Number.parseInt(e.color.slice(1), 16)); }
    if (e.weight !== null) this.g(370, lineweight(e.weight));
    if (cls) this.g(100, cls);
  }

  private image(e: ImageEnt, owner: string): void {
    const { def, uses } = this.pictures.get(e.picture)!;
    const [image, reactor] = [this.handle(), this.handle()];
    uses.push({ image, reactor });
    this.known.set(e.id, image);
    this.common('IMAGE', e, owner, 'AcDbRasterImage');
    const { w, h } = e.picture;
    this.g(90, 0); this.pt(10, e.p); this.pt(11, mul(e.u, 1 / w)); this.pt(12, mul(e.v, 1 / h)); this.real(13, w); this.real(23, h);
    // Widoczny także po obróceniu i z przezroczystością; przycięcie obejmuje cały obraz.
    this.g(340, def); this.g(70, 1 + 2 + 8); this.g(280, 0); this.g(281, 50); this.g(282, 50); this.g(283, Math.round((e.fade ?? 0) * 100)); this.g(360, reactor);
    this.g(71, 1); this.g(91, 2); this.real(14, -0.5); this.real(24, -0.5); this.real(14, w - 0.5); this.real(24, h - 0.5);
  }

  /** Bryła jako siatka wielościenna; numery wierzchołków są tam 16-bitowe, więc duża siatka dzieli się na części. */
  private mesh(e: SolidEnt, owner: string): void {
    const { pos, idx } = e.shape;
    const shown = visibleEdges(e.shape);
    const key = (i: number) => `${pos[i * 3]},${pos[i * 3 + 1]},${pos[i * 3 + 2]}`;
    for (let from = 0; from < idx.length;) {
      const ids = new Map<string, number>();
      const pts: Vec3[] = [];
      const faces: number[][] = [];
      for (; from < idx.length && pts.length < 32000 && faces.length < 32000; from += 3) {
        const tri = [idx[from]!, idx[from + 1]!, idx[from + 2]!];
        const numbers = tri.map((i) => {
          const k = key(i);
          if (!ids.has(k)) { pts.push(apply3(e.m, pos[i * 3]!, pos[i * 3 + 1]!, pos[i * 3 + 2]!)); ids.set(k, pts.length); }
          return ids.get(k)!;
        });
        if (new Set(numbers).size === 3) faces.push(numbers.map((n, j) => (shown(tri[j]!, tri[(j + 1) % 3]!) ? n : -n)));
      }
      const handle = this.known.get(e.id) ?? this.handle();
      this.known.set(e.id, handle);
      this.common('POLYLINE', e, owner, 'AcDbPolyFaceMesh');
      // Następna część potrzebuje własnego uchwytu.
      this.known.delete(e.id);
      this.g(66, 1); this.pt(10, { x: 0, y: 0 }); this.g(70, 64); this.g(71, pts.length); this.g(72, faces.length);
      const part = (type: string) => { this.g(0, type); this.g(5, this.handle()); this.g(330, handle); this.g(100, 'AcDbEntity'); if (this.onPaper) this.g(67, 1); this.g(8, tableName(e.layer)); };
      for (const p of pts) { part('VERTEX'); this.g(100, 'AcDbVertex'); this.g(100, 'AcDbPolyFaceMeshVertex'); this.real(10, p.x); this.real(20, p.y); this.real(30, p.z); this.g(70, 192); }
      for (const f of faces) { part('VERTEX'); this.g(100, 'AcDbFaceRecord'); this.pt(10, { x: 0, y: 0 }); this.g(70, 128); f.forEach((n, i) => this.g(71 + i, n)); }
      part('SEQEND');
    }
  }

  private entity(e: Entity, owner: string, space = MODEL): void {
    switch (e.type) {
      // Rzuty zapisuje sheet(); poza arkuszem nie mają znaczenia.
      case 'viewport': return;
      case 'solid': this.mesh(e, owner); return;
      // DXF nie zna naszych rzutów, więc trafiają do niego jako zwykłe linie i łuki papieru.
      case 'view': (explode(e, this.doc.contextOf(space)) ?? []).forEach((d) => this.entity({ ...d, id: --this.loose } as Entity, owner, space)); return;
      case 'line': this.common('LINE', e, owner, 'AcDbLine'); this.pt(10, e.a); this.pt(11, e.b); return;
      case 'point': this.common('POINT', e, owner, 'AcDbPoint'); this.pt(10, e.p); return;
      case 'circle': this.common('CIRCLE', e, owner, 'AcDbCircle'); this.pt(10, e.c); this.real(40, e.r); return;
      case 'arc':
        this.common('ARC', e, owner, 'AcDbCircle'); this.pt(10, e.c); this.real(40, e.r);
        this.g(100, 'AcDbArc'); this.real(50, e.a0 / DEG); this.real(51, e.a1 / DEG);
        return;
      case 'ellipse': {
        // DXF wymaga stosunku osi nie większego od 1.
        const flip = e.ratio > 1;
        const major = flip ? mul(perp(e.major), e.ratio) : e.major;
        const turn = flip ? Math.PI / 2 : 0;
        const full = normAngle(e.t1 - e.t0) < 1e-12;
        this.common('ELLIPSE', e, owner, 'AcDbEllipse'); this.pt(10, e.c); this.pt(11, major);
        this.real(210, 0); this.real(220, 0); this.real(230, 1);
        this.real(40, flip ? 1 / e.ratio : e.ratio);
        this.real(41, full ? 0 : normAngle(e.t0 - turn)); this.real(42, full ? TAU : normAngle(e.t1 - turn));
        return;
      }
      case 'polyline':
        this.common('LWPOLYLINE', e, owner, 'AcDbPolyline');
        this.g(90, e.pts.length); this.g(70, e.closed ? 1 : 0); if (!e.pts.some((p) => p.wide)) this.real(43, 0);
        for (const p of e.pts) { this.real(10, p.x); this.real(20, p.y); if (p.wide) { this.real(40, p.wide[0]); this.real(41, p.wide[1]); } if (p.bulge) this.real(42, p.bulge); }
        return;
      case 'leader': if (this.markNames.has(e)) this.symbol(e, owner); else this.leader(e, owner, space); return;
      case 'parts': case 'holes': this.parts(e, owner); return;
      case 'text': {
        const lines = e.text.split('\n');
        if (lines.length > 1 || this.known.has(e.id)) {
          this.common('MTEXT', e, owner, 'AcDbMText');
          // MTEXT zakotwiczony u dołu mierzy od ostatniego wiersza, a nasz tekst od pierwszego.
          const drop = e.va === 'base' ? (lines.length - 1) * LINE_SPACING * e.h : 0;
          this.pt(10, polar(e.p, e.rot - Math.PI / 2, drop)); this.real(40, e.h); this.real(41, 0);
          const col = { left: 1, center: 2, right: 3 }[e.ha];
          this.g(71, col + { top: 0, middle: 3, base: 6 }[e.va]); this.g(72, 1);
          this.g(1, encode(e.text.replace(/[\\{}]/g, (c) => `\\${c}`).replace(/\n/g, '\\P')));
          this.g(7, 'Standard'); this.real(50, e.rot / DEG); this.g(73, 1);
          // Odstęp wierszy: 1,0 w MTEXT to 5/3 wysokości.
          this.real(44, LINE_SPACING / (5 / 3));
          return;
        }
        const plain = e.ha === 'left' && e.va === 'base';
        this.common('TEXT', e, owner, 'AcDbText'); this.pt(10, e.p); this.real(40, e.h); this.g(1, encode(symbols(e.text)));
        this.real(50, e.rot / DEG); if (e.width) this.real(41, e.width); this.g(7, 'Standard');
        if (!plain) { this.g(72, { left: 0, center: 1, right: 2 }[e.ha]); this.pt(11, e.p); }
        this.g(100, 'AcDbText');
        if (!plain) this.g(73, { base: 0, middle: 2, top: 3 }[e.va]);
        return;
      }
      case 'insert':
        this.common('INSERT', e, owner, 'AcDbBlockReference'); this.g(2, tableName(e.block)); this.pt(10, e.p);
        this.real(41, e.sx); this.real(42, e.sy); this.real(43, 1); this.real(50, e.rot / DEG);
        return;
      case 'hatch': this.hatch(e, owner); return;
      case 'image': this.image(e, owner); return;
      case 'dim': this.dimension(e, owner, space);
    }
  }

  private hatch(e: HatchEnt, owner: string): void {
    const families = e.lines ?? (HATCHES[e.pattern] ?? HATCHES['ANSI31']!).lines;
    const solid = !families.length;
    this.common('HATCH', e, owner, 'AcDbHatch');
    this.pt(10, { x: 0, y: 0 });
    this.real(210, 0); this.real(220, 0); this.real(230, 1);
    this.g(2, solid ? 'SOLID' : encode(e.pattern)); this.g(70, solid ? 1 : 0); this.g(71, e.assoc ? 1 : 0); this.g(91, e.loops.length);
    const near = e.assoc && this.siblings.get(e.id);
    const sources = near ? loopSources(e, near.list, near.ctx) : [];
    e.loops.forEach((l: Path, i) => {
      this.g(92, i === 0 ? 3 : 18);
      this.g(72, l.pts.some((p) => p.bulge) ? 1 : 0); this.g(73, 1); this.g(93, l.pts.length);
      for (const p of l.pts) { this.real(10, p.x); this.real(20, p.y); if (l.pts.some((q) => q.bulge)) this.real(42, p.bulge ?? 0); }
      const from = (sources[i] ?? []).map((id) => this.known.get(id)).filter((x): x is string => !!x);
      this.g(97, from.length);
      for (const x of from) this.g(330, x);
    });
    this.g(75, 0); this.g(76, 1);
    if (!solid) {
      this.real(52, e.angle / DEG); this.real(41, e.scale); this.g(77, 0); this.g(78, families.length);
      for (const f of families) {
        const a = f.angle + e.angle;
        const rot = (x: number, y: number, t: number): Vec => ({ x: (x * Math.cos(t) - y * Math.sin(t)) * e.scale, y: (x * Math.sin(t) + y * Math.cos(t)) * e.scale });
        const base = rot(f.x, f.y, e.angle);
        const off = rot(f.dx, f.dy, a);
        this.real(53, normAngle(a) / DEG); this.real(43, base.x); this.real(44, base.y); this.real(45, off.x); this.real(46, off.y);
        this.g(79, f.dashes.length);
        for (const d of f.dashes) this.real(49, d * e.scale);
      }
    }
    const seed = e.assoc && interiorPoint(e.loops);
    this.g(98, seed ? 1 : 0);
    if (seed) { this.real(10, seed.x); this.real(20, seed.y); }
  }

  /**
   * Odnośnik to po jednym obiekcie LEADER na strzałkę i wspólny opis MTEXT, więc inne programy mogą go edytować.
   * Kółko i kropkę dokładamy jako zwykłe obiekty ze znakiem, po którym nasz import je rozpozna.
   */
  private leader(e: LeaderEnt, owner: string, space: number): void {
    const { settings } = this.doc.contextOf(space);
    const shape = leaderShape(e, settings);
    const { layer, color, linetype, weight } = e;
    const part = (d: Draft): Entity => ({ layer, color, linetype, weight, ...d, id: --this.loose }) as Entity;
    let note = '';
    if (shape.text) {
      const t = part(shape.text);
      this.known.set(t.id, (note = this.handle()));
      this.entity(t, owner, space);
    }
    const mark = (d: Draft) => { this.entity(part(d), owner, space); this.g(1001, APP); this.g(1000, LEADER_PART); this.g(1005, note || '0'); };
    const ring = shape.curves.find((c) => c.t === 'arc');
    if (ring?.t === 'arc') mark({ type: 'circle', c: ring.c, r: ring.r });
    const shelf = e.look !== 'circle' && shape.text ? shape.curves[shape.curves.length - 1] : undefined;
    e.tips.forEach((tip, k) => {
      if (e.end === 'dot') mark({ type: 'hatch', pattern: 'SOLID', scale: 1, angle: 0, loops: [{ closed: true, pts: shape.fills[k] ?? [tip, tip, tip] }] });
      const r = ring?.t === 'arc' ? ring.r : 0;
      const at = r ? add(e.at, mul(sub(tip, e.at), Math.min(1, r / (dist(tip, e.at) || 1)))) : e.at;
      const pts = [tip, at, ...(k === 0 && shelf?.t === 'seg' ? [shelf.b] : [])];
      this.common('LEADER', part({ type: 'point', p: tip }), owner, 'AcDbLeader');
      this.g(3, 'Standard'); this.g(71, e.end ? 0 : 1); this.g(72, 0); this.g(73, note ? 0 : 3); this.g(74, leaderSide(e) > 0 ? 1 : 0); this.g(75, 0);
      const box = shape.quad ? boxOf(shape.quad) : null;
      this.real(40, box ? box.maxY - box.minY : 0); this.real(41, box ? box.maxX - box.minX : 0);
      this.g(76, pts.length); for (const p of pts) this.pt(10, p);
      if (note) this.g(340, note);
      this.pt(211, { x: 1, y: 0 });
      this.g(1001, APP); this.g(1000, LEADER_MARK); this.g(1000, e.look ?? ''); this.g(1000, e.end ?? ''); this.pt(1010, e.at);
      if (e.size) {
        this.g(1001, 'ACAD'); this.g(1000, 'DSTYLE'); this.g(1002, '{'); this.g(1070, 40); this.real(1040, paperUnit(settings) * paperMm(settings.units) * e.size); this.g(1002, '}');
      }
    });
  }

  private dimension(e: DimEnt, owner: string, space: number): void {
    const shape = dimShape(e, this.doc.contextOf(space).settings);
    this.common('DIMENSION', e, owner, 'AcDbDimension');
    this.g(2, this.dimNames.get(e)!);
    const kind = { linear: 0, aligned: 1, diameter: 3, radius: 4, angular: 5 }[e.kind];
    // Wymiar połówkowy sięga w DXF do krawędzi po drugiej stronie osi, a jego drugą połowę gasi styl; tak robi się to w AutoCAD-zie.
    const far = !e.half ? e.b : e.kind === 'linear' ? add(e.a, mul(polar({ x: 0, y: 0 }, e.angle ?? 0, 1), 2 * dot(sub(e.b, e.a), polar({ x: 0, y: 0 }, e.angle ?? 0, 1)))) : add(e.a, mul(sub(e.b, e.a), 2));
    const dir = e.kind === 'linear' ? polar({ x: 0, y: 0 }, e.angle ?? 0, 1) : mul(sub(e.b, e.a), 1 / (dist(e.a, e.b) || 1));
    const n = perp(dir);
    const onLine = add(far, mul(n, (e.at.x - far.x) * n.x + (e.at.y - far.y) * n.y));
    const u = len(sub(e.b, e.a)) || 1;
    const opposite = add(e.a, sub(e.a, e.b));
    const def = { linear: onLine, aligned: onLine, diameter: opposite, radius: e.a, angular: e.at }[e.kind];
    this.pt(10, def); this.pt(11, shape.at);
    this.g(70, 32 + kind + 128); this.g(1, this.dimText(e, this.doc.contextOf(space).settings)); this.g(71, 5);
    this.real(42, e.kind === 'angular' ? dimValue(e) * DEG : dimValue(e));
    this.g(3, 'Standard');
    if (e.kind === 'linear' || e.kind === 'aligned') {
      this.g(100, 'AcDbAlignedDimension'); this.pt(13, e.a); this.pt(14, far);
      if (e.kind === 'linear') { this.real(50, (e.angle ?? 0) / DEG); this.g(100, 'AcDbRotatedDimension'); }
    } else if (e.kind === 'angular') {
      this.g(100, 'AcDb3PointAngularDimension'); this.pt(13, e.a); this.pt(14, e.b); this.pt(15, e.c ?? e.a);
    } else {
      this.g(100, e.kind === 'radius' ? 'AcDbRadialDimension' : 'AcDbDiametricDimension');
      this.pt(15, e.b); this.real(40, Math.max(0, dist(e.a, e.at) - u));
      // DXF nie ma pola na załamanie odnośnika, więc dokładne położenie idzie w danych rozszerzonych.
      this.g(1001, APP); this.pt(1010, e.at);
    }
    const tol = e.tol?.t === 'fit' ? undefined : e.tol;
    if (e.size || e.factor || tol || e.half) {
      // Odstępstwa od stylu: skala całego wymiaru (40) i mnożnik długości (144).
      const settings = this.doc.contextOf(space).settings;
      this.g(1001, 'ACAD'); this.g(1000, 'DSTYLE'); this.g(1002, '{');
      if (e.size) { this.g(1070, 40); this.real(1040, paperUnit(settings) * paperMm(settings.units) * e.size); }
      if (e.factor) { this.g(1070, 144); this.real(1040, e.factor); }
      // DIMSE2 i DIMSD2: bez drugiej linii pomocniczej i drugiej połowy linii wymiarowej.
      if (e.half) for (const code of [76, 282]) { this.g(1070, code); this.g(1070, 1); }
      if (tol) {
        // DIMTOL albo DIMLIM, odchyłki DIMTP i DIMTM (dolna z odwrotnym znakiem), wielkość, miejsca po przecinku i równanie do dołu.
        const [up, low] = tol.t === 'sym' ? [tol.v, -tol.v] : [tol.up, tol.low];
        const digits = Math.max(...[up, low].map((n) => (String(Number(Math.abs(n).toFixed(5))).split('.')[1] ?? '').length));
        this.g(1070, tol.t === 'lim' ? 72 : 71); this.g(1070, 1);
        this.g(1070, 47); this.real(1040, up); this.g(1070, 48); this.real(1040, -low);
        this.g(1070, 146); this.real(1040, STACK.size);
        for (const [code, n] of [[272, digits], [283, 0], [284, 8]] as const) { this.g(1070, code); this.g(1070, n); }
      }
      this.g(1002, '}');
    }
  }

  /** Pasowanie nie ma w DXF własnych pól, więc idzie za wartością wymiaru jako tekst, a odchyłki jako ułamek z daszkiem. */
  private dimText(e: DimEnt, settings: Settings): string {
    // Inny program zmierzyłby na widoku przerwanym tylko to, co widać, więc dostaje gotowy opis zamiast pomiaru.
    if (e.skip) return dimRuns(e, settings).map((r) => (typeof r === 'string' ? encode(symbols(r)) : `{\\H${STACK.size}x;\\S${[r.up, r.low].map((n) => (n === '0' ? ' 0' : n)).join('^')};}`)).join('');
    if (e.tol?.t !== 'fit') return encode(e.text ? symbols(e.text) : '');
    const [first, stack] = tolRuns(e.tol, nominal(e, settings), settings);
    const odd = typeof stack === 'object' ? `{\\H${STACK.size}x;\\S${[stack.up, stack.low].map((n) => (n === '0' ? ' 0' : n)).join('^')};})` : '';
    // Dopisek użytkownika może zawierać $, więc bez wzorca zamiany.
    return encode(symbols(e.text || '<>')).replace('<>', () => `<>${encode(symbols(first as string))}${odd}`);
  }

  private objects(): void {
    this.g(0, 'SECTION'); this.g(2, 'OBJECTS');
    const [root, group, styles, plot] = [this.handle(), this.handle(), this.handle(), 'F'];
    const dict = (h: string, owner: string, items: [string, string][]) => {
      this.g(0, 'DICTIONARY'); this.g(5, h); this.g(330, owner); this.g(100, 'AcDbDictionary'); this.g(281, 1);
      for (const [k, v] of items) { this.g(3, k); this.g(350, v); }
    };
    const layouts = this.handle();
    const images = this.pictures.size ? this.handle() : null;
    dict(root, '0', [['ACAD_GROUP', group], ...(images ? [['ACAD_IMAGE_DICT', images] as [string, string]] : []), ['ACAD_LAYOUT', layouts], ['ACAD_PLOTSTYLENAME', styles]]);
    if (images) this.imageDefs(images, root, dict);
    dict(group, root, []);
    dict(layouts, root, [['Model', this.modelLayout], ...this.sheets.map((s): [string, string] => [encode(s.layout.name), s.handle])]);
    this.layoutObject(this.modelLayout, layouts, 'Model', 0, this.sheets[0]!.layout, '*Model_Space', null);
    this.sheets.forEach((s, i) => this.layoutObject(s.handle, layouts, s.layout.name, i + 1, s.layout, s.block, s));
    this.g(0, 'ACDBDICTIONARYWDFLT'); this.g(5, styles); this.g(330, root); this.g(100, 'AcDbDictionary'); this.g(281, 1);
    this.g(3, 'Normal'); this.g(350, plot); this.g(100, 'AcDbDictionaryWithDefault'); this.g(340, plot);
    this.g(0, 'ACDBPLACEHOLDER'); this.g(5, plot); this.g(330, styles);
    this.g(0, 'ENDSEC');
  }

  private imageDefs(dictionary: string, root: string, dict: (h: string, owner: string, items: [string, string][]) => void): void {
    dict(dictionary, root, [...this.pictures.values()].map(({ def }, i): [string, string] => [`Obraz${i + 1}`, def]));
    for (const [p, { file, def, uses }] of this.pictures) {
      this.g(0, 'IMAGEDEF'); this.g(5, def);
      this.g(102, '{ACAD_REACTORS'); this.g(330, dictionary); for (const u of uses) this.g(330, u.reactor); this.g(102, '}');
      this.g(330, dictionary); this.g(100, 'AcDbRasterImageDef'); this.g(90, 0); this.g(1, encode(file));
      this.real(10, p.w); this.real(20, p.h); this.real(11, 1 / p.w); this.real(21, 1 / p.w); this.g(280, 1); this.g(281, 0);
      for (const u of uses) {
        this.g(0, 'IMAGEDEF_REACTOR'); this.g(5, u.reactor); this.g(330, u.image); this.g(100, 'AcDbRasterImageDefReactor'); this.g(90, 2); this.g(330, u.image);
      }
    }
  }

  private layoutObject(handle: string, owner: string, name: string, tab: number, size: Layout, block: string, sheet: SheetOut | null): void {
    const { width, height } = size;
    const list = (codes: readonly number[], n: number) => { for (const c of codes) this.real(c, n); };
    this.g(0, 'LAYOUT'); this.g(5, handle); this.g(330, owner);
    this.g(100, 'AcDbPlotSettings'); this.g(1, ''); this.g(2, 'none_device');
    this.g(4, `Cad-lite_(${width.toFixed(2)}_x_${height.toFixed(2)}_MM)`); this.g(6, '');
    list([40, 41, 42, 43], 0); this.real(44, width); this.real(45, height); list([46, 47, 48, 49, 140, 141], 0); list([142, 143], 1);
    this.g(70, sheet ? 688 : 1712); this.g(72, 1); this.g(73, 0); this.g(74, sheet ? 5 : 0); this.g(7, ''); this.g(75, 16); this.g(76, 0); this.g(77, 2); this.g(78, 300);
    this.real(147, 1); list([148, 149], 0);
    this.g(100, 'AcDbLayout'); this.g(1, encode(name)); this.g(70, 1); this.g(71, tab);
    this.real(10, 0); this.real(20, 0); this.real(11, width); this.real(21, height); this.pt(12, { x: 0, y: 0 });
    list([14, 24, 34], 1e20); list([15, 25, 35], -1e20); this.real(146, 0);
    this.pt(13, { x: 0, y: 0 }); this.pt(16, { x: 1, y: 0 }); this.pt(17, { x: 0, y: 1 }); this.g(76, 0);
    this.g(330, this.records.get(block)!);
    if (sheet) this.g(331, sheet.viewport);
    if (sheet && sheet.layout.id > 0) {
      const l = sheet.layout;
      this.g(1001, APP); this.g(1070, l.frame ? 1 : 0);
      for (const s of [l.title, l.author, l.date]) this.g(1000, encode(s).slice(0, 250));
    }
  }
}

interface SheetOut { layout: Layout; block: string; handle: string; viewport: string; entities: Entity[] }

const linetypeName = (n: string): string => (n === 'CONTINUOUS' ? 'Continuous' : tableName(n));
const lineweight = (mm: number): number => LW.reduce((a, b) => (Math.abs(b - mm * 100) < Math.abs(a - mm * 100) ? b : a));
const symbols = (s: string): string => s.replace(/Ø|⌀/g, '%%c').replace(/°/g, '%%d').replace(/±/g, '%%p');
/** Nazwa warstwy lub bloku bez znaków, których AutoCAD nie przyjmuje; gwiazdka na początku oznacza blok anonimowy. */
const tableName = (s: string): string => encode((s.startsWith('*') ? '*' : '') + (s.replace(/^\*/, '').replace(/[<>/\\":;?*|=`,]/g, '_') || '_'));
const encode = (s: string): string => s.replace(/[\r\n]+/g, ' ').replace(/[^\x20-\x7e]/g, (c) => `\\U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`);

/** Które boki trójkątów są krawędziami bryły? Reszta to podział ściany i w innym programie tylko by przeszkadzała. */
function visibleEdges({ brep, pos, idx, edges }: Shape): (a: number, b: number) => boolean {
  const at = (i: number) => `${pos[i * 3]},${pos[i * 3 + 1]},${pos[i * 3 + 2]}`;
  const pair = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  if (!brep) {
    const known = new Set(edges.flatMap((e) => Array.from({ length: e.length / 3 - 1 }, (_, i) => pair(e.slice(i * 3, i * 3 + 3).join(), e.slice(i * 3 + 3, i * 3 + 6).join()))));
    return (a, b) => known.has(pair(at(a), at(b)));
  }
  // Ściany z silnika mają osobne wierzchołki, więc bok użyty raz leży na brzegu ściany. Szew walca ma po obu stronach ten sam kierunek.
  const normal = (i: number) => {
    const [p, q, r] = [0, 1, 2].map((k) => idx[i + k]! * 3) as [number, number, number];
    const [u, w] = [[0, 1, 2].map((k) => pos[q + k]! - pos[p + k]!), [0, 1, 2].map((k) => pos[r + k]! - pos[p + k]!)] as [number[], number[]];
    const n = [u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!];
    const l = Math.hypot(...n) || 1;
    return n.map((x) => x / l);
  };
  const uses = new Map<string, number>();
  const sides = new Map<string, number[][]>();
  const own = (a: number, b: number) => `${Math.min(a, b)}/${Math.max(a, b)}`;
  const each = (f: (a: number, b: number, tri: number) => void) => { for (let i = 0; i < idx.length; i += 3) for (let k = 0; k < 3; k++) f(idx[i + k]!, idx[i + ((k + 1) % 3)]!, i); };
  each((a, b) => uses.set(own(a, b), (uses.get(own(a, b)) ?? 0) + 1));
  each((a, b, i) => { if (uses.get(own(a, b)) !== 1) return; const k = pair(at(a), at(b)); const l = sides.get(k); if (l) l.push(normal(i)); else sides.set(k, [normal(i)]); });
  return (a, b) => {
    if (uses.get(own(a, b)) !== 1) return false;
    const [n, o] = sides.get(pair(at(a), at(b))) ?? [];
    return !n || !o || n[0]! * o[0]! + n[1]! * o[1]! + n[2]! * o[2]! < 0.95;
  };
}
