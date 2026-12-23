import type { Path } from '../geometry/curves';
import { type Vec, DEG, TAU, add, dist, len, mul, normAngle, perp, polar, sub } from '../geometry/vec';
import { isEmpty } from '../geometry/bbox';
import { dimShape, dimValue } from '../document/dimension';
import type { Drawing } from '../document/document';
import { explode } from '../document/entity';
import { LINE_SPACING } from '../document/strokeFont';
import { type BlockDef, type DimEnt, type Entity, type HatchEnt, type Units, paperUnit } from '../document/types';
import { HATCHES, LINETYPES } from '../render/patterns';
import { colorToAci } from './aci';

/** Nazwa, pod którą program zapisuje własne dane rozszerzone. */
export const APP = 'CADLITE';
/** Nazwa z plików zapisanych przed zmianą nazwy programu. */
export const OLD_APP = 'KRESKA';
const INSUNITS: Record<Units, number> = { mm: 4, cm: 5, m: 6 };
/** Dopuszczalne grubości linii w DXF, w setnych milimetra. */
const LW = [0, 5, 9, 13, 15, 18, 20, 25, 30, 35, 40, 50, 53, 60, 70, 80, 90, 100, 106, 120, 140, 158, 200, 211];

/**
 * Zapis DXF w wersji R2004 (AC1018): najstarsza z kolorem 24-bitowym, czytana przez praktycznie każdy program.
 * Plik jest czystym ASCII, a polskie litery idą jako \U+XXXX, więc strona kodowa nie ma znaczenia.
 */
export function writeDxf(doc: Drawing): string {
  return new Writer(doc).write();
}

class Writer {
  private out: string[] = [];
  private next = 0x100;
  /** Uchwyty rekordów BLOCK_RECORD według nazwy. */
  private readonly records = new Map<string, string>();
  private dimBlocks: { name: string; def: BlockDef }[] = [];
  private dimNames = new Map<DimEnt, string>();

  constructor(private readonly doc: Drawing) {}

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
    const collect = (list: Iterable<Entity>) => {
      for (const e of list) {
        if (e.type !== 'dim') continue;
        const name = `*D${n++}`;
        this.dimNames.set(e, name);
        const parts = (explode(e, doc) ?? []).map((d, i) => ({ layer: e.layer, color: null, linetype: null, weight: null, ...d, id: i }) as Entity);
        this.dimBlocks.push({ name, def: { name, base: { x: 0, y: 0 }, entities: parts } });
      }
    };
    collect(doc.entities.values());
    for (const b of doc.blocks.values()) collect(b.entities);

