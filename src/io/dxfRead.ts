import { type Curve, type Path, type PVertex, arc, curvesToPath, seg } from '../geometry/curves';
import { compose, scaling, translation } from '../geometry/mat';
import { type Vec, DEG, TAU, add, angleOf, dist, len, mid, mul, norm, normAngle, polar, projectT, lerp, sub } from '../geometry/vec';
import { ellipsePoints, strip, transform } from '../document/entity';
import { LINE_SPACING } from '../document/strokeFont';
import {
  type BlockDef, DEFAULT_LAYER, DEFAULT_SETTINGS, type Draft, type EllipseEnt, type Entity, type HAlign, type Layer, type Settings, type Sheet, UNIT_MM, type Units,
} from '../document/types';
import { HATCHES, LINETYPES, WEIGHTS } from '../render/patterns';
import { aciToColor } from './aci';
import { APP, FRAME_MARK, NO_PLOT, OLD_APP } from './dxfWrite';
import { Drawing } from '../document/document';
import { layoutFrame } from '../document/layout';
import { type DrawingData, isEntity } from './native';

export interface DxfResult extends DrawingData {
  /** Czego nie udało się przenieść; użytkownik powinien to zobaczyć. */
  notes: string[];
}

interface Tag { code: number; value: string }

const CODEPAGES: Record<string, string> = {
  ANSI_1250: 'windows-1250', ANSI_1251: 'windows-1251', ANSI_1252: 'windows-1252', ANSI_1253: 'windows-1253',
  ANSI_1254: 'windows-1254', ANSI_1257: 'windows-1257', ANSI_932: 'shift_jis', ANSI_936: 'gbk',
};

/** Od wersji 2007 DXF jest w UTF-8, wcześniej w stronie kodowej z nagłówka. */
export function decodeDxf(data: ArrayBuffer): string {
  const bytes = new Uint8Array(data);
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 4000));
  if (head.startsWith('AutoCAD Binary DXF')) throw new Error('Binarny DXF nie jest obsługiwany. Zapisz plik jako tekstowy (ASCII) DXF');
  if (/^AC10\d\d/.test(head)) throw new Error('To jest plik DWG. Zapisz go w swoim programie jako DXF');
  const version = /\$ACADVER\s+1\s+AC(\d+)/.exec(head)?.[1];
  const page = /\$DWGCODEPAGE\s+3\s+(\w+)/.exec(head)?.[1]?.toUpperCase();
  const label = Number(version) >= 1021 ? 'utf-8' : (CODEPAGES[page ?? ''] ?? null);
  if (label) return new TextDecoder(label).decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-1250').decode(bytes); }
}

export function readDxf(source: string | ArrayBuffer): DxfResult {
  const text = typeof source === 'string' ? source : decodeDxf(source);
  return new Reader(text).read();
}

/** Rekord DXF: typ i pary kod–wartość w kolejności z pliku. */
class Rec {
  constructor(readonly type: string, readonly tags: Tag[]) {}
  str(code: number): string | undefined { return this.tags.find((t) => t.code === code)?.value; }
  num(code: number, def = 0): number { const s = this.str(code); return s === undefined ? def : toNum(s, def); }
  has(code: number): boolean { return this.tags.some((t) => t.code === code); }
  pt(code: number): Vec { return { x: this.num(code), y: this.num(code + 10) }; }
  all(code: number): number[] { return this.tags.filter((t) => t.code === code).map((t) => toNum(t.value, 0)); }
}

function toNum(s: string, def: number): number {
  const n = Number(s.trim().replace(',', '.'));
  return Number.isFinite(n) ? n : def;
}

class Reader {
  private pos = 0;
  private peeked: Tag | null = null;
  private readonly header = new Map<string, Tag[]>();
  private readonly layers = new Map<string, Layer>();
  private readonly styles = new Map<string, Rec>();
  private readonly dashed = new Map<string, number>();
  private readonly blocks = new Map<string, BlockDef>();
  private readonly skipped = new Map<string, number>();
  private readonly notes = new Set<string>();
  /** Nazwy warstw i bloków według uchwytów z pliku. */
  private readonly layerByHandle = new Map<string, string>();
  private readonly blockByHandle = new Map<string, string>();
  /** Zawartość przestrzeni papieru według nazwy bloku; *PAPER_SPACE to aktywny arkusz. */
  private readonly paper = new Map<string, Entity[]>();
  private readonly frames = new Set<Entity>();
  private readonly layoutRecs: Rec[] = [];
  private dimStyle: string | null = null;
  private id = 1;

  constructor(private readonly text: string) {}

  // ── Poziom tagów ──────────────────────────────────────────────────────────

