import { type Curve, type Path, type PVertex, arc, curvesToPath, flatten, seg } from '../geometry/curves';
import { type Mat, apply, compose, det, rotation, scaling, translation } from '../geometry/mat';
import { I3, type Vec3 } from '../geometry/mat3d';
import { clipSegment } from '../geometry/clip';
import { boxOf, emptyBox, inflate, isEmpty, union } from '../geometry/bbox';
import { dimLabel, formatNumber } from '../document/dimension';
import { isFit, parseTol } from '../document/tolerance';
import { type Vec, DEG, TAU, add, angleOf, dist, len, mid, mul, norm, normAngle, polar, projectT, lerp, sub } from '../geometry/vec';
import { type Context, boundsOf, curveToDraft, curvesOf, ellipsePoints, strip, transform } from '../document/entity';
import { undocked } from '../document/finish';
import { leaderShape, leaderSide } from '../document/leader';
import { partsShape } from '../document/parts';
import { LINE_SPACING, textBox, wrapText } from '../document/strokeFont';
import {
  type BlockDef, DEFAULT_LAYER, DEFAULT_SETTINGS, type Draft, type DimEnt, type DimTol, type EllipseEnt, type Entity, type EntityId, type HAlign, type Layer, type LeaderEnt, type Linetype, type PartsEnt, type Picture, type Settings, type Sheet, type TextEnt, UNIT_MM, type Units, paperMm, paperUnit,
} from '../document/types';
import { HATCHES, LINETYPES, WEIGHTS } from '../render/patterns';
import { aciToColor } from './aci';
import { type LeaderParts, type Tag, arrowhead, faceEdges, flatDraft, gridFaces, hatchPattern, meshGrid, meshShapes, multileader, multiline, objectAxes, toNum, toleranceRows } from './dxfParts';
import { APP, FRAME_MARK, LEADER_MARK, LEADER_PART, NO_PLOT, OLD_APP, PARTS_MARK } from './dxfWrite';
import { Drawing } from '../document/document';
import { layoutFrame } from '../document/layout';
import { canBound, confirmed } from '../document/hatch';
import { type DrawingData, isEntity } from './native';

export interface DxfResult extends DrawingData {
  /** Czego nie udało się przenieść; użytkownik powinien to zobaczyć. */
  notes: string[];
}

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

interface LeaderInfo extends LeaderParts {
  /** Uchwyt opisu; null = opis jest ostatnim z obiektów made. */
  note: string | null;
  own: { look: string; end: string } | null;
  /** Obiekty, z których odnośnik składa się w pliku. */
  made: EntityId[];
}

/**
 * Dopasowuje odnośnik do pliku tak, żeby tekst stał dokładnie tam, gdzie stał; różnicę przejmuje załamanie linii.
 * off mówi, jak bardzo linia się przy tym zmienia; od 1 w górę rzuca się to w oczy.
 */
function fitted(e: LeaderEnt, text: TextEnt, info: LeaderInfo, s: Settings): { e: LeaderEnt; off: number } {
  const shape = leaderShape(e, s);
  const arrow = s.dimArrow * paperUnit(s) * (e.size ?? 1);
  const bad = { e, off: Infinity };
  if (!shape.quad || Math.abs(Math.sin(text.rot)) > 1e-3 || Math.cos(text.rot) < 0) return bad;
  if (info.arrow && (info.arrow > arrow * 2.2 || info.arrow < arrow / 2.2)) return bad;
  const [a, b] = [boxOf(shape.quad), boxOf(textBox(text))];
  const d = { x: leaderSide(e) > 0 ? b.minX - a.minX : b.maxX - a.maxX, y: (b.minY + b.maxY - a.minY - a.maxY) / 2 };
  const next = { ...e, at: add(e.at, d) };
  const leg = Math.min(...e.tips.map((p) => dist(p, e.at)));
  return leaderSide(next) === leaderSide(e) ? { e: next, off: Math.max(Math.abs(d.x) / (4 * text.h), Math.abs(d.y) / text.h, len(d) / (leg * 0.6 || 1)) } : bad;
}

/** Rekord DXF: typ i pary kod–wartość w kolejności z pliku. */
class Rec {
  constructor(readonly type: string, readonly tags: Tag[]) {}
  str(code: number): string | undefined { return this.tags.find((t) => t.code === code)?.value; }
  num(code: number, def = 0): number { const s = this.str(code); return s === undefined ? def : toNum(s, def); }
  has(code: number): boolean { return this.tags.some((t) => t.code === code); }
  pt(code: number): Vec { return { x: this.num(code), y: this.num(code + 10) }; }
  pt3(code: number): Vec3 { return { ...this.pt(code), z: this.num(code + 20) }; }
  all(code: number): number[] { return this.tags.filter((t) => t.code === code).map((t) => toNum(t.value, 0)); }
}