    this.header();
    this.g(0, 'SECTION'); this.g(2, 'CLASSES'); this.g(0, 'ENDSEC');
    this.tables();
    this.blocks();
    this.g(0, 'SECTION'); this.g(2, 'ENTITIES');
    const model = this.records.get('*Model_Space')!;
    for (const e of doc.entities.values()) this.entity(e, model);
    this.g(0, 'ENDSEC');
    this.objects();
    this.g(0, 'EOF');
    // Zapas uchwytów znamy dopiero teraz.
    return `${this.out.join('\r\n').replace('@SEED@', this.handle())}\r\n`;
  }

  private header(): void {
    const { settings } = this.doc;
    const ext = this.doc.extents();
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
    v('$CLAYER', () => this.g(8, encode(settings.currentLayer)));
    v('$DIMSCALE', () => this.real(40, u));
    v('$DIMASZ', () => this.real(40, settings.dimArrow));
    v('$DIMTXT', () => this.real(40, settings.dimText));
    v('$DIMSTYLE', () => this.g(2, 'Standard'));
    v('$DIMDEC', () => this.g(70, settings.decimals));
    v('$MEASUREMENT', () => this.g(70, 1));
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
    this.g(0, type); this.g(code, h); this.g(330, owner); this.g(100, 'AcDbSymbolTableRecord'); this.g(100, cls); this.g(2, encode(name));
    return h;
  }

  private tables(): void {
    const { doc } = this;
    const { settings } = doc;
    const ext = doc.extents() ?? { minX: 0, minY: 0, maxX: 420, maxY: 297 };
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
    this.table('LTYPE', types.length + 3, (o) => {
      for (const [name, label, dashes] of [['ByBlock', '', []], ['ByLayer', '', []], ['Continuous', 'Solid line', []], ...types.map(([k, t]) => [k, t.label, t.dashes] as const)] as [string, string, readonly number[]][]) {
        this.record('LTYPE', o, 'AcDbLinetypeTableRecord', name);
        this.g(70, 0); this.g(3, encode(label)); this.g(72, 65); this.g(73, dashes.length);
        this.real(40, dashes.reduce((s, d) => s + Math.abs(d), 0));
        for (const d of dashes) { this.real(49, d); this.g(74, 0); }
      }
    });

    this.table('LAYER', doc.layers.size, (o) => {
      for (const l of doc.layers.values()) {
        this.record('LAYER', o, 'AcDbLayerTableRecord', l.name);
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
    this.real(40, paperUnit(settings)); this.real(41, settings.dimArrow); this.real(42, 1); this.real(44, 2);
    this.g(73, 0); this.g(74, 0); this.g(77, 1); this.real(140, settings.dimText); this.real(147, 1);
    this.g(78, 8); this.g(271, settings.decimals); this.g(278, 46);
    this.g(0, 'ENDTAB');

    const names = ['*Model_Space', '*Paper_Space', ...doc.blocks.keys(), ...this.dimBlocks.map((b) => b.name)];
    this.table('BLOCK_RECORD', names.length, (o) => {
      for (const n of names) {
        this.records.set(n, this.record('BLOCK_RECORD', o, 'AcDbBlockTableRecord', n));
        this.g(340, '0');
      }
    });
    this.g(0, 'ENDSEC');
  }

  private blocks(): void {
    this.g(0, 'SECTION'); this.g(2, 'BLOCKS');
    const origin = { x: 0, y: 0 };
    const all: BlockDef[] = [
      { name: '*Model_Space', base: origin, entities: [] }, { name: '*Paper_Space', base: origin, entities: [] },
      ...this.doc.blocks.values(), ...this.dimBlocks.map((b) => b.def),
    ];
    for (const b of all) {
      const owner = this.records.get(b.name)!;
      this.g(0, 'BLOCK'); this.g(5, this.handle()); this.g(330, owner); this.g(100, 'AcDbEntity');
      if (b.name === '*Paper_Space') this.g(67, 1);
      this.g(8, '0'); this.g(100, 'AcDbBlockBegin');
      this.g(2, encode(b.name)); this.g(70, b.name.startsWith('*D') ? 1 : 0); this.pt(10, b.base); this.g(3, encode(b.name)); this.g(1, '');
      for (const e of b.entities) this.entity(e, owner);
      this.g(0, 'ENDBLK'); this.g(5, this.handle()); this.g(330, owner); this.g(100, 'AcDbEntity');
      if (b.name === '*Paper_Space') this.g(67, 1);
      this.g(8, '0'); this.g(100, 'AcDbBlockEnd');
    }
    this.g(0, 'ENDSEC');
  }

  private common(type: string, e: Entity, owner: string, cls: string | null): void {
    this.g(0, type); this.g(5, this.handle()); this.g(330, owner); this.g(100, 'AcDbEntity'); this.g(8, encode(e.layer));
    if (e.linetype) this.g(6, linetypeName(e.linetype));
    if (e.color) { this.g(62, colorToAci(e.color)); if (e.color !== 'fg') this.g(420, Number.parseInt(e.color.slice(1), 16)); }
    if (e.weight !== null) this.g(370, lineweight(e.weight));
    if (cls) this.g(100, cls);
  }

  private entity(e: Entity, owner: string): void {
    switch (e.type) {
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
        this.g(90, e.pts.length); this.g(70, e.closed ? 1 : 0); this.real(43, 0);
        for (const p of e.pts) { this.real(10, p.x); this.real(20, p.y); if (p.bulge) this.real(42, p.bulge); }
        return;
      case 'text': {
        const lines = e.text.split('\n');
        if (lines.length > 1) {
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
        this.real(50, e.rot / DEG); this.g(7, 'Standard');
        if (!plain) { this.g(72, { left: 0, center: 1, right: 2 }[e.ha]); this.pt(11, e.p); }
        this.g(100, 'AcDbText');
        if (!plain) this.g(73, { base: 0, middle: 2, top: 3 }[e.va]);
        return;
      }
      case 'insert':
        this.common('INSERT', e, owner, 'AcDbBlockReference'); this.g(2, encode(e.block)); this.pt(10, e.p);
        this.real(41, e.sx); this.real(42, e.sy); this.real(43, 1); this.real(50, e.rot / DEG);
        return;
      case 'hatch': this.hatch(e, owner); return;
      case 'dim': this.dimension(e, owner);
    }
  }

  private hatch(e: HatchEnt, owner: string): void {
    const def = HATCHES[e.pattern] ?? HATCHES['ANSI31']!;
    const solid = !def.lines.length;
    this.common('HATCH', e, owner, 'AcDbHatch');
    this.pt(10, { x: 0, y: 0 });
    this.real(210, 0); this.real(220, 0); this.real(230, 1);
    this.g(2, solid ? 'SOLID' : e.pattern); this.g(70, solid ? 1 : 0); this.g(71, 0); this.g(91, e.loops.length);
    e.loops.forEach((l: Path, i) => {
      this.g(92, i === 0 ? 3 : 18);
      this.g(72, l.pts.some((p) => p.bulge) ? 1 : 0); this.g(73, 1); this.g(93, l.pts.length);
      for (const p of l.pts) { this.real(10, p.x); this.real(20, p.y); if (l.pts.some((q) => q.bulge)) this.real(42, p.bulge ?? 0); }
      this.g(97, 0);
    });
    this.g(75, 0); this.g(76, 1);
    if (!solid) {
      this.real(52, e.angle / DEG); this.real(41, e.scale); this.g(77, 0); this.g(78, def.lines.length);
      for (const f of def.lines) {
        const a = f.angle + e.angle;
        const rot = (x: number, y: number, t: number): Vec => ({ x: (x * Math.cos(t) - y * Math.sin(t)) * e.scale, y: (x * Math.sin(t) + y * Math.cos(t)) * e.scale });
        const base = rot(f.x, f.y, e.angle);
        const off = rot(f.dx, f.dy, a);
        this.real(53, normAngle(a) / DEG); this.real(43, base.x); this.real(44, base.y); this.real(45, off.x); this.real(46, off.y);
        this.g(79, f.dashes.length);
        for (const d of f.dashes) this.real(49, d * e.scale);
      }
    }
    this.g(98, 0);
  }

  private dimension(e: DimEnt, owner: string): void {
    const shape = dimShape(e, this.doc.settings);
    this.common('DIMENSION', e, owner, 'AcDbDimension');
    this.g(2, this.dimNames.get(e)!);
    const kind = { linear: 0, aligned: 1, diameter: 3, radius: 4, angular: 5 }[e.kind];
    const dir = e.kind === 'linear' ? polar({ x: 0, y: 0 }, e.angle ?? 0, 1) : mul(sub(e.b, e.a), 1 / (dist(e.a, e.b) || 1));
    const n = perp(dir);
    const onLine = add(e.b, mul(n, (e.at.x - e.b.x) * n.x + (e.at.y - e.b.y) * n.y));
    const u = len(sub(e.b, e.a)) || 1;
    const opposite = add(e.a, sub(e.a, e.b));
    const def = { linear: onLine, aligned: onLine, diameter: opposite, radius: e.a, angular: e.at }[e.kind];
    this.pt(10, def); this.pt(11, shape.text.p);
    this.g(70, 32 + kind + 128); this.g(1, encode(e.text ? symbols(e.text) : '')); this.g(71, 5);
    this.real(42, e.kind === 'angular' ? dimValue(e) * DEG : dimValue(e));
    this.g(3, 'Standard');
    if (e.kind === 'linear' || e.kind === 'aligned') {
      this.g(100, 'AcDbAlignedDimension'); this.pt(13, e.a); this.pt(14, e.b);
      if (e.kind === 'linear') { this.real(50, (e.angle ?? 0) / DEG); this.g(100, 'AcDbRotatedDimension'); }
    } else if (e.kind === 'angular') {
      this.g(100, 'AcDb3PointAngularDimension'); this.pt(13, e.a); this.pt(14, e.b); this.pt(15, e.c ?? e.a);
    } else {
      this.g(100, e.kind === 'radius' ? 'AcDbRadialDimension' : 'AcDbDiametricDimension');
      this.pt(15, e.b); this.real(40, Math.max(0, dist(e.a, e.at) - u));
      // DXF nie ma pola na załamanie odnośnika, więc dokładne położenie idzie w danych rozszerzonych.
      this.g(1001, APP); this.pt(1010, e.at);
    }
  }

  private objects(): void {
    this.g(0, 'SECTION'); this.g(2, 'OBJECTS');
    const [root, group, styles, plot] = [this.handle(), this.handle(), this.handle(), 'F'];
    const dict = (h: string, owner: string, items: [string, string][]) => {
      this.g(0, 'DICTIONARY'); this.g(5, h); this.g(330, owner); this.g(100, 'AcDbDictionary'); this.g(281, 1);
      for (const [k, v] of items) { this.g(3, k); this.g(350, v); }
    };
    dict(root, '0', [['ACAD_GROUP', group], ['ACAD_PLOTSTYLENAME', styles]]);
    dict(group, root, []);
    this.g(0, 'ACDBDICTIONARYWDFLT'); this.g(5, styles); this.g(330, root); this.g(100, 'AcDbDictionary'); this.g(281, 1);
    this.g(3, 'Normal'); this.g(350, plot); this.g(100, 'AcDbDictionaryWithDefault'); this.g(340, plot);
    this.g(0, 'ACDBPLACEHOLDER'); this.g(5, plot); this.g(330, styles);
    this.g(0, 'ENDSEC');
  }
}

const linetypeName = (n: string): string => (n === 'CONTINUOUS' ? 'Continuous' : n);
const lineweight = (mm: number): number => LW.reduce((a, b) => (Math.abs(b - mm * 100) < Math.abs(a - mm * 100) ? b : a));
const symbols = (s: string): string => s.replace(/Ø|⌀/g, '%%c').replace(/°/g, '%%d').replace(/±/g, '%%p');
const encode = (s: string): string => s.replace(/[\r\n]+/g, ' ').replace(/[^\x20-\x7e]/g, (c) => `\\U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`);