  private row(): string | null {
    if (this.pos >= this.text.length) return null;
    let end = this.text.indexOf('\n', this.pos);
    if (end < 0) end = this.text.length;
    const s = this.text.slice(this.pos, end > this.pos && this.text.charCodeAt(end - 1) === 13 ? end - 1 : end);
    this.pos = end + 1;
    return s;
  }

  private tag(): Tag | null {
    if (this.peeked) { const t = this.peeked; this.peeked = null; return t; }
    for (;;) {
      const a = this.row();
      if (a === null) return null;
      const b = this.row();
      if (b === null) return null;
      const code = Number.parseInt(a, 10);
      if (Number.isNaN(code)) {
        // Uszkodzona para: cofamy się o wiersz i szukamy następnego poprawnego kodu.
        this.pos -= b.length + 1;
        continue;
      }
      if (code !== 999) return { code, value: b };
    }
  }

  /** Następny rekord zaczynający się kodem 0. */
  private rec(): Rec | null {
    let t = this.tag();
    while (t && t.code !== 0) t = this.tag();
    if (!t) return null;
    const type = t.value.trim().toUpperCase();
    const tags: Tag[] = [];
    for (let n = this.tag(); n; n = this.tag()) {
      if (n.code === 0) { this.peeked = n; break; }
      tags.push(n);
    }
    return new Rec(type, tags);
  }

  // ── Struktura pliku ───────────────────────────────────────────────────────

  read(): DxfResult {
    let entities: Entity[] = [];
    let sections = 0;
    for (let r = this.rec(); r && r.type !== 'EOF'; r = this.rec()) {
      if (r.type !== 'SECTION') continue;
      sections++;
      switch (r.str(2)?.trim().toUpperCase()) {
        case 'HEADER': this.readHeader(r); break;
        case 'TABLES': this.readTables(); break;
        case 'BLOCKS': this.readBlocks(); break;
        case 'ENTITIES': entities = entities.concat(this.readEntities('ENDSEC')); break;
        case 'OBJECTS': this.readObjects(); break;
        default: break;
      }
    }
    if (!sections) throw new Error('To nie jest plik DXF');
    const settings = this.settings();
    const layouts = this.sheets(settings);
    const drawn = [...entities, ...layouts.flatMap((l) => l.entities)];
    // Nieużywane bloki z podkreśleniem to groty strzałek wymiarowych, a nie bloki użytkownika.
    const used = new Set([...drawn, ...[...this.blocks.values()].flatMap((b) => b.entities)].map((e) => (e.type === 'insert' ? e.block : '')));
    for (const name of [...this.blocks.keys()]) if (name.startsWith('_') && !used.has(name)) this.blocks.delete(name);
    const everything = [...drawn, ...[...this.blocks.values()].flatMap((b) => b.entities)];
    for (const e of everything) if (!this.layers.has(e.layer)) this.layers.set(e.layer, { ...DEFAULT_LAYER, name: e.layer });
    if (settings.currentLayer !== NO_PLOT && !everything.some((e) => e.layer === NO_PLOT)) this.layers.delete(NO_PLOT);
    if (this.skipped.size) this.notes.add(`Pominięto nieobsługiwane obiekty: ${[...this.skipped].map(([k, n]) => `${k} (${n})`).join(', ')}`);
    return { settings, layers: [...this.layers.values()], blocks: [...this.blocks.values()], entities, layouts, notes: [...this.notes] };
  }

  private readHeader(r: Rec): void {
    let list: Tag[] = [];
    for (const t of r.tags) {
      if (t.code === 9) this.header.set(t.value.trim(), (list = []));
      else list.push(t);
    }
  }

  private head(name: string, def: number): number {
    const t = this.header.get(name)?.[0];
    return t ? toNum(t.value, def) : def;
  }

  private settings(): Settings {
    const code = this.head('$INSUNITS', 4);
    const units: Units = code === 6 ? 'm' : code === 5 ? 'cm' : 'mm';
    if (code === 1 || code === 2) this.notes.add(`Rysunek jest w ${code === 1 ? 'calach' : 'stopach'}. Liczby wczytano bez przeliczania na milimetry`);
    const style = this.dimStyle ? this.styles.get(this.dimStyle) : undefined;
    const k = (style ? style.num(40, 1) : this.head('$LTSCALE', 1)) || 1;
    const layer = decode(this.header.get('$CLAYER')?.[0]?.value ?? '0');
    const pos = (n: number, def: number) => (n > 0 ? n : def);
    return {
      ...DEFAULT_SETTINGS, units,
      annoScale: round(pos(k * UNIT_MM[units], 1)),
      dimText: pos(style?.num(140, 0) ?? this.head('$DIMTXT', 0), DEFAULT_SETTINGS.dimText),
      dimArrow: pos(style?.num(41, 0) ?? this.head('$DIMASZ', 0), DEFAULT_SETTINGS.dimArrow),
      decimals: Math.min(8, Math.max(0, Math.round(style?.num(271, 1) ?? this.head('$DIMDEC', 1)))),
      currentLayer: this.layers.has(layer) ? layer : '0',
    };
  }