class Reader {
  private pos = 0;
  private peeked: Tag | null = null;
  private readonly header = new Map<string, Tag[]>();
  private readonly layers = new Map<string, Layer>();
  private readonly styles = new Map<string, Rec>();
  /** Definicje typów linii inne niż wbudowane. */
  private readonly linetypes = new Map<string, Linetype>();
  private readonly solid = new Set<string>();
  private readonly blocks = new Map<string, BlockDef>();
  private readonly skipped = new Map<string, number>();
  private readonly notes = new Set<string>();
  /** Nazwy warstw i bloków według uchwytów z pliku. */
  private readonly layerByHandle = new Map<string, string>();
  private readonly blockByHandle = new Map<string, string>();
  /** Zawartość przestrzeni papieru według nazwy bloku; *PAPER_SPACE to aktywny arkusz. */
  private readonly paper = new Map<string, Entity[]>();
  private readonly frames = new Set<Entity>();
  /** Uchwyt → obiekt oraz uchwyty obrysu zapisane przy kreskowaniach skojarzonych. */
  private readonly byHandle = new Map<string, EntityId>();
  private readonly hatchFrom = new Map<EntityId, string[]>();
  private unlinked = 0;
  /** Obiekty z wysokością (kod 39): w AutoCAD-zie to pionowe ściany. */
  private raised = 0;
  /** Numer okna z pliku; 0, gdy arkusza nigdy nie otwarto i program nie nadał numerów. */
  private readonly windowIds = new Map<Entity, number>();
  /** Linie konstrukcyjne: na razie krótki odcinek wyznaczający kierunek. */
  private readonly endless = new Map<Entity, 'line' | 'ray'>();
  private readonly dimInfo = new Map<Entity, { block: string; text: number }>();
  /** Styl pierwszego wymiaru staje się ustawieniem rysunku, pozostałe zapisują różnicę. */
  private dimBase: { scale: number; text: number; arrow: number; decimals: number; comma: boolean } | null = null;
  /** Szerokość liter według stylu: razem ze współczynnikiem stylu i samego kroju. */
  private readonly textStyles = new Map<string, number>();
  private readonly fontOnly = new Map<string, number>();
  private readonly layoutRecs: Rec[] = [];
  /** Obraz wskazuje definicję w sekcji OBJECTS, a dopiero ona zna nazwę pliku. */
  private readonly imageDefs = new Map<string, string>();
  private readonly imageFrom = new Map<EntityId, string>();
  private readonly pictures = new Map<string, Picture>();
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
    let embedded = false;
    for (let n = this.tag(); n; n = this.tag()) {
      if (n.code === 0) { this.peeked = n; break; }
      // Obiekt osadzony (od R2018) używa tych samych kodów w innym znaczeniu.
      if (n.code === 101 && n.value.startsWith('Embedded Object')) embedded = true;
      if (!embedded) tags.push(n);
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
    entities = this.pictured(entities);
    for (const [name, b] of this.blocks) this.blocks.set(name, { ...b, entities: this.pictured(b.entities) });
    for (const [name, list] of this.paper) this.paper.set(name, this.pictured(list));
    const settings = this.settings();
    const ctx = { blocks: this.blocks, settings };
    const finish = (list: Entity[]): Entity[] => this.linked(this.bound(this.leaders(this.parts(this.known(list), settings), settings).map((e) => this.dimText(e, settings)), ctx), ctx);
    entities = finish(entities);
    for (const [name, b] of this.blocks) this.blocks.set(name, { ...b, entities: this.linked(this.leaders(this.parts(this.known(b.entities as Entity[]), settings), settings).filter((e) => !this.endless.has(e)).map((e) => this.dimText(e, settings)), ctx) });
    const paper = { ...settings, units: 'mm' as const, annoScale: 1 };
    for (const [name, list] of this.paper) this.paper.set(name, this.linked(this.bound(this.leaders(this.parts(this.known(list), paper), paper).map((e) => this.dimText(e, paper)), ctx), ctx));
    const layouts = this.sheets(settings);
    if (this.kept) this.notes.add(`Przy wymiarach (${this.kept}) został tekst z pliku, bo ma inny zapis niż w programie. Po zmianie rozmiaru popraw go ręcznie`);
    const drawn = [...entities, ...layouts.flatMap((l) => l.entities)];
    // Nieużywane bloki z podkreśleniem to groty strzałek wymiarowych, a nie bloki użytkownika.
    const used = new Set([...drawn, ...[...this.blocks.values()].flatMap((b) => b.entities)].map((e) => (e.type === 'insert' ? e.block : '')));
    for (const name of [...this.blocks.keys()]) if ((name.startsWith('_') || this.partsBlocks.has(name)) && !used.has(name)) this.blocks.delete(name);
    const everything = [...drawn, ...[...this.blocks.values()].flatMap((b) => b.entities)];
    for (const e of everything) if (!this.layers.has(e.layer)) this.layers.set(e.layer, { ...DEFAULT_LAYER, name: e.layer });
    if (settings.currentLayer !== NO_PLOT && !everything.some((e) => e.layer === NO_PLOT)) this.layers.delete(NO_PLOT);
    if (this.raised) this.notes.add(`Obiekty z wysokością (${this.raised}) wczytano płasko. Zamknięte obrysy zamieni w bryły komenda EXTRUDE`);
    if (this.unlinked) this.notes.add(`Kreskowania (${this.unlinked}) wczytano bez powiązania z obrysem. Nie zmienią się razem z nim`);
    if (['3DSOLID', 'BODY', 'SURFACE', 'REGION'].some((k) => this.skipped.has(k))) this.notes.add('Bryły 3DSOLID mają w DXF zamknięty format. Zapisz je w swoim programie jako STEP i otwórz ten plik');
    if (this.skipped.size) this.notes.add(`Pominięto nieobsługiwane obiekty: ${[...this.skipped].map(([k, n]) => `${k} (${n})`).join(', ')}`);
    // Pliki niosą całe biblioteki typów linii; zostają tylko użyte.
    const lines = new Set([...everything.map((e) => e.linetype), ...[...this.layers.values()].map((l) => l.linetype)]);
    const linetypes = [...this.linetypes.values()].filter((t) => lines.has(t.name));
    return { settings: linetypes.length ? { ...settings, ltScale: this.head('$LTSCALE', 1) || 1, ltPaper: this.head('$PSLTSCALE', 1) !== 0 } : settings, linetypes, layers: [...this.layers.values()], blocks: [...this.blocks.values()], entities, layouts, notes: [...this.notes] };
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
    const units: Units = ({ 1: 'in', 2: 'ft', 5: 'cm', 6: 'm' } as const)[this.head('$INSUNITS', 4)] ?? 'mm';
    // Rysunki calowe podają wielkości na papierze w calach.
    const mm = paperMm(units);
    const base = this.dimBase;
    const scale = base?.scale ?? (this.head(mm === 1 ? '$LTSCALE' : '$DIMSCALE', 1) || 1);
    const layer = decode(this.header.get('$CLAYER')?.[0]?.value ?? '0');
    const size = (n: number, def: number) => (n > 0 ? round(n * mm) : def);
    const { comma: _, ...rest } = DEFAULT_SETTINGS;
    return {
      ...rest, units,
      annoScale: round((scale > 0 ? scale : 1) * (UNIT_MM[units] / mm)),
      dimText: size(base?.text ?? this.head('$DIMTXT', 0), DEFAULT_SETTINGS.dimText),
      dimArrow: size(base?.arrow ?? this.head('$DIMASZ', 0), DEFAULT_SETTINGS.dimArrow),
      decimals: Math.min(8, Math.max(0, Math.round(base?.decimals ?? this.head('$DIMDEC', 1)))),
      currentLayer: this.layers.has(layer) ? layer : '0',
      ...((base ? base.comma : this.head('$DIMDSEP', 46) === 44) && { comma: true as const }),
    };
  }

  // ── Porządki po wczytaniu całości ─────────────────────────────────────────

  private kept = 0;

  /** Odrzuca wstawienia bloków, których w pliku nie ma. */
  private known(list: readonly Entity[]): Entity[] {
    return list.filter((e) => {
      if (e.type !== 'insert' || this.blocks.has(e.block)) return true;
      this.notes.add(`Pominięto wstawienia bloku „${e.block}”, bo plik go nie zawiera`);
      return false;
    });
  }

  /**
   * Porównuje nasz opis wymiaru z tym, który widać w pliku. Gdy autor używał innego zapisu
   * (stopy i cale, tolerancje, dopiski ze stylu), zostaje jego tekst.
   */
  private dimText(e: Entity, settings: Settings): Entity {
    const info = this.dimInfo.get(e);
    if (e.type !== 'dim' || !info) return e;
    const { size: _, ...rest } = e;
    const base = this.dimBase!.scale * this.dimBase!.text;
    const size = info.text / base;
    const dim: DimEnt = Math.abs(size - 1) > 0.01 ? { ...rest, size: round(size) } : rest;
    const seen = (this.dimBlocks.get(info.block) ?? []).filter((t): t is TextEnt => t.type === 'text').map((t) => t.text.replace(/\n/g, ' ')).join(' ').trim();
    if (!seen || sameLabel(seen, dimLabel(dim, settings), !!dim.tol)) return dim;
    this.kept++;
    const { tol: __, ...plain } = dim;
    return { ...plain, text: seen };
  }

  /** Odtwarza skojarzenie kreskowań. Zostaje tylko takie, z którego naprawdę wychodzi zapisany obrys. */
  private linked(list: Entity[], ctx: Context): Entity[] {
    if (!list.some((e) => this.hatchFrom.has(e.id))) return list;
    const byId = new Map(list.map((e) => [e.id, e]));
    return list.map((e) => {
      const from = this.hatchFrom.get(e.id);
      if (e.type !== 'hatch' || !from?.length) return e;
      const found = [...new Set(from)].map((h) => byId.get(this.byHandle.get(h) ?? -1)).filter((x): x is Entity => !!x && canBound(x));
      if (found.length === new Set(from).size && confirmed(e, found, ctx)) return { ...e, assoc: found.map((x) => x.id) };
      this.unlinked++;
      return e;
    });
  }

  /** Przycina linie nieskończone do obrysu reszty rysunku. */
  private bound(list: Entity[], ctx: Context): Entity[] {
    if (!list.some((e) => this.endless.has(e))) return list;
    const rest = list.filter((e) => !this.endless.has(e));
    let box = rest.reduce((b, e) => (e.type === 'viewport' ? b : union(b, boundsOf(e, ctx))), emptyBox());
    if (isEmpty(box)) box = list.reduce((b, e) => union(b, boundsOf(e, ctx)), emptyBox());
    const margin = Math.max(box.maxX - box.minX, box.maxY - box.minY, 1) * 0.05;
    box = inflate(box, margin);
    this.notes.add('Linie konstrukcyjne (XLINE, RAY) skrócono do obrysu rysunku');
    return list.flatMap((e): Entity[] => {
      const kind = this.endless.get(e);
      if (!kind || e.type !== 'line') return [e];
      const reach = dist(e.a, { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 }) + (box.maxX - box.minX) + (box.maxY - box.minY);
      const u = norm(sub(e.b, e.a));
      const from = kind === 'ray' ? e.a : add(e.a, mul(u, -reach));
      const to = add(e.a, mul(u, reach));
      const c = clipSegment(from.x, from.y, to.x, to.y, box);
      return c ? [{ ...e, a: { x: c[0], y: c[1] }, b: { x: c[2], y: c[3] } }] : [];
    });
  }

  private readTables(): void {
    for (let r = this.rec(); r && r.type !== 'ENDSEC' && r.type !== 'EOF'; r = this.rec()) {
      const name = decode(r.str(2) ?? '');
      if (r.type === 'BLOCK_RECORD') this.blockByHandle.set(r.str(5)?.trim() ?? '', name);
      if (r.type === 'LTYPE') {
        const key = name.toUpperCase();
        const dashes = r.all(49);
        const same = LINETYPES[key]?.dashes;
        if (!dashes.length) this.solid.add(key);
        else if (!(same && same.length === dashes.length && same.every((d, i) => Math.abs(d - dashes[i]!) < 1e-6))) this.linetypes.set(key, { name: key, label: decode(r.str(3) ?? '') || key, dashes });
      }
      else if (r.type === 'STYLE') {
        const font = fontWidth(r);
        this.fontOnly.set(name.toUpperCase(), font);
        this.textStyles.set(name.toUpperCase(), font * (r.num(41, 1) || 1));
      }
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
    // Model z tysięcy ścian 3DFACE to kilka brył, więc ściany czekają na siebie i łączą się wspólnymi krawędziami.
    const walls = new Map<string, { look: ReturnType<Reader['common']>; target: Entity[]; recs: Rec[] }>();
    for (let r = this.rec(); r; r = this.rec()) {
      if (r.type === end) break;
      if (r.type === 'ENDSEC' || r.type === 'EOF' || r.type === 'BLOCK') { this.peeked = { code: 0, value: r.type }; break; }
      // Niewidoczne: warianty bloków dynamicznych i ukryte atrybuty.
      if (r.num(60) === 1 || (r.type === 'ATTRIB' && r.num(70) & 1)) { if (r.type === 'POLYLINE') this.oldPolyline(r); continue; }
      let drafts: Draft[] | null;
      const paper = onPaper || (end === 'ENDSEC' && r.num(67) === 1);
      if (paper && !onPaper) {
        target = this.paper.get('*PAPER_SPACE') ?? [];
        this.paper.set('*PAPER_SPACE', target);
      } else target = out;
      if (r.type === '3DFACE') {
        const look = this.common(r);
        const key = JSON.stringify([look, target === out]);
        const wall = walls.get(key);
        if (wall) wall.recs.push(r); else walls.set(key, { look, target, recs: [r] });
        continue;
      }
      if (r.type === 'POLYLINE') drafts = this.oldPolyline(r);
      else if (r.type === 'VIEWPORT') drafts = paper ? this.viewport(r) : [];
      else drafts = this.convert(r);
      if (!drafts) { this.skipped.set(r.type, (this.skipped.get(r.type) ?? 0) + 1); continue; }
      const common = this.common(r);
      if (Math.abs(r.num(39)) > 1e-9 && ['LINE', 'CIRCLE', 'ARC', 'LWPOLYLINE', 'POLYLINE'].includes(r.type)) this.raised++;
      const axes = this.axesOf(r);
      const leader = this.pendingLeader;
      this.pendingLeader = null;
      const made: EntityId[] = [];
      for (let d of drafts) {
        if (axes && d.type !== 'viewport' && d.type !== 'solid') {
          const placed = this.project(d, r, axes);
          if (!placed) continue;
          d = placed;
        }
        const e = { ...d, ...common, ...(d.layer !== undefined && (d.layer !== '0' || d.type === 'viewport') && { layer: d.layer }), id: this.id++ } as Entity;
        if (isEntity(e)) {
          target.push(e);
          made.push(e.id);
          if (this.pendingFrame && e.type === 'leader') { this.frameHeights.set(e.id, this.pendingFrame); this.pendingFrame = 0; }
          if (r.str(1001)?.trim() === APP && r.str(1000)?.trim() === FRAME_MARK) this.frames.add(e);
          if (e.type === 'insert' && r.str(1001)?.trim() === APP && r.str(1000)?.trim() === PARTS_MARK) this.partsData.set(e.id, r.tags.filter((t) => t.code === 1000).slice(1).map((t) => t.value.trim().slice(1, -1)).join(''));
          if (r.str(1001)?.trim() === APP && r.str(1000)?.trim() === LEADER_PART) this.leaderBits.set(e.id, (r.str(1005) ?? '').trim().toUpperCase());
          const handle = r.str(5)?.trim().toUpperCase();
          if (handle && !this.byHandle.has(handle)) this.byHandle.set(handle, e.id);
          if (e.type === 'hatch' && r.type === 'HATCH' && r.num(71) === 1) this.hatchFrom.set(e.id, sourceHandles(r.tags));
          if (e.type === 'image') this.imageFrom.set(e.id, (r.str(340) ?? '').trim().toUpperCase());
          if (e.type === 'viewport') this.windowIds.set(e, r.num(69));
          else if (r.type === 'XLINE' || r.type === 'RAY') this.endless.set(e, r.type === 'RAY' ? 'ray' : 'line');
          else if (e.type === 'dim') this.dimInfo.set(e, { block: (r.str(2) ?? '').trim().toUpperCase(), text: this.dimTextHeight(r) });
        }
        else this.skipped.set(`${r.type} z błędnymi danymi`, (this.skipped.get(`${r.type} z błędnymi danymi`) ?? 0) + 1);
      }
      if (leader && made.length === drafts.length) this.leaderInfo.push({ ...leader, made });
    }
    for (const { look, target: to, recs } of walls.values()) for (const d of faceDrafts(recs)) {
      const e = { ...d, ...look, id: this.id++ } as Entity;
      if (isEntity(e)) to.push(e);
    }
    return out;
  }

  // ── Arkusze ───────────────────────────────────────────────────────────────

  private readObjects(): void {
    for (let r = this.rec(); r && r.type !== 'ENDSEC' && r.type !== 'EOF'; r = this.rec()) {
      if (r.type === 'LAYOUT') this.layoutRecs.push(r);
      else if (r.type === 'IMAGEDEF') this.imageDefs.set((r.str(5) ?? '').trim().toUpperCase(), decode(r.str(1) ?? ''));
    }
  }

  /** Obrazy z tą samą definicją dostają wspólny plik. DXF go nie zawiera, więc na razie znamy tylko nazwę. */
  private pictured(list: readonly Entity[]): Entity[] {
    return list.map((e) => {
      if (e.type !== 'image') return e;
      const from = this.imageFrom.get(e.id) ?? '';
      const key = `${from}|${e.picture.w}|${e.picture.h}`;
      let picture = this.pictures.get(key);
      if (!picture) this.pictures.set(key, (picture = { ...e.picture, name: this.imageDefs.get(from) || 'obraz' }));
      return { ...e, picture };
    });
  }

  private image(r: Rec): Draft[] {
    const [w, h] = [r.num(13), r.num(23)];
    if (!(w > 0 && h > 0)) return [];
    if (r.num(280) === 1 && r.num(70) & 4) {
      const [xs, ys] = [14, 24].map((c) => r.tags.filter((t) => t.code === c).map((t) => toNum(t.value, 0))) as [number[], number[]];
      const whole = Math.min(...xs) <= 0 && Math.min(...ys) <= 0 && Math.max(...xs) >= w - 1 && Math.max(...ys) >= h - 1;
      if (!whole || r.num(71) === 2) this.notes.add('Przycięte obrazy wczytano w całości');
    }
    const fade = Math.min(r.num(283) / 100, 0.95);
    return [{ type: 'image', picture: { name: '', mime: 'image/png', data: null, w, h }, p: r.pt(10), u: mul(r.pt(11), w), v: mul(r.pt(12), h), ...(fade > 0 && { fade }) }];
  }

  private viewport(r: Rec): Draft[] {
    const [w, h] = [r.num(40), r.num(41)];
    // Do wersji R14 opis widoku siedzi w danych rozszerzonych MVIEW.
    const old = r.has(45) ? null : oldView(r.tags);
    const height = old?.height ?? r.num(45);
    if (!(w > 0 && h > 0 && height > 0)) return [];
    const id = r.num(69);
    // Wyłączone okno: znacznik w kodzie 90, a na otwartym arkuszu także status 0.
    if (id !== 1 && (r.num(90) & 0x20000 || (id > 1 && r.num(68, 1) === 0))) return [];
    if (id !== 1 && (Math.abs(r.num(16)) > 1e-6 || Math.abs(r.num(26)) > 1e-6)) { this.notes.add('Pominięto rzuty 3D: program pokazuje tylko widok z góry'); return []; }
    if (Math.abs(r.num(51)) > 1e-6) this.notes.add('Rzuty obrócone wczytano bez obrotu');
    const own = r.str(1001)?.trim() === APP;
    return [{
      type: 'viewport', p: r.pt(10), w, h, center: old?.center ?? add(r.pt(17), r.pt(12)),
      // Do chwili poznania jednostek rysunku scale przechowuje wysokość widoku w modelu.
      scale: height,
      hidden: old?.hidden ?? r.tags.filter((t) => t.code === 331 || t.code === 341).map((t) => this.layerByHandle.get(t.value.trim())).filter((n): n is string => !!n),
      border: own ? r.num(1070) === 1 : decode(r.str(8) ?? '0').toUpperCase() !== NO_PLOT.toUpperCase(),
      ...(own && { layer: decode(r.str(1000) ?? '0') }),
    }];
  }

  /**
   * Pierwsze okno arkusza (nr 1) to widok samej kartki, a nie rzut. Na arkuszach, których nikt nie otworzył,
   * AutoCAD zapisuje wszystkim oknom numer 0; wtedy główne jest pierwsze z kolei.
   */
  private withoutMain(list: readonly Entity[]): Entity[] {
    const windows = list.filter((e) => e.type === 'viewport');
    const main = windows.find((e) => this.windowIds.get(e) === 1) ?? (this.windowIds.get(windows[0]!) === 0 ? windows[0] : undefined);
    return list.filter((e) => e !== main);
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
      const found = this.withoutMain(this.paper.get(block) ?? []);
      if (!found.length) continue;

      const { width, height, shift, k } = sheetSize(plot, own);
      // Niektóre programy podają marginesy, ale rysują od rogu kartki. Poznajemy to po tym, że z przesunięciem rysunek wystaje.
      const ink = found.reduce((b, e) => (e.type === 'viewport' ? b : union(b, boundsOf(e, { blocks: this.blocks, settings }))), emptyBox());
      const inside = (dx: number, dy: number) => ink.minX * k + dx > -1 && ink.minY * k + dy > -1 && ink.maxX * k + dx < width + 1 && ink.maxY * k + dy < height + 1;
      const m = compose(translation(!isEmpty(ink) && !inside(shift.x, shift.y) && inside(0, 0) ? { x: 0, y: 0 } : shift), scaling(k));
      const place = (e: Entity): Entity => {
        const t = k === 1 && !m.e && !m.f ? e : transform(e, m);
        // Skala rzutu: ile razy widok w modelu (w mm) jest większy od okna na papierze (w mm).
        return t.type === 'viewport' && e.type === 'viewport' ? { ...t, scale: round((e.scale * UNIT_MM[settings.units]) / t.h) } : t;
      };
      const mine = own.str(1001)?.trim() === APP;
      const [title, author, date] = own.tags.filter((t) => t.code === 1000).map((t) => decode(t.value));
      const marked = mine && own.num(1070) === 1 ? found.filter((e) => this.frames.has(e)) : [];
      out.push({
        sheet: {
          id: this.id++, name: name || `Arkusz ${out.length + 1}`, order: own.num(71, out.length + 1), width, height,
          frame: marked.length > 0, title: title ?? '', author: author ?? '', date: date ?? '', entities: found.filter((e) => !marked.includes(e)).map(place),
        }, frame: marked,
      });
    }
    // Pliki do R14 nie mają obiektów LAYOUT: jest jeden arkusz, a jego wymiary podają granice papieru.
    const single = this.layoutRecs.length ? [] : this.withoutMain(this.paper.get('*PAPER_SPACE') ?? []);
    if (single.length) {
      const limit = (name: string, i: number, def: number) => { const t = this.header.get(name)?.[i]; return t ? toNum(t.value, def) : def; };
      const [x, y] = [limit('$PLIMMIN', 0, 0), limit('$PLIMMIN', 1, 0)];
      const [w, h] = [limit('$PLIMMAX', 0, 420) - x, limit('$PLIMMAX', 1, 297) - y];
      const k = UNIT_MM[settings.units] === 25.4 && w < 100 ? 25.4 : 1;
      const m = compose(scaling(k), translation({ x: -x, y: -y }));
      out.push({
        sheet: {
          id: this.id++, name: 'Arkusz 1', order: 1, width: round(w > 0 ? w * k : 420), height: round(h > 0 ? h * k : 297), frame: false, title: '', author: '', date: '',
          entities: single.map((e) => { const t = transform(e, m); return t.type === 'viewport' && e.type === 'viewport' ? { ...t, scale: round((e.scale * UNIT_MM[settings.units]) / t.h) } : t; }),
        }, frame: [],
      });
    }

    // Ramkę odtwarzamy z danych arkusza tylko wtedy, gdy nikt jej nie zmienił w innym programie.
    const probe = new Drawing();
    probe.load({ entities: [], blocks: [], layers: this.layers.values(), settings, layouts: out.map((o) => o.sheet) });
    const words = (list: readonly (Entity | Draft)[]): string => list.map((e) => (e.type === 'text' ? e.text : e.type)).sort().join('|');
    return out.map(({ sheet, frame }) => {
      if (!sheet.frame || words(frame) === words(layoutFrame(probe, sheet))) return sheet;
      return { ...sheet, frame: false, entities: [...frame, ...sheet.entities] };
    });
  }