  private readTables(): void {
    for (let r = this.rec(); r && r.type !== 'ENDSEC' && r.type !== 'EOF'; r = this.rec()) {
      const name = decode(r.str(2) ?? '');
      if (r.type === 'BLOCK_RECORD') this.blockByHandle.set(r.str(5)?.trim() ?? '', name);
      if (r.type === 'LTYPE') this.dashed.set(name.toUpperCase(), r.all(49).length);
      else if (r.type === 'DIMSTYLE') this.styles.set(name.toUpperCase(), r);
      else if (r.type === 'LAYER' && name) {
        this.layerByHandle.set(r.str(5)?.trim() ?? '', name);
        const aci = r.num(62, 7);
        const flags = r.num(70);
        this.layers.set(name, {
          name, color: r.has(420) ? rgb(r.num(420)) : aciToColor(Math.abs(aci)),
          linetype: this.linetype(r.str(6)) ?? 'CONTINUOUS',
          weight: this.weight(r.num(370, -3)) ?? DEFAULT_LAYER.weight,
          visible: aci >= 0 && !(flags & 1), locked: !!(flags & 4), print: r.num(290, 1) !== 0,
        });
      }
    }
  }

  private readBlocks(): void {
    for (let r = this.rec(); r && r.type !== 'ENDSEC' && r.type !== 'EOF'; r = this.rec()) {
      if (r.type !== 'BLOCK') continue;
      const name = decode(r.str(2) ?? '');
      const onPaper = /^\*PAPER_SPACE/i.test(name);
      const entities = this.readEntities('ENDBLK', onPaper);
      if (onPaper) this.paper.set(name.toUpperCase(), [...(this.paper.get(name.toUpperCase()) ?? []), ...entities]);
      // Bloki *D odtwarzamy z wymiarów, a *Model_Space i *Paper_Space to układy, nie bloki.
      if (name && !/^\*(D|MODEL|PAPER)/i.test(name)) this.blocks.set(name, { name, base: r.pt(10), entities });
      else if (/^\*D/i.test(name)) this.dimBlocks.set(name.toUpperCase(), entities);
    }
  }
  private readonly dimBlocks = new Map<string, Entity[]>();

  private readEntities(end: string, onPaper = false): Entity[] {
    const out: Entity[] = [];
    let target = out;
    for (let r = this.rec(); r; r = this.rec()) {
      if (r.type === end) break;
      if (r.type === 'ENDSEC' || r.type === 'EOF' || r.type === 'BLOCK') { this.peeked = { code: 0, value: r.type }; break; }
      let drafts: Draft[] | null;
      const paper = onPaper || (end === 'ENDSEC' && r.num(67) === 1);
      if (paper && !onPaper) {
        target = this.paper.get('*PAPER_SPACE') ?? [];
        this.paper.set('*PAPER_SPACE', target);
      } else target = out;
      if (r.type === 'POLYLINE') drafts = this.oldPolyline(r);
      else if (r.type === 'VIEWPORT') drafts = paper ? this.viewport(r) : [];
      else drafts = this.convert(r);
      if (!drafts) { this.skipped.set(r.type, (this.skipped.get(r.type) ?? 0) + 1); continue; }
      const common = this.common(r);
      for (let d of drafts) {
        // Obiekty „od spodu” (oś Z w dół) mają odwróconą oś X.
        if (r.num(230, 1) < 0 && ['CIRCLE', 'ARC', 'LWPOLYLINE', 'POLYLINE', 'INSERT', 'TEXT', 'HATCH', 'SOLID'].includes(r.type))
          d = strip(transform({ layer: '0', color: null, linetype: null, weight: null, ...d, id: 0 } as Entity, scaling(-1, 1)));
        const e = { ...d, ...common, ...(d.layer !== undefined && (d.layer !== '0' || d.type === 'viewport') && { layer: d.layer }), id: this.id++ } as Entity;
        if (isEntity(e)) {
          target.push(e);
          if (r.str(1001)?.trim() === APP && r.str(1000)?.trim() === FRAME_MARK) this.frames.add(e);
        }
        else this.skipped.set(`${r.type} z błędnymi danymi`, (this.skipped.get(`${r.type} z błędnymi danymi`) ?? 0) + 1);
      }
    }
    return out;
  }

  // ── Arkusze ───────────────────────────────────────────────────────────────

  private readObjects(): void {
    for (let r = this.rec(); r && r.type !== 'ENDSEC' && r.type !== 'EOF'; r = this.rec()) if (r.type === 'LAYOUT') this.layoutRecs.push(r);
  }