  // ── Układ obiektu (OCS) ───────────────────────────────────────────────────

  /** Osie obiektu rysowanego w innej płaszczyźnie niż XY; null, gdy nie trzeba nic przeliczać. */
  private axesOf(r: Rec): ReturnType<typeof objectAxes> | null {
    if (!r.has(230) || !OCS_TYPES.has(r.type)) return null;
    const n = { x: r.num(210), y: r.num(220), z: r.num(230, 1) };
    return Math.abs(n.x) < 1e-9 && Math.abs(n.y) < 1e-9 && n.z > 0 ? null : objectAxes(n);
  }

  /** Rzut obiektu na płaszczyznę XY, czyli widok z góry. */
  private project(d: Draft, r: Rec, { ax, ay, n }: ReturnType<typeof objectAxes>): Draft | null {
    const z = r.type === 'LWPOLYLINE' ? r.num(38) : r.num(30);
    const m: Mat = { a: ax.x, b: ax.y, c: ay.x, d: ay.y, e: n.x * z, f: n.y * z };
    const e = { layer: '0', color: null, linetype: null, weight: null, ...d, id: 1 } as Entity;
    if (Math.abs(det(m)) > 1e-6) return strip(transform(e, m));
    // Płaszczyzna widziana dokładnie z boku: zostaje jej krawędź.
    if (e.type === 'text' || e.type === 'hatch' || e.type === 'insert') return null;
    return flatDraft(curvesOf(e, { blocks: this.blocks, settings: DEFAULT_SETTINGS }).flatMap((c) => flatten(c, 0.01)).map((p) => apply(m, p)));
  }

  private common(r: Rec): Pick<Entity, 'layer' | 'color' | 'linetype' | 'weight' | 'ltScale'> {
    const aci = r.num(62, 256);
    return {
      layer: decode(r.str(8) ?? '0') || '0',
      color: r.has(420) ? rgb(r.num(420)) : aci > 0 && aci < 256 ? aciToColor(aci) : null,
      linetype: this.linetype(r.str(6)),
      weight: this.weight(r.num(370, -1)),
      ...(r.num(48, 1) > 0 && r.num(48, 1) !== 1 && { ltScale: r.num(48, 1) }),
    };
  }

  private linetype(raw: string | undefined): string | null {
    if (!raw) return null;
    const n = raw.trim().toUpperCase();
    if (n === 'BYLAYER' || n === 'BYBLOCK' || !n) return null;
    if (this.linetypes.has(n) || LINETYPES[n]) return n;
    if (this.solid.has(n)) return 'CONTINUOUS';
    return ['CENTER', 'HIDDEN', 'PHANTOM', 'DASHDOT', 'DASHED'].find((k) => n.startsWith(k)) ?? null;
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
        const pts = vertices(r.tags, r.num(43));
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
      case 'IMAGE': return this.image(r);
      case 'SOLID': case 'TRACE': {
        const pts = [r.pt(10), r.pt(11), ...(r.has(13) ? [r.pt(13)] : []), r.pt(12)];
        return [{ type: 'hatch', loops: [{ pts, closed: true }], pattern: 'SOLID', scale: 1, angle: 0 }];
      }
      case 'MESH': return solidDrafts(...subdivision(r.tags));
      case 'LEADER': {
        const pts = vertices(r.tags).map(({ x, y }) => ({ x, y }));
        if (pts.length < 2) return [];
        const st = this.dimNumbers(r);
        this.leaderParts(r, pts, st.scale * st.arrow);
        return [{ type: 'polyline', pts, closed: false }, ...(r.num(71, 1) ? arrowhead(pts[0]!, pts[1]!, st.scale * st.arrow) : [])];
      }
      case 'TOLERANCE': return this.tolerance(r);
      case 'MULTILEADER': case 'MLEADER': {
        const { drafts, parts } = multileader(r.tags, plainMText);
        if (parts && drafts.length) this.pendingLeader = { ...parts, note: null, own: null };
        return drafts.length ? drafts : null;
      }
      case 'MLINE': return multiline(r.tags, !!(r.num(71) & 2));
      case 'XLINE': case 'RAY': return len(r.pt(11)) > 1e-9 ? [{ type: 'line', a: r.pt(10), b: add(r.pt(10), r.pt(11)) }] : [];
      // Tabela ma gotowy wygląd w anonimowym bloku.
      case 'ACAD_TABLE': return [{ type: 'insert', block: decode(r.str(2) ?? ''), p: r.pt(10), sx: 1, sy: 1, rot: r.has(11) ? normAngle(angleOf(r.pt(11))) : 0 }];
      case 'ARC_DIMENSION': case 'LARGE_RADIAL_DIMENSION': return this.dimGraphics(r);
      default: return null;
    }
  }

  /** Ramka tolerancji: punkt wstawienia to środek lewego boku pierwszego wiersza. */
  private tolerance(r: Rec): Draft[] {
    const { rows, rest } = toleranceRows(decode(r.str(1) ?? ''));
    const p = r.pt(10);
    const st = this.dimNumbers(r);
    const h = st.scale * st.text;
    const turn = r.has(11) ? angleOf(r.pt(11)) : 0;
    const below = rest.map((text, i): Draft => ({ type: 'text', p: { x: p.x, y: p.y - h * (rows.length ? 2 * rows.length + 0.4 + i * 1.6 : 0.5 + i * 1.6) }, text, h, rot: 0, ha: 'left', va: 'base' }));
    const frame = { type: 'leader', tips: [p], at: p, text: '', look: 'frame', frame: { rows } } as const;
    if (!turn) { if (rows.length) this.pendingFrame = h; return [...(rows.length ? [frame] : []), ...below]; }
    // Ramka w programie jest zawsze pozioma, więc obrócona wraca jako linie i teksty.
    const shape = rows.length ? leaderShape({ ...frame, id: 0, layer: '', color: null, linetype: null, weight: null }, { ...DEFAULT_SETTINGS, dimText: h, dimArrow: h }) : null;
    const m = compose(translation(p), compose(rotation(turn), translation({ x: -p.x, y: -p.y })));
    const drafts: Draft[] = [...(shape ? [...shape.curves.map(curveToDraft), ...shape.fills.map((pts): Draft => ({ type: 'hatch', loops: [{ pts, closed: true }], pattern: 'SOLID', scale: 1, angle: 0 })), ...shape.extra!] : []), ...below];
    return drafts.map((d) => strip(transform({ ...d, id: 0 } as Entity, m)));
  }
  private pendingFrame = 0;
  /** Wysokość pisma w ramkach, z której po wczytaniu stylu całego rysunku wychodzi ich wielkość. */
  private readonly frameHeights = new Map<EntityId, number>();

  /** Treść wykazów części i znaków chropowatości zapisana przy wstawieniach ich bloków. */
  private readonly partsData = new Map<EntityId, string>();

  /** Blok wykazu albo znaku wraca jako taki obiekt, o ile nikt nie zmienił go w innym programie. */
  private parts(list: Entity[], settings: Settings): Entity[] {
    if (!this.partsData.size && !this.frameHeights.size) return list;
    return list.map((e) => {
      const height = this.frameHeights.get(e.id);
      if (height && e.type === 'leader') { const size = round(height / (paperUnit(settings) * settings.dimText)); return Math.abs(size - 1) > 0.01 ? { ...e, size } : e; }
      const data = e.type === 'insert' ? this.partsData.get(e.id) : undefined;
      if (e.type !== 'insert' || !data || e.sx !== 1 || e.sy !== 1 || e.rot) return e;
      let raw: Partial<PartsEnt> & Partial<LeaderEnt>;
      try { raw = JSON.parse(data) as typeof raw; } catch { return e; }
      const { id, layer, color, linetype, weight, p } = e;
      const words = (texts: Iterable<string>) => [...texts].map((t) => t.replace(/\s+/g, ' ')).sort().join('|');
      const seen = words((this.blocks.get(e.block)?.entities ?? []).flatMap((x) => (x.type === 'text' ? [x.text] : [])));
      if (raw.finish || raw.frame || raw.datum) {
        const { tips, at, text, end, side, size, finish, frame, datum } = raw;
        const mark = { id, layer, color, linetype, weight, type: 'leader', tips, at, text, look: finish ? 'finish' : frame ? 'frame' : 'datum', ...(finish && { finish }), ...(frame && { frame }), ...(datum && { datum }), ...(end && { end }), ...(side && { side }), ...(size && { size }) } as LeaderEnt;
        if (!isEntity(mark)) return e;
        const shape = leaderShape(mark, settings);
        if (seen !== words([...(shape.text ? [shape.text] : []), ...(shape.extra ?? [])].map((t) => t.text))) return e;
        this.partsBlocks.add(e.block);
        // Wstawienie mogło zostać przesunięte w innym programie.
        const d = sub(p, mark.tips[0]!);
        return len(d) < 1e-9 ? mark : { ...mark, tips: mark.tips.map((q) => add(q, d)), at: add(mark.at, d), ...(mark.finish && { finish: undocked(mark.finish) }) };
      }
      const next = { id, layer, color, linetype, weight, type: 'parts', p, cols: raw.cols, rows: raw.rows, up: raw.up, ...(raw.dock && { dock: true }), ...(raw.size && { size: raw.size }) } as PartsEnt;
      if (!isEntity(next)) return e;
      if (seen !== words(partsShape(next, settings).texts.map((t) => t.text))) return e;
      this.partsBlocks.add(e.block);
      return next;
    });
  }
  private readonly partsBlocks = new Set<string>();

  /** Zapamiętuje prosty LEADER, żeby po wczytaniu całości złożyć go z opisem w jeden odnośnik. */
  private leaderParts(r: Rec, pts: readonly Vec[], arrow: number): void {
    const note = (r.str(340) ?? '').trim().toUpperCase();
    const from = r.tags.findIndex((t) => t.code === 1000 && t.value.trim() === LEADER_MARK);
    const own = from >= 0 ? { look: r.tags[from + 1]?.value.trim() ?? '', end: r.tags[from + 2]?.value.trim() ?? '' } : null;
    if (r.num(72) !== 0 || !note || note === '0') return;
    const shelf = pts.length === 3 && Math.abs(pts[2]!.y - pts[1]!.y) < 1e-6 * (1 + Math.abs(pts[1]!.y)) ? Math.sign(pts[2]!.x - pts[1]!.x) : 0;
    if (!own && pts.length !== 2 && !shelf) return;
    const at = own && r.has(1010) ? r.pt(1010) : pts[1]!;
    this.pendingLeader = { tips: [pts[0]!], at, side: shelf, arrow: r.num(71, 1) ? arrow : 0, note, own };
  }
  private pendingLeader: Omit<LeaderInfo, 'made'> | null = null;
  private readonly leaderInfo: LeaderInfo[] = [];
  /** Kółka i kropki naszych odnośników → uchwyt opisu, do którego należą. */
  private readonly leaderBits = new Map<EntityId, string>();

  /**
   * Składa LEADER i jego opis w jeden odnośnik. Obce pliki rysują opis po swojemu, więc zamieniamy tylko takie,
   * które po zamianie wyglądają prawie tak samo; pozostałe zostają liniami i tekstem.
   */
  private leaders(list: Entity[], settings: Settings): Entity[] {
    if (!this.leaderInfo.length) return list;
    const byId = new Map(list.map((e) => [e.id, e]));
    const groups = new Map<string, LeaderInfo[]>();
    for (const i of this.leaderInfo) {
      if (!byId.has(i.made[0]!)) continue;
      const key = `${i.note ?? `#${i.made[0]}`}|${i.at.x.toFixed(4)}|${i.at.y.toFixed(4)}`;
      groups.set(key, [...(groups.get(key) ?? []), i]);
    }
    const gone = new Set<EntityId>();
    const made = new Map<EntityId, Entity>();
    for (const group of groups.values()) {
      const [first] = group as [LeaderInfo];
      const text = first.note ? byId.get(this.byHandle.get(first.note) ?? -1) : byId.get(first.made[first.made.length - 1]!);
      if (text?.type !== 'text' || gone.has(text.id) || !text.text.trim()) continue;
      const u = paperUnit(settings) * settings.dimText;
      const size = round(text.h / u);
      const look = { layer: text.layer, color: text.color, linetype: null, weight: byId.get(first.made[0]!)!.weight };
      const plain: LeaderEnt = { ...look, id: first.made[0]!, type: 'leader', tips: group.flatMap((g) => g.tips), at: first.at, text: text.text, ...(Math.abs(size - 1) > 0.01 && { size }) };
      const side = group.find((g) => g.side)?.side ?? 0;
      const base: LeaderEnt = side && side !== leaderSide(plain) ? { ...plain, side: side > 0 ? 'right' : 'left' } : plain;
      let e: LeaderEnt | null = null;
      if (first.own) {
        const line = byId.get(first.made[0]!)!;
        e = { ...base, layer: line.layer, color: line.color, linetype: line.linetype, ...((first.own.look === 'side' || first.own.look === 'circle') && { look: first.own.look }), ...((first.own.end === 'dot' || first.own.end === 'none') && { end: first.own.end }) };
      } else {
        const options = (['side', undefined] as const).map((l): LeaderEnt => ({ ...base, ...(l && { look: l }), ...(!first.arrow && { end: 'none' as const }) }));
        const best = options.map((x) => fitted(x, text, first, settings)).reduce((p, q) => (q.off < p.off ? q : p));
        if (best.off < 1) e = best.e;
      }
      if (!e || !isEntity(e)) continue;
      for (const g of group) for (const id of g.made) gone.add(id);
      gone.add(text.id);
      if (first.note) for (const [id, note] of this.leaderBits) if (note === first.note) gone.add(id);
      made.set(e.id, e);
    }
    return list.flatMap((e) => { const l = made.get(e.id); return l ? [l] : gone.has(e.id) ? [] : [e]; });
  }

  private oldPolyline(r: Rec): Draft[] {
    const pts: PVertex[] = [];
    const deep: Vec3[] = [];
    const faces: number[][] = [];
    const flags = r.num(70);
    for (let t = this.rec(); t; t = this.rec()) {
      if (t.type === 'SEQEND') break;
      if (t.type !== 'VERTEX') { this.peeked = { code: 0, value: t.type }; break; }
      const kind = t.num(70);
      if (flags & 64 && !(kind & 64)) { faces.push([t.num(71), t.num(72), t.num(73), t.num(74)]); continue; }
      // Punkty sterujące krzywej lub siatki wygładzonej (16) nie leżą na niej.
      if (!(kind & 16)) deep.push(t.pt3(10));
      if (!(kind & 16)) pts.push({ ...t.pt(10), ...(t.num(42) && { bulge: t.num(42) }), ...wideOf(t.num(40, r.num(40)), t.num(41, r.num(41))) });
    }
    if (flags & 64) return solidDrafts(deep, faces);
    if (flags & 16) {
      // Siatka wygładzona (4) ma własną gęstość w kodach 73 i 74.
      const [m, n, a, b] = [r.num(flags & 4 ? 73 : 71), r.num(flags & 4 ? 74 : 72), !!(flags & 1), !!(flags & 32)];
      const list = deep.length >= m * n ? gridFaces(m, n, a, b) : [];
      return solidDrafts(deep, list).some((d) => d.type === 'solid') ? solidDrafts(deep, list) : meshGrid(pts, m, n, a, b);
    }
    return pts.length > 1 ? [{ type: 'polyline', pts, closed: !!(flags & 1) }] : [];
  }

  /** TEXT zapisuje własną szerokość w kodzie 41; dopiero jej brak oznacza szerokość ze stylu. */
  private textWidthOf(r: Rec): { width?: number } {
    if (r.has(41) && r.num(41) > 0) { const font = this.fontOnly.get((r.str(7) ?? 'STANDARD').trim().toUpperCase()) ?? 1; const w = round(r.num(41) * font); return Math.abs(w - 1) > 1e-3 ? { width: w } : {}; }
    return this.letterWidth(r);
  }

  /** Szerokość liter ze stylu tekstu i samego obiektu; pole pomijamy, gdy jest zwykła. */
  private letterWidth(r: Rec, own = 1): { width?: number } {
    const w = round((this.textStyles.get((r.str(7) ?? 'STANDARD').trim().toUpperCase()) ?? 1) * own);
    return w > 0 && Math.abs(w - 1) > 1e-3 ? { width: w } : {};
  }

  private textEntity(r: Rec): Draft[] {
    const text = decode(r.str(1) ?? '');
    if (!text.trim()) return [];
    const h72 = r.num(72);
    const v73 = r.type === 'ATTRIB' ? r.num(74) : r.num(73);
    const anchored = (h72 !== 0 || v73 !== 0) && h72 !== 3 && h72 !== 5 && r.has(11);
    const ha: HAlign = !anchored ? 'left' : h72 === 1 || h72 === 4 ? 'center' : h72 === 2 ? 'right' : 'left';
    const va = !anchored ? 'base' : h72 === 4 || v73 === 2 ? 'middle' : v73 === 3 ? 'top' : 'base';
    return [{ type: 'text', p: anchored ? r.pt(11) : r.pt(10), h: r.num(40, 2.5) || 2.5, rot: normAngle(r.num(50) * DEG), text, ha, va, ...this.textWidthOf(r) }];
  }

  private mtext(r: Rec): Draft[] {
    const raw = r.tags.filter((t) => t.code === 3).map((t) => t.value).join('') + (r.str(1) ?? '');
    const plain = plainMText(raw);
    if (!plain.trim()) return [];
    const at = Math.min(9, Math.max(1, r.num(71, 1)));
    const lead = leadingFormat(raw);
    const h = lead.height(r.num(40, 2.5) || 2.5);
    const letters = this.letterWidth(r, lead.width);
    const text = wrapText(plain, r.num(41), h, letters.width ?? 1);
    // Kierunek bywa podany wektorem i kątem naraz; liczy się ten zapisany później.
    const last = r.tags.filter((t) => t.code === 11 || t.code === 50).at(-1)?.code;
    const rot = last === 11 ? angleOf(r.pt(11)) : r.num(50) * DEG;
    const row = Math.floor((at - 1) / 3);
    const lines = text.split('\n').length;
    const p = row === 2 ? polar(r.pt(10), rot + Math.PI / 2, (lines - 1) * LINE_SPACING * h) : r.pt(10);
    return [{ type: 'text', p, h, rot: normAngle(rot), text, ha: (['left', 'center', 'right'] as const)[(at - 1) % 3]!, va: (['top', 'middle', 'base'] as const)[row]!, ...letters }];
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
    if (!solid && !HATCHES[name]) {
      // Wzoru spoza biblioteki nie trzeba zgadywać: jego definicja jest w samym obiekcie.
      const [scale, angle] = [r.num(41, 1) || 1, r.num(52) * DEG];
      const lines = hatchPattern(r.tags, scale, angle);
      if (lines.length) return [{ type: 'hatch', loops, pattern: name || 'WZÓR', scale, angle, lines }];
      this.notes.add(`Wzór kreskowania ${name} zastąpiono wzorem ANSI31, bo plik nie zawiera jego definicji`);
    }
    const pattern = solid ? 'SOLID' : HATCHES[name] ? name : 'ANSI31';
    const first = HATCHES[pattern]!.lines[0];
    // Skalę liczymy z faktycznego odstępu linii: calowe i metryczne definicje wzorów różnią się 25,4 raza.
    const spacing = Math.hypot(r.num(45), r.num(46));
    const known = HATCHES[name] && first && spacing > 0;
    const scale = known ? spacing / Math.hypot(first.dx, first.dy) : r.num(41, 1) || 1;
    return [{ type: 'hatch', loops, pattern, scale, angle: r.num(52) * DEG }];
  }

  private dimGraphics(r: Rec): Draft[] | null {
    const parts = this.dimBlocks.get((r.str(2) ?? '').trim().toUpperCase());
    return parts ? parts.map((e) => ({ ...strip(e), layer: e.layer })) : null;
  }

  /** Wymiar współrzędnej bez zapisanej grafiki: linia z załamaniem i liczba. */
  private ordinate(r: Rec): Draft[] {
    const [origin, from, to] = [r.pt(10), r.pt(13), r.pt(14)];
    const alongX = !!(r.num(70) & 64);
    const st = this.dimNumbers(r);
    const h = st.scale * st.text;
    const value = Math.abs(alongX ? from.x - origin.x : from.y - origin.y) * st.factor;
    const bend = alongX ? { x: from.x, y: to.y - Math.sign(to.y - from.y) * h } : { x: to.x - Math.sign(to.x - from.x) * h, y: from.y };
    const pts = [from, bend, to].filter((p, i, all) => i === 0 || dist(p, all[i - 1]!) > 1e-9);
    const label = plainMText(decode(r.str(1) ?? '') || '<>').replace('<>', formatNumber(value, Math.min(8, st.decimals)));
    const up = alongX ? to.y >= from.y : to.x >= from.x;
    return [
      ...(pts.length > 1 ? [{ type: 'polyline', pts, closed: false } as const] : []),
      { type: 'text', p: polar(to, alongX ? Math.PI / 2 : 0, (up ? 1 : -1) * h * 0.4), text: label, h, rot: alongX ? Math.PI / 2 : 0, ha: up ? 'left' : 'right', va: 'middle' },
    ];
  }

  /** Liczby stylu wymiaru razem z nadpisaniami zapisanymi przy obiekcie (DSTYLE). */
  private dimNumbers(r: Rec): { scale: number; text: number; arrow: number; decimals: number; factor: number; comma: boolean; tol: DimTol | undefined; half: 0 | 1 | 2 } {
    const style = this.styles.get((r.str(3) ?? 'STANDARD').trim().toUpperCase());
    const over = new Map<number, number>();
    const at = r.tags.findIndex((t) => t.code === 1000 && t.value.trim() === 'DSTYLE');
    if (at >= 0) for (let i = at + 2; i + 1 < r.tags.length && r.tags[i]!.code === 1070; i += 2) over.set(toNum(r.tags[i]!.value, 0), toNum(r.tags[i + 1]!.value, 0));
    // Pole nieobecne w stylu ma wartość domyślną AutoCAD-a, a bez stylu liczy się nagłówek pliku.
    const get = (code: number, name: string, def: number): number => over.get(code) ?? (style ? style.num(code, def) : this.head(name, def));
    /** Zgaszona strona wymiaru: linia pomocnicza razem z połową linii wymiarowej. */
    const off = (line: number, arm: number, k: string) => !!get(line, `$DIMSE${k}`, 0) && !!get(arm, `$DIMSD${k}`, 0);
    // Odchyłka dolna ma w stylu odwrotny znak.
    const [up, low] = [get(47, '$DIMTP', 0), 0 - get(48, '$DIMTM', 0)];
    const tol: DimTol | undefined = up <= low ? undefined : get(72, '$DIMLIM', 0) ? { t: 'lim', up, low } : !get(71, '$DIMTOL', 0) ? undefined : up === -low ? { t: 'sym', v: up } : { t: 'dev', up, low };
    return {
      scale: get(40, '$DIMSCALE', 1) || 1, text: get(140, '$DIMTXT', 0.18) || 0.18, arrow: get(41, '$DIMASZ', 0.18),
      decimals: get(271, '$DIMDEC', 4), factor: Math.abs(get(144, '$DIMLFAC', 1)) || 1, comma: get(278, '$DIMDSEP', 46) === 44, tol,
      half: off(76, 282, '2') && !get(75, '$DIMSE1', 0) && !get(281, '$DIMSD1', 0) ? 2 : off(75, 281, '1') && !get(76, '$DIMSE2', 0) && !get(282, '$DIMSD2', 0) ? 1 : 0,
    };
  }

  private dimTextHeight(r: Rec): number { const st = this.dimNumbers(r); return st.scale * st.text; }

  private dimension(r: Rec): Draft[] | null {
    const kind = r.num(70) & 7;
    const raw = decode(r.str(1) ?? '');
    const st = this.dimNumbers(r);
    const text = labelOf(raw, st.tol);
    this.dimBase ??= st;
    const factor = kind !== 2 && kind !== 5 && Math.abs(st.factor - 1) > 1e-9 ? { factor: st.factor } : {};
    let [a, b] = [r.pt(13), r.pt(14)];
    const def = r.pt(10);
    // Wymiar połówkowy: zgaszona strona leży za osią, w połowie długości.
    const half = (kind === 0 || kind === 1) && st.half ? { half: true as const } : {};
    if (half.half) [a, b] = [st.half === 1 ? b : a, mid(a, b)];
    switch (kind) {
      case 0: return [{ type: 'dim', kind: 'linear', a, b, at: def, angle: r.num(50) * DEG, ...text, ...factor, ...half }];
      case 1: return [{ type: 'dim', kind: 'aligned', a, b, at: def, ...text, ...factor, ...half }];
      case 3: case 4: {
        const edge = r.pt(15);
        const c = kind === 4 ? def : mid(def, edge);
        if (dist(c, edge) === 0) return [];
        const leader = r.num(40);
        const own = [APP, OLD_APP].includes(r.str(1001)?.trim() ?? '') && r.has(1010);
        const at = own ? r.pt(1010) : leader > 0 ? add(edge, mul(norm(sub(edge, c)), leader)) : lerp(c, edge, Math.min(1, Math.max(0.1, projectT(r.pt(11), c, edge))));
        return [{ type: 'dim', kind: kind === 4 ? 'radius' : 'diameter', a: c, b: edge, at, ...text, ...factor }];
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
        return this.dimGraphics(r) ?? this.ordinate(r);
      }
    }
  }
}