  private viewport(r: Rec): Draft[] {
    // Okno nr 1 to widok samej kartki, a status 0 oznacza okno wyłączone.
    if (r.num(69, 1) === 1 || r.num(68, 1) === 0) return [];
    const [w, h, height] = [r.num(40), r.num(41), r.num(45)];
    if (!(w > 0 && h > 0 && height > 0)) return [];
    if (Math.abs(r.num(16)) > 1e-6 || Math.abs(r.num(26)) > 1e-6) { this.notes.add('Pominięto rzuty 3D: program pokazuje tylko widok z góry'); return []; }
    if (Math.abs(r.num(51)) > 1e-6) this.notes.add('Rzuty obrócone wczytano bez obrotu');
    const target = r.pt(17);
    const own = r.str(1001)?.trim() === APP;
    return [{
      type: 'viewport', p: r.pt(10), w, h, center: add(target, r.pt(12)),
      // Do chwili poznania jednostek rysunku scale przechowuje wysokość widoku w modelu.
      scale: height, hidden: r.tags.filter((t) => t.code === 331 || t.code === 341).map((t) => this.layerByHandle.get(t.value.trim())).filter((n): n is string => !!n),
      border: own ? r.num(1070) === 1 : decode(r.str(8) ?? '0').toUpperCase() !== NO_PLOT.toUpperCase(),
      ...(own && { layer: decode(r.str(1000) ?? '0') }),
    }];
  }

  /** Składa arkusze z obiektów LAYOUT i zawartości bloków *Paper_Space. Puste pomija. */
  private sheets(settings: Settings): Sheet[] {
    const out: { sheet: Sheet; frame: Entity[] }[] = [];
    const used = new Set<string>();
    for (const rec of this.layoutRecs) {
      const at = rec.tags.findIndex((t) => t.code === 100 && t.value.trim() === 'AcDbLayout');
      if (at < 0) continue;
      const own = new Rec('LAYOUT', rec.tags.slice(at));
      const plot = new Rec('PLOT', rec.tags.slice(0, at));
      const block = (this.blockByHandle.get(own.str(330)?.trim() ?? '') ?? '').toUpperCase();
      const name = decode(own.str(1) ?? '');
      if (!block.startsWith('*PAPER_SPACE') || used.has(block)) continue;
      used.add(block);
      const found = this.paper.get(block) ?? [];
      if (!found.length) continue;

      // Rozmiar kartki jest zapisany w mm, przed obrotem wydruku o wielokrotność 90°.
      const turn = ((Math.round(plot.num(73)) % 4) + 4) % 4;
      const size = [plot.num(44) || 420, plot.num(45) || 297] as const;
      const [width, height] = turn % 2 ? [size[1], size[0]] : size;
      // Początek układu papieru leży w rogu pola wydruku, a nasz w rogu kartki.
      const margins = [plot.num(40), plot.num(41), plot.num(42), plot.num(43)];
      const k = plot.num(72, 1) === 0 ? 25.4 : 1;
      const shift = { x: margins[turn]!, y: margins[(turn + 1) % 4]! };
      const m = compose(translation(shift), scaling(k));
      const place = (e: Entity): Entity => {
        const t = k === 1 && !shift.x && !shift.y ? e : transform(e, m);
        // Skala rzutu: ile razy widok w modelu (w mm) jest większy od okna na papierze (w mm).
        return t.type === 'viewport' && e.type === 'viewport' ? { ...t, scale: round((e.scale * UNIT_MM[settings.units]) / t.h) } : t;
      };
      const mine = own.str(1001)?.trim() === APP;
      const [title, author, date] = own.tags.filter((t) => t.code === 1000).map((t) => decode(t.value));
      const marked = mine && own.num(1070) === 1 ? found.filter((e) => this.frames.has(e)) : [];
      out.push({
        sheet: {
          id: this.id++, name: name || `Arkusz ${out.length + 1}`, order: own.num(71, out.length + 1), width: round(width), height: round(height),
          frame: marked.length > 0, title: title ?? '', author: author ?? '', date: date ?? '', entities: found.filter((e) => !marked.includes(e)).map(place),
        }, frame: marked,
      });
    }
    if (!this.layoutRecs.length && this.paper.size) this.notes.add('Pominięto arkusz: w tej wersji DXF nie ma opisu kartki');

    // Ramkę odtwarzamy z danych arkusza tylko wtedy, gdy nikt jej nie zmienił w innym programie.
    const probe = new Drawing();
    probe.load({ entities: [], blocks: [], layers: this.layers.values(), settings, layouts: out.map((o) => o.sheet) });
    const words = (list: readonly (Entity | Draft)[]): string => list.map((e) => (e.type === 'text' ? e.text : e.type)).sort().join('|');
    return out.map(({ sheet, frame }) => {
      if (!sheet.frame || words(frame) === words(layoutFrame(probe, sheet))) return sheet;
      return { ...sheet, frame: false, entities: [...frame, ...sheet.entities] };
    });
  }