// ── Pomocnicze ──────────────────────────────────────────────────────────────

const OCS_TYPES = new Set(['CIRCLE', 'ARC', 'LWPOLYLINE', 'POLYLINE', 'INSERT', 'TEXT', 'ATTRIB', 'HATCH', 'SOLID', 'TRACE']);

/** Kroje TrueType są węższe od naszego pisma kreskowego; bez poprawki teksty wychodziłyby z tabelek. */
const fontWidth = (r: Rec): number => (/\.(ttf|otf|ttc)$/i.test((r.str(3) ?? '').trim()) ? 0.88 : 1);

/** Tolerancja dopisana w tekście zaraz za wartością wymiaru: pole ISO, ± albo dwie odchyłki; reszta tekstu zostaje. */
function labelOf(raw: string, style: DimTol | undefined): { text?: string; tol?: DimTol } {
  const own = raw.replace(/^\\A\d;/, '');
  const k = own.indexOf('<>');
  if (k < 0) return own ? { text: plainMText(own) } : style ? { tol: style } : {};
  let rest = own.slice(k + 2);
  let tol: DimTol | undefined = style;
  // Odchyłki w ułamku z daszkiem, np. {\H0.7x;\S+0.021^ 0;}, z nawiasem albo bez.
  const stack = /^\s*(\(?)\s*\{?(?:\\[HWACQT][^;]*;)*\\S([^;^/#]*)\^([^;]*);(?:\\[HWACQT][^;]*;)*\}?\s*(\)?)/;
  const code = /^\s*([A-Za-z]{1,2}\d{1,2}(?:\/[A-Za-z]{1,2}\d{1,2})?)(?![\w./])/.exec(rest);
  if (code && isFit(code[1]!)) {
    rest = rest.slice(code[0].length);
    const more = stack.exec(rest) ?? /^\s*\(±[\d.,]+\)/.exec(rest);
    if (more) rest = rest.slice(more[0].length);
    tol = { t: 'fit', code: code[1]!, ...(more && { dev: true as const }) };
  } else {
    const [both, two] = [/^\s*±\s*[\d.,]*\d/.exec(rest), stack.exec(rest)];
    const read = both ? parseTol(both[0]) : two && !two[1] ? parseTol(`${two[2]!.trim()} ${two[3]!.trim()}`) : null;
    if (read) { tol = read; rest = rest.slice((both ?? two)![0].length); }
  }
  const text = plainMText(own.slice(0, k + 2) + rest);
  return { ...(text !== '<>' && { text }), ...(tol && { tol }) };
}

/** Czy dwa opisy wymiaru znaczą to samo mimo innych odstępów, znaków średnicy i zer na końcu? Przy tolerancji nie liczy się też kreska między odchyłkami. */
export function sameLabel(a: string, b: string, stacked = false): boolean {
  const tidy = (s: string) => (stacked ? s.replace(/[/^+()]/g, ' ') : s.replace(/\s+/g, '')).replace(/[⌀ø]/g, 'Ø').replace(/,/g, '.').replace(/\d+(\.\d+)?/g, (n) => String(Number(n))).replace(/\s+/g, '');
  return tidy(a) === tidy(b);
}

/** Wysokość i szerokość ustawione formatowaniem na początku całego tekstu MTEXT. */
function leadingFormat(raw: string): { height: (h: number) => number; width: number } {
  const head = /^(?:\{|\\[fFCcAQT][^;]*;|\\p[^;]*;|\\[LlOoKk]|\\[HW][^;]*;)*/.exec(raw)?.[0] ?? '';
  const size = /\\H([\d.]+)(x?);/i.exec(head);
  const width = Number(/\\W([\d.]+)x?;/i.exec(head)?.[1] ?? 1);
  return { height: (h) => (size && Number(size[1]) > 0 ? (size[2] ? h * Number(size[1]) : Number(size[1])) : h), width: width > 0 ? width : 1 };
}

/** Widok zapisany w danych MVIEW (do R14): cel, kierunek, wysokość, środek i zamrożone warstwy. */
function oldView(tags: readonly Tag[]): { height: number; center: Vec; hidden: string[] } | null {
  const at = tags.findIndex((t) => t.code === 1000 && t.value.trim() === 'MVIEW');
  if (at < 0) return null;
  const rest = tags.slice(at);
  const reals = rest.filter((t) => t.code === 1040).map((t) => toNum(t.value, 0));
  const target = { x: toNum(rest.find((t) => t.code === 1010)?.value ?? '0', 0), y: toNum(rest.find((t) => t.code === 1020)?.value ?? '0', 0) };
  // Kolejno: obrót, wysokość widoku, środek x, środek y.
  return { height: reals[1] ?? 0, center: add(target, { x: reals[2] ?? 0, y: reals[3] ?? 0 }), hidden: rest.filter((t) => t.code === 1003).map((t) => decode(t.value)) };
}

/**
 * Kartka w milimetrach. Granice arkusza (10–21) opisują cały papier w układzie papieru, więc od razu podają
 * i rozmiar, i przesunięcie. Gdy nie zgadzają się z rozmiarem kartki, liczymy z marginesów i obrotu wydruku.
 */
function sheetSize(plot: Rec, own: Rec): { width: number; height: number; shift: Vec; k: number } {
  const turn = ((Math.round(plot.num(73)) % 4) + 4) % 4;
  const size = [plot.num(44) || 420, plot.num(45) || 297] as const;
  const [w, h] = turn % 2 ? [size[1], size[0]] : size;
  const k = plot.num(72, 1) === 0 ? 25.4 : 1;
  const low = own.pt(10);
  const [lw, lh] = [(own.num(11) - low.x) * k, (own.num(21) - low.y) * k];
  const near = (a: number, b: number) => Math.abs(a - b) <= 0.02 * b;
  if (near(lw, w) && near(lh, h)) return { width: round(w), height: round(h), shift: { x: -low.x * k, y: -low.y * k }, k };
  if (near(lw, h) && near(lh, w)) return { width: round(h), height: round(w), shift: { x: -low.x * k, y: -low.y * k }, k };
  const margins = [plot.num(40), plot.num(41), plot.num(42), plot.num(43)];
  // Przesunięcie wydruku liczy się od rogu pola wydruku, w osiach nieobróconego papieru.
  const [ox, oy] = turn % 2 ? [plot.num(47), plot.num(46)] : [plot.num(46), plot.num(47)];
  return { width: round(w), height: round(h), shift: { x: margins[turn]! + ox, y: margins[(turn + 1) % 4]! + oy }, k };
}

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
      // Ułamek po liczbie całkowitej potrzebuje odstępu: 10 1/2, a nie 101/2.
      if (/\d$/.test(out) && /^\s*\d+\s*[/#]/.test(s.slice(i + 1, end))) out += ' ';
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

const wideOf = (a: number, b: number): Pick<PVertex, 'wide'> => (a > 0 || b > 0 ? { wide: [Math.max(0, a), Math.max(0, b)] } : {});

/** Wierzchołki z kodów 10/20/42; width włącza czytanie szerokości i podaje domyślną. */
function vertices(tags: readonly Tag[], width?: number): PVertex[] {
  const pts: { x: number; y: number; bulge?: number; from?: number; to?: number }[] = [];
  for (const t of tags) {
    if (t.code === 10) pts.push({ x: toNum(t.value, 0), y: 0 });
    const p = pts[pts.length - 1];
    if (!p) continue;
    if (t.code === 20) p.y = toNum(t.value, 0);
    else if (t.code === 42 && toNum(t.value, 0) !== 0) p.bulge = toNum(t.value, 0);
    else if (width !== undefined && t.code === 40) p.from = toNum(t.value, 0);
    else if (width !== undefined && t.code === 41) p.to = toNum(t.value, 0);
  }
  return width === undefined ? pts : pts.map(({ from = width, to = width, ...p }) => ({ ...p, ...wideOf(from, to) }));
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

/** Siatka jako bryły; ściany leżące na płaszczyźnie rysunku zamienia na linie flat. */
function solidDrafts(pts: readonly Vec3[], faces: readonly (readonly number[])[], flat: (faces: number[]) => Draft[] = (list) => faceEdges(pts, list.map((i) => faces[i]!))): Draft[] {
  const { shapes, floor } = meshShapes(pts, faces);
  return [...shapes.map((shape): Draft => ({ type: 'solid', shape, m: I3 })), ...(floor.length ? flat(floor) : [])];
}

/** Ściany 3DFACE z jednej warstwy. Kod 70 ukrywa wybrane krawędzie. */
function faceDrafts(recs: readonly Rec[]): Draft[] {
  const pts = recs.flatMap((r) => [r.pt3(10), r.pt3(11), r.pt3(12), r.has(13) ? r.pt3(13) : r.pt3(12)]);
  const faces = recs.map((r, i) => [1, 2, 3, 4].map((k, j) => (r.num(70) & (1 << j) ? -1 : 1) * (i * 4 + k)));
  return solidDrafts(pts, faces, (list) => list.flatMap((i): Draft[] => {
    const own = pts.slice(i * 4, i * 4 + 4).map(({ x, y }) => ({ x, y }));
    const clean = own.filter((p, j) => dist(p, own[(j + 1) % 4]!) > 1e-9);
    if (clean.length < 2) return [];
    return recs[i]!.num(70) ? faceEdges(own, [faces[i]!.map((k) => Math.sign(k) * (Math.abs(k) - i * 4))]) : [{ type: 'polyline', pts: clean, closed: true }];
  }));
}

/** Obiekt MESH: 92 = liczba wierzchołków, 93 = długość listy ścian, w której każda zaczyna się od liczby swoich rogów. */
function subdivision(tags: readonly Tag[]): [Vec3[], number[][]] {
  const pts: Vec3[] = [];
  let i = tags.findIndex((t) => t.code === 92) + 1;
  for (; i > 0 && i < tags.length && tags[i]!.code !== 93; i++) if (tags[i]!.code === 10) pts.push({ x: toNum(tags[i]!.value, 0), y: toNum(tags[i + 1]?.value ?? '', 0), z: toNum(tags[i + 2]?.value ?? '', 0) });
  const list: number[] = [];
  for (i++; i > 0 && i < tags.length && tags[i]!.code === 90; i++) list.push(toNum(tags[i]!.value, 0));
  const faces: number[][] = [];
  for (let k = 0; k < list.length; k += list[k]! + 1) { if (!(list[k]! > 0)) break; faces.push(list.slice(k + 1, k + 1 + list[k]!).map((n) => n + 1)); }
  return [pts, faces];
}

/** Uchwyty obiektów obrysu: po każdej pętli kod 97 podaje ich liczbę, a kody 330 same uchwyty. */
function sourceHandles(tags: readonly Tag[]): string[] {
  const out: string[] = [];
  for (let i = Math.max(0, tags.findIndex((t) => t.code === 91)); i < tags.length; i++) {
    if (tags[i]!.code !== 97) continue;
    for (let n = toNum(tags[i]!.value, 0); n > 0 && tags[i + 1]?.code === 330; n--) out.push(tags[++i]!.value.trim().toUpperCase());
  }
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