  private common(r: Rec): Pick<Entity, 'layer' | 'color' | 'linetype' | 'weight'> {
    const aci = r.num(62, 256);
    return {
      layer: decode(r.str(8) ?? '0') || '0',
      color: r.has(420) ? rgb(r.num(420)) : aci > 0 && aci < 256 ? aciToColor(aci) : null,
      linetype: this.linetype(r.str(6)),
      weight: this.weight(r.num(370, -1)),
    };
  }

  private linetype(raw: string | undefined): string | null {
    if (!raw) return null;
    const n = raw.trim().toUpperCase();
    if (n === 'BYLAYER' || n === 'BYBLOCK' || !n) return null;
    if (LINETYPES[n]) return n;
    for (const k of ['CENTER', 'HIDDEN', 'PHANTOM', 'DASHDOT', 'DASHED']) if (n.startsWith(k)) return k;
    const dashes = this.dashed.get(n);
    if (dashes === 0) return 'CONTINUOUS';
    if (dashes === undefined) return null;
    return n.includes('DOT') ? 'DOT' : dashes > 2 ? 'DASHDOT' : 'DASHED';
  }

  private weight(n: number): number | null {
    return n < 0 ? null : WEIGHTS.reduce((a, b) => (Math.abs(b.mm - n / 100) < Math.abs(a.mm - n / 100) ? b : a)).mm;
  }

  // ── Obiekty ───────────────────────────────────────────────────────────────

  private convert(r: Rec): Draft[] | null {
    switch (r.type) {
      case 'LINE': return [{ type: 'line', a: r.pt(10), b: r.pt(11) }];
      case 'POINT': return [{ type: 'point', p: r.pt(10) }];
      case 'CIRCLE': return r.num(40) > 0 ? [{ type: 'circle', c: r.pt(10), r: r.num(40) }] : [];
      case 'ARC': return r.num(40) > 0 ? [{ type: 'arc', c: r.pt(10), r: r.num(40), a0: normAngle(r.num(50) * DEG), a1: normAngle(r.num(51) * DEG) }] : [];
      case 'ELLIPSE': {
        const full = Math.abs(r.num(42, TAU) - r.num(41)) >= TAU - 1e-9;
        const major = r.pt(11);
        if (len(major) === 0) return [];
        const ellipse = { type: 'ellipse', c: r.pt(10), major, ratio: r.num(40, 1), t0: full ? 0 : normAngle(r.num(41)), t1: full ? TAU : normAngle(r.num(42)) } as const;
        return [r.num(230, 1) < 0 ? { ...ellipse, t0: full ? 0 : normAngle(-r.num(42)), t1: full ? TAU : normAngle(-r.num(41)) } : ellipse];
      }
      case 'LWPOLYLINE': {
        const pts = vertices(r.tags);
        return pts.length > 1 ? [{ type: 'polyline', pts, closed: !!(r.num(70) & 1) }] : [];
      }
      case 'TEXT': case 'ATTRIB': return this.textEntity(r);
      case 'ATTDEF': return [];
      case 'MTEXT': return this.mtext(r);
      case 'INSERT': return this.insert(r);
      case 'SEQEND': return [];
      case 'SPLINE': return this.spline(r);
      case 'HATCH': return this.hatch(r);
      case 'DIMENSION': return this.dimension(r);
      case 'SOLID': case 'TRACE': {
        const pts = [r.pt(10), r.pt(11), ...(r.has(13) ? [r.pt(13)] : []), r.pt(12)];
        return [{ type: 'hatch', loops: [{ pts, closed: true }], pattern: 'SOLID', scale: 1, angle: 0 }];
      }
      case '3DFACE': return [{ type: 'polyline', pts: [r.pt(10), r.pt(11), r.pt(12), r.pt(13)], closed: true }];
      case 'LEADER': {
        const pts = vertices(r.tags);
        return pts.length > 1 ? [{ type: 'polyline', pts: pts.map(({ x, y }) => ({ x, y })), closed: false }] : [];
      }
      default: return null;
    }
  }

  private oldPolyline(r: Rec): Draft[] | null {
    const pts: PVertex[] = [];
    const flags = r.num(70);
    for (let t = this.rec(); t; t = this.rec()) {
      if (t.type === 'SEQEND') break;
      if (t.type !== 'VERTEX') { this.peeked = { code: 0, value: t.type }; break; }
      // Punkty sterujące krzywej wygładzonej (16) nie leżą na linii.
      if (!(t.num(70) & 16)) { const b = t.num(42); pts.push(b ? { ...t.pt(10), bulge: b } : t.pt(10)); }
    }
    if (flags & (16 | 64)) return null;
    return pts.length > 1 ? [{ type: 'polyline', pts, closed: !!(flags & 1) }] : [];
  }

  private textEntity(r: Rec): Draft[] {
    const text = decode(r.str(1) ?? '');
    if (!text.trim()) return [];
    const h72 = r.num(72);
    const v73 = r.type === 'ATTRIB' ? r.num(74) : r.num(73);
    const anchored = (h72 !== 0 || v73 !== 0) && h72 !== 3 && h72 !== 5 && r.has(11);
    const ha: HAlign = !anchored ? 'left' : h72 === 1 || h72 === 4 ? 'center' : h72 === 2 ? 'right' : 'left';
    const va = !anchored ? 'base' : h72 === 4 || v73 === 2 ? 'middle' : v73 === 3 ? 'top' : 'base';
    return [{ type: 'text', p: anchored ? r.pt(11) : r.pt(10), h: r.num(40, 2.5) || 2.5, rot: normAngle(r.num(50) * DEG), text, ha, va }];
  }

  private mtext(r: Rec): Draft[] {
    const raw = r.tags.filter((t) => t.code === 3).map((t) => t.value).join('') + (r.str(1) ?? '');
    const text = plainMText(raw);
    if (!text.trim()) return [];
    const at = Math.min(9, Math.max(1, r.num(71, 1)));
    const h = r.num(40, 2.5) || 2.5;
    const rot = r.has(11) ? angleOf(r.pt(11)) : r.num(50) * DEG;
    const row = Math.floor((at - 1) / 3);
    const lines = text.split('\n').length;
    const p = row === 2 ? polar(r.pt(10), rot + Math.PI / 2, (lines - 1) * LINE_SPACING * h) : r.pt(10);
    return [{ type: 'text', p, h, rot: normAngle(rot), text, ha: (['left', 'center', 'right'] as const)[(at - 1) % 3]!, va: (['top', 'middle', 'base'] as const)[row]! }];
  }

  private insert(r: Rec): Draft[] {
    const block = decode(r.str(2) ?? '');
    const p = r.pt(10);
    const rot = normAngle(r.num(50) * DEG);
    const base = { type: 'insert', block, sx: r.num(41, 1) || 1, sy: r.num(42, 1) || 1, rot } as const;
    const cols = Math.min(1000, Math.max(1, r.num(70, 1)));
    const rows = Math.min(1000, Math.max(1, r.num(71, 1)));
    const out: Draft[] = [];
    for (let i = 0; i < cols; i++)
      for (let j = 0; j < rows; j++) {
        const d = { x: i * r.num(44), y: j * r.num(45) };
        out.push({ ...base, p: add(p, { x: d.x * Math.cos(rot) - d.y * Math.sin(rot), y: d.x * Math.sin(rot) + d.y * Math.cos(rot) }) });
      }
    return out;
  }

  private spline(r: Rec): Draft[] {
    const ctrl = vertices(r.tags.filter((t) => t.code === 10 || t.code === 20));
    const fit = vertices(r.tags.filter((t) => t.code === 11 || t.code === 21).map((t) => ({ code: t.code - 1, value: t.value })));
    const pts = ctrl.length > 1 ? evalSpline(r.num(71, 3), r.all(40), ctrl, r.all(41)) : fit;
    this.notes.add('Splajny zamieniono na polilinie');
    return pts.length > 1 ? [{ type: 'polyline', pts, closed: false }] : [];
  }

  private hatch(r: Rec): Draft[] {
    const loops = hatchLoops(r.tags);
    if (!loops.length) return [];
    const name = decode(r.str(2) ?? '').toUpperCase();
    const solid = r.num(70) === 1;
    if (!solid && !HATCHES[name]) this.notes.add(`Wzór kreskowania ${name} zastąpiono wzorem ANSI31`);
    const pattern = solid ? 'SOLID' : HATCHES[name] ? name : 'ANSI31';
    const first = HATCHES[pattern]!.lines[0];
    // Skalę liczymy z faktycznego odstępu linii: calowe i metryczne definicje wzorów różnią się 25,4 raza.
    const spacing = Math.hypot(r.num(45), r.num(46));
    const known = HATCHES[name] && first && spacing > 0;
    const scale = known ? spacing / Math.hypot(first.dx, first.dy) : r.num(41, 1) || 1;
    return [{ type: 'hatch', loops, pattern, scale, angle: r.num(52) * DEG }];
  }

  private dimension(r: Rec): Draft[] | null {
    const kind = r.num(70) & 7;
    const raw = decode(r.str(1) ?? '');
    const text = raw && raw !== '<>' ? { text: plainMText(raw) } : {};
    this.dimStyle ??= (r.str(3) ?? 'STANDARD').trim().toUpperCase();
    const [a, b, def] = [r.pt(13), r.pt(14), r.pt(10)];
    switch (kind) {
      case 0: return [{ type: 'dim', kind: 'linear', a, b, at: def, angle: r.num(50) * DEG, ...text }];
      case 1: return [{ type: 'dim', kind: 'aligned', a, b, at: def, ...text }];
      case 3: case 4: {
        const edge = r.pt(15);
        const c = kind === 4 ? def : mid(def, edge);
        if (dist(c, edge) === 0) return [];
        const leader = r.num(40);
        const own = [APP, OLD_APP].includes(r.str(1001)?.trim() ?? '') && r.has(1010);
        const at = own ? r.pt(1010) : leader > 0 ? add(edge, mul(norm(sub(edge, c)), leader)) : lerp(c, edge, Math.min(1, Math.max(0.1, projectT(r.pt(11), c, edge))));
        return [{ type: 'dim', kind: kind === 4 ? 'radius' : 'diameter', a: c, b: edge, at, ...text }];
      }
      case 5: return [{ type: 'dim', kind: 'angular', a, b, c: r.pt(15), at: def, ...text }];
      case 2: {
        const [p, q] = [r.pt(15), def];
        const d1 = sub(b, a);
        const d2 = sub(q, p);
        const k = d1.x * d2.y - d1.y * d2.x;
        if (Math.abs(k) < 1e-12) return [];
        const t = ((p.x - a.x) * d2.y - (p.y - a.y) * d2.x) / k;
        const c = add(a, mul(d1, t));
        const far = (m: Vec, n: Vec) => (dist(m, c) > dist(n, c) ? m : n);
        return [{ type: 'dim', kind: 'angular', a: far(a, b), b: far(p, q), c, at: r.pt(16), ...text }];
      }
      default: {
        // Wymiary współrzędnościowe wczytujemy jako zwykłą grafikę z ich bloku.
        const parts = this.dimBlocks.get((r.str(2) ?? '').toUpperCase());
        return parts ? parts.map(strip) : null;
      }
    }
  }
}

// ── Pomocnicze ──────────────────────────────────────────────────────────────

const rgb = (n: number): string => `#${(n & 0xffffff).toString(16).padStart(6, '0')}`;
const round = (n: number): number => Number(n.toPrecision(10));

export function decode(s: string): string {
  return s
    .replace(/\\U\+([0-9a-f]{4})/gi, (_, h: string) => String.fromCharCode(Number.parseInt(h, 16)))
    .replace(/%%c/gi, 'Ø').replace(/%%d/gi, '°').replace(/%%p/gi, '±').replace(/%%[uok]/gi, '').replace(/%%(\d{3})/g, (_, n: string) => String.fromCharCode(Number(n)))
    .trimEnd();
}

/** MTEXT bez formatowania: zostają litery i podziały wierszy. */
export function plainMText(raw: string): string {
  let out = '';
  const s = decode(raw);
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === '{' || c === '}') continue;
    if (c === '^' && s[i + 1] === 'J') { out += '\n'; i++; continue; }
    if (c === '^' && s[i + 1] === 'I') { out += ' '; i++; continue; }
    if (c !== '\\') { out += c; continue; }
    const k = s[++i];
    if (k === undefined) break;
    if (k === 'P' || k === 'X') out += '\n';
    else if (k === '~') out += ' ';
    else if (k === '\\' || k === '{' || k === '}') out += k;
    else if (k === 'S') {
      const end = s.indexOf(';', i);
      if (end < 0) break;
      out += s.slice(i + 1, end).replace(/[\^#]/, '/').replace(/\s*\/\s*/, '/');
      i = end;
    } else if ('ACcFfHQTWp'.includes(k)) {
      const end = s.indexOf(';', i);
      if (end < 0) break;
      i = end;
    } else if (!'LlOoKkN'.includes(k)) out += k;
  }
  return out;
}

function vertices(tags: readonly Tag[]): PVertex[] {
  const pts: { x: number; y: number; bulge?: number }[] = [];
  for (const t of tags) {
    if (t.code === 10) pts.push({ x: toNum(t.value, 0), y: 0 });
    const p = pts[pts.length - 1];
    if (!p) continue;
    if (t.code === 20) p.y = toNum(t.value, 0);
    else if (t.code === 42 && toNum(t.value, 0) !== 0) p.bulge = toNum(t.value, 0);
  }
  return pts;
}

/** Punkty na krzywej B-sklejanej (algorytm de Boora), także wymiernej. */
export function evalSpline(degree: number, knots: readonly number[], ctrl: readonly Vec[], weights: readonly number[]): Vec[] {
  const p = Math.min(Math.max(1, Math.round(degree)), ctrl.length - 1);
  if (knots.length !== ctrl.length + p + 1) return [...ctrl];
  const w = (i: number) => (weights.length === ctrl.length ? weights[i]! : 1) || 1;
  const spans: number[] = [];
  for (let k = p; k < ctrl.length; k++) if (knots[k + 1]! > knots[k]!) spans.push(k);
  if (!spans.length) return [...ctrl];
  const per = p === 1 ? 1 : Math.max(4, Math.min(24, Math.ceil(600 / spans.length)));
  const at = (k: number, t: number): Vec => {
    const d = Array.from({ length: p + 1 }, (_, j) => { const i = j + k - p; const c = ctrl[i]!; return [c.x * w(i), c.y * w(i), w(i)] as [number, number, number]; });
    for (let r = 1; r <= p; r++)
      for (let j = p; j >= r; j--) {
        const lo = knots[j + k - p]!;
        const span = knots[j + 1 + k - r]! - lo;
        const a = span > 0 ? (t - lo) / span : 0;
        d[j] = d[j]!.map((x, i) => (1 - a) * d[j - 1]![i]! + a * x) as [number, number, number];
      }
    const [x, y, z] = d[p]!;
    return { x: x / z, y: y / z };
  };
  const out: Vec[] = [];
  spans.forEach((k, s) => {
    const [a, b] = [knots[k]!, knots[k + 1]!];
    for (let i = s ? 1 : 0; i <= per; i++) out.push(at(k, a + ((b - a) * i) / per));
  });
  return out;
}

/** Kontury kreskowania: polilinie albo listy krawędzi. Kody się powtarzają, więc czytamy je po kolei. */
function hatchLoops(tags: readonly Tag[]): Path[] {
  let i = tags.findIndex((t) => t.code === 91);
  if (i < 0) return [];
  const count = toNum(tags[i++]!.value, 0);
  const seek = (code: number): number => {
    while (i < tags.length && tags[i]!.code !== code) i++;
    return i < tags.length ? toNum(tags[i++]!.value, 0) : 0;
  };
  const point = (code: number): Vec => ({ x: seek(code), y: seek(code + 10) });
  const loops: Path[] = [];
  for (let n = 0; n < count && i < tags.length; n++) {
    const flags = seek(92);
    if (flags & 2) {
      seek(73);
      const total = seek(93);
      const pts: { x: number; y: number; bulge?: number }[] = [];
      while (i < tags.length && pts.length <= total) {
        const t = tags[i]!;
        if (t.code === 10) { if (pts.length === total) break; pts.push({ x: toNum(t.value, 0), y: 0 }); }
        else if (t.code === 20 && pts.length) pts[pts.length - 1]!.y = toNum(t.value, 0);
        else if (t.code === 42 && pts.length) { const b = toNum(t.value, 0); if (b) pts[pts.length - 1]!.bulge = b; }
        else break;
        i++;
      }
      if (pts.length > 1) loops.push({ pts, closed: true });
      continue;
    }
    const edges = Math.min(seek(93), 100000);
    const curves: Curve[] = [];
    const chain = (pts: readonly Vec[]) => { for (let k = 1; k < pts.length; k++) curves.push(seg(pts[k - 1]!, pts[k]!)); };
    for (let e = 0; e < edges && i < tags.length; e++) {
      const type = seek(72);
      if (type === 1) curves.push(seg(point(10), point(11)));
      else if (type === 2) {
        const c = point(10);
        const r = seek(40);
        let [a0, a1] = [seek(50) * DEG, seek(51) * DEG];
        const ccw = seek(73) !== 0;
        // Łuki „zgodnie z zegarem” mają kąty zapisane z przeciwnym znakiem.
        if (!ccw) [a0, a1] = [-a0, -a1];
        const span = normAngle(ccw ? a1 - a0 : a0 - a1) || TAU;
        curves.push(arc(c, r, a0, ccw ? span : -span));
      } else if (type === 3) {
        const c = point(10);
        const major = point(11);
        const ratio = seek(40);
        const [t0, t1] = [seek(50) * DEG, seek(51) * DEG];
        const ccw = seek(73) !== 0;
        const el = { type: 'ellipse', c, major, ratio, t0: ccw ? t0 : -t1, t1: ccw ? t1 : -t0 } as EllipseEnt;
        const pts = ellipsePoints(el, len(major) * 1e-3);
        chain(ccw ? pts : pts.reverse());
      } else if (type === 4) {
        const degree = seek(94);
        const rational = seek(73) !== 0;
        seek(74);
        const [nk, nc] = [seek(95), seek(96)];
        const knots: number[] = [];
        for (let k = 0; k < nk && i < tags.length; k++) knots.push(seek(40));
        const ctrl: Vec[] = [];
        const weights: number[] = [];
        for (let k = 0; k < nc && i < tags.length; k++) { ctrl.push(point(10)); if (rational) weights.push(seek(42)); }
        if (ctrl.length > 1) chain(evalSpline(degree, knots, ctrl, weights));
      } else break;
    }
    if (curves.length) loops.push(curvesToPath(curves, true));
  }
  return loops;
}

