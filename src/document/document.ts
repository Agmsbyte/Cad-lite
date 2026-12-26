import RBush from 'rbush';
import type { BBox } from '../geometry/bbox';
import type { Mat3D } from '../geometry/mat3d';
import type { BlockSession } from './blockEdit';
import { type Context, boundsOf } from './entity';
import { refreshHatches } from './hatch';
import { followView, refreshDims } from './dimLinks';
import { type NoteKind, followLeader, noteKind, refreshLeaders } from './leaderLinks';
import { refreshDatums } from './datums';
import { followDetail, refreshDetails } from './detail';
import { refreshProfiles } from './profile';
import { followSection } from './cutFollow';
import { moveFeature } from './features';
import { holeMoves } from './holeMoves';
import { holeUnder, nextHole } from './holeNotes';
import { type Frame, frameOf, sameFrame } from './looks';
import { refreshDocked } from './finishDock';
import { followTable, refreshHoleTables } from './holeTable';
import { refreshParts } from './parts';
import { refreshArrangement } from './arrange';
import { Projections, type ViewState, type ViewLines } from './projection';
import {
  type BlockDef, DEFAULT_LAYER, DEFAULT_SETTINGS, type Draft, type Entity, type EntityId, type Layer, type Layout, type Linetype, MODEL, type Settings, type Sheet, paperMm,
type Projection, type DimEnt, type HoleTableEnt, type LeaderEnt, type ViewEnt } from './types';

/** Jedna zmiana rekordu: brak before = dodanie, brak after = usunięcie. */
export interface EntityChange { t: 'entity'; key: EntityId; space: number; before?: Entity; after?: Entity }
export type Change =
  | EntityChange
  | { t: 'layer'; key: string; before?: Layer; after?: Layer }
  | { t: 'block'; key: string; before?: BlockDef; after?: BlockDef }
  | { t: 'layout'; key: number; before?: Layout; after?: Layout }
  | { t: 'settings'; key: ''; before: Settings; after: Settings }
  | { t: 'session'; key: ''; before: BlockSession | null; after: BlockSession | null };

type Write =
  | { t: 'entity'; key: EntityId; space: number; value?: Entity }
  | { t: 'layer'; key: string; value?: Layer }
  | { t: 'block'; key: string; value?: BlockDef }
  | { t: 'layout'; key: number; value?: Layout }
  | { t: 'settings'; key: ''; value?: Settings }
  | { t: 'session'; key: ''; value?: BlockSession | null };

/** space = zakładka, na której powstała zmiana; cofnięcie wraca na nią, żeby było widać skutek. */
export interface UndoRecord { readonly name: string; readonly space: number; readonly changes: readonly Change[] }

/** Co się zmieniło w przestrzeni space; null w ids oznacza „wszystko do odświeżenia”. */
export interface ChangeEvent { ids: ReadonlySet<EntityId> | null; space: number }

interface Item extends BBox { id: EntityId }

/** Obiekty jednej przestrzeni (modelu albo arkusza) z indeksem przestrzennym. */
class Space {
  readonly entities = new Map<EntityId, Entity>();
  readonly items = new Map<EntityId, Item>();
  readonly index = new RBush<Item>(16);
  /** Obiekt → kreskowania i wymiary, które od niego zależą. */
  readonly links = new Map<EntityId, Set<EntityId>>();

  put(id: EntityId, e: Entity | undefined, ctx: Context): void {
    this.unindex(id);
    this.link(this.entities.get(id), false);
    if (e) { this.entities.set(id, e); this.link(e, true); this.reindex(e, ctx); } else this.entities.delete(id);
  }

  private link(e: Entity | undefined, on: boolean): void {
    const ids = e?.type === 'hatch' ? e.assoc : (e?.type === 'dim' || e?.type === 'leader') && e.links ? new Set<EntityId>(Object.values(e.links)) : undefined;
    if (!e || !ids) return;
    for (const id of ids) {
      const set = this.links.get(id);
      if (on) { if (set) set.add(e.id); else this.links.set(id, new Set([e.id])); }
      else if (set) { set.delete(e.id); if (!set.size) this.links.delete(id); }
    }
  }

  reindex(e: Entity, ctx: Context): void {
    this.unindex(e.id);
    const item = { ...boundsOf(e, ctx), id: e.id };
    this.items.set(e.id, item);
    this.index.insert(item);
  }

  private unindex(id: EntityId): void {
    const old = this.items.get(id);
    if (old) { this.index.remove(old); this.items.delete(id); }
  }

  load(list: Iterable<Entity>, ctx: Context): void {
    for (const e of list) {
      this.entities.set(e.id, e);
      this.link(e, true);
      this.items.set(e.id, { ...boundsOf(e, ctx), id: e.id });
    }
    this.index.load([...this.items.values()]);
  }
}

/**
 * Rysunek. Rekordy są niezmienne: edycja podmienia obiekt na nowy, dlatego dziennik undo
 * przechowuje tylko odwołania do starej i nowej wersji zamiast kopii.
 *
 * Model i arkusze to osobne przestrzenie. entities, search, extents i settings dotyczą aktywnej,
 * więc komendy działają tak samo na arkuszu jak w modelu.
 */
export class Drawing {
  readonly layers = new Map<string, Layer>([['0', DEFAULT_LAYER]]);
  readonly blocks = new Map<string, BlockDef>();
  readonly layouts = new Map<number, Layout>();
  /** Typy linii z wczytanego pliku. */
  readonly linetypes = new Map<string, Linetype>();
  /** Linie rzutów brył; liczone z modelu, więc poza historią cofania. */
  readonly views = new Projections(this);
  /** Trwająca edycja bloku w miejscu albo null. */
  session: BlockSession | null = null;

  private readonly model = new Space();
  private readonly sheets = new Map<number, Space>();
  private space = MODEL;
  private base: Settings = DEFAULT_SETTINGS;
  private paper: Settings = paperSettings(DEFAULT_SETTINGS);
  private nextId = 1;
  private undoStack: UndoRecord[] = [];
  private redoStack: UndoRecord[] = [];
  private listeners = new Set<(e: ChangeEvent) => void>();
  private notices = new Set<(message: string) => void>();
  private switches = new Set<(to: number, from: number) => void>();
  private open: Transaction | null = null;
  /** Rośnie przy każdej zatwierdzonej zmianie; pozwala wykryć niezapisane zmiany. */
  revision = 0;

  onChange(fn: (e: ChangeEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  /** Komunikaty o skutkach ubocznych, np. o kreskowaniu, które straciło obrys. */
  onNotice(fn: (message: string) => void): void { this.notices.add(fn); }
  notice(message: string): void { for (const fn of this.notices) fn(message); }
  /** Zmiana zakładki. */
  onActivate(fn: (to: number, from: number) => void): void { this.switches.add(fn); }

  // ── Przestrzenie ──────────────────────────────────────────────────────────

  /** Aktywna przestrzeń: MODEL albo identyfikator arkusza. */
  get active(): number { return this.space; }
  get layout(): Layout | null { return this.layouts.get(this.space) ?? null; }
  /** Arkusze w kolejności zakładek. */
  get layoutList(): Layout[] { return [...this.layouts.values()].sort((a, b) => a.order - b.order || a.id - b.id); }

  activate(space: number): void {
    if (this.open) throw new Error('Nie można zmienić zakładki w trakcie transakcji');
    if (space === this.space || (space !== MODEL && !this.layouts.has(space))) return;
    this.switchTo(space);
    this.emit({ ids: null, space });
  }

  private switchTo(space: number): void {
    const from = this.space;
    this.space = space;
    for (const fn of this.switches) fn(space, from);
  }

  private at(space: number): Space {
    if (space === MODEL) return this.model;
    let s = this.sheets.get(space);
    if (!s) this.sheets.set(space, (s = new Space()));
    return s;
  }

  get entities(): ReadonlyMap<EntityId, Entity> { return this.at(this.space).entities; }
  entitiesOf(space: number): ReadonlyMap<EntityId, Entity> { return this.at(space).entities; }
  /** Obiekty z modelu i wszystkich arkuszy. */
  *everything(): Generator<Entity> {
    yield* this.model.entities.values();
    for (const id of this.layouts.keys()) yield* this.at(id).entities.values();
  }
  get spaces(): number[] { return [MODEL, ...this.layouts.keys()]; }
  /** Kreskowania i wymiary zależne od obiektu oraz wszystkie obiekty, od których coś zależy. */
  dependantsOf(space: number, id: EntityId): Iterable<EntityId> { return this.at(space).links.get(id) ?? []; }
  boundaries(space: number): Iterable<EntityId> { return this.at(space).links.keys(); }
  get isEmpty(): boolean { return !this.model.entities.size && !this.layouts.size; }
  spaceOf(id: EntityId): number | null {
    for (const s of [this.space, MODEL, ...this.layouts.keys()]) if (this.at(s).entities.has(id)) return s;
    return null;
  }

  /** Ustawienia aktywnej przestrzeni: na arkuszu jednostką jest milimetr papieru, a skala opisu to 1:1. */
  get settings(): Settings { return this.space === MODEL ? this.base : this.paper; }
  get modelSettings(): Settings { return this.base; }
  contextOf(space: number): Context & { readonly layers: ReadonlyMap<string, Layer>; readonly linetypes: ReadonlyMap<string, Linetype> } {
    return { views: this.views, blocks: this.blocks, layers: this.layers, linetypes: this.linetypes, settings: space === MODEL ? this.base : this.paper };
  }

  // ── Historia ──────────────────────────────────────────────────────────────

  get canUndo(): boolean { return this.undoStack.length > 0; }
  /** Czy trwa transakcja, np. komenda w toku? */
  get busy(): boolean { return !!this.open; }
  get canRedo(): boolean { return this.redoStack.length > 0; }

  begin(name: string): Transaction {
    if (this.open) throw new Error('Transakcja już trwa');
    const { space } = this;
    this.open = new Transaction(this, name, (changes) => {
      this.open = null;
      if (changes?.length) {
        this.undoStack.push({ name, space, changes });
        this.redoStack = [];
        this.revision++;
      }
    });
    return this.open;
  }

  /** Skrót dla zmian mieszczących się w jednej funkcji. Wyjątek wycofuje całość. */
  transact<T>(name: string, fn: (tx: Transaction) => T): T {
    const tx = this.begin(name);
    try {
      const out = fn(tx);
      tx.commit();
      return out;
    } catch (e) {
      tx.rollback();
      throw e;
    }
  }

  undo(): string | null { return this.step(this.undoStack, this.redoStack, true); }
  redo(): string | null { return this.step(this.redoStack, this.undoStack, false); }

  private step(from: UndoRecord[], to: UndoRecord[], back: boolean): string | null {
    if (this.open) return null;
    const rec = from.pop();
    if (!rec) return null;
    const list = back ? [...rec.changes].reverse() : rec.changes;
    this.put(list.map((c) => toWrite(c, back ? c.before : c.after)));
    this.activate(rec.space);
    to.push(rec);
    this.revision++;
    return rec.name;
  }

  newId(): EntityId { return this.nextId++; }
  /** Identyfikator, który dostanie następny obiekt. */
  get nextEntityId(): EntityId { return this.nextId; }

  /** Jedyne miejsce, które zmienia stan. Woła je tylko transakcja i undo. */
  put(writes: readonly Write[]): void {
    let ids: Set<EntityId> | null = new Set();
    let touched: number | null = null;
    // Rzut i przekrój, który przez niego prowadzi, rysują się nawzajem.
    const about = (types: readonly Entity['type'][]) => writes.some((w) => w.t === 'entity' && [w.value, this.at(w.space).entities.get(w.key)].some((e) => e && types.includes(e.type)));
    // Numery z tabeli otworów rysuje jej rzut.
    const views = about(['view', 'holes']);
    // Rzuty pokazują bryły, także te w blokach; zwykłe linie modelu ich nie obchodzą.
    const solids = writes.some((w) => w.t !== 'entity') || about(['solid', 'insert']);
    for (const w of writes) {
      if (w.t === 'entity') {
        this.at(w.space).put(w.key, w.value, this.contextOf(w.space));
        ids?.add(w.key);
        // Zmiana w kilku przestrzeniach naraz: odświeżamy wszystko.
        if (touched !== null && touched !== w.space) ids = null;
        touched = w.space;
        continue;
      }
      ids = null;
      if (w.t === 'layer') set(this.layers, w.key, w.value);
      else if (w.t === 'block') set(this.blocks, w.key, w.value);
      else if (w.t === 'layout') set(this.layouts, w.key, w.value);
      else if (w.t === 'session') this.session = w.value ?? null;
      else if (w.value) this.setBase(w.value);
    }
    // Definicja bloku lub skala opisu zmienia obrys obiektów, które z nich korzystają.
    if (!ids) for (const s of [MODEL, ...this.layouts.keys()]) for (const e of this.at(s).entities.values()) if (e.type === 'insert' || e.type === 'dim' || e.type === 'leader' || e.type === 'parts' || e.type === 'holes') this.at(s).reindex(e, this.contextOf(s));
    // Rzuty zapisane w tej zmianie mają już swoje wymiary na miejscu: przeniosła je transakcja albo cofnięcie.
    const settled = new Set(writes.flatMap((w) => (w.t === 'entity' ? [w.key] : [])));
    let paper: Set<EntityId> | null = null;
    if (solids || views) {
      if (solids) this.views.touch(); else this.views.touchSheets();
      const [drawn, moved] = [this.reindexViews(), this.followViews(settled)];
      // Po cofnięciu zmiany bryły linie rzutów są od razu znane i nikt inny nie powie, że trzeba je narysować od nowa.
      if (views) for (const id of [...drawn, ...moved]) ids?.add(id); else paper = new Set([...drawn, ...moved]);
    }
    if (this.space !== MODEL && !this.layouts.has(this.space)) this.switchTo(MODEL);
    this.emit({ ids, space: touched ?? this.space });
    if (paper?.size && ids && this.space !== MODEL) this.emit({ ids: paper, space: this.space });
  }

  private reindexViews(): Set<EntityId> {
    const ids = new Set<EntityId>();
    for (const s of this.layouts.keys()) for (const e of this.at(s).entities.values()) if (e.type === 'view') { this.at(s).reindex(e, this.contextOf(s)); if (s === this.space) ids.add(e.id); }
    return ids;
  }
  /** Silnik policzył nowe linie: rysunek jest ten sam, zmienia się tylko to, co widać. */
  refreshViews(): void {
    const ids = this.reindexViews();
    for (const id of this.followViews(new Set())) ids.add(id);
    if (ids.size) this.emit({ ids, space: this.space });
  }

  /**
   * Przenosi wymiary i odnośniki za rzutami, które wyglądają inaczej niż ostatnio. Linie rzutów są poza historią, więc i ta zmiana jest poza nią:
   * po cofnięciu zmiany bryły rzut wraca do starych linii, a wymiary razem z nim. Zwraca przestawione obiekty otwartej zakładki.
   */
  private followViews(settled: ReadonlySet<EntityId>): Set<EntityId> {
    const moved = new Set<EntityId>();
    const alive = new Set<EntityId>();
    const stuck: Follower[] = [];
    for (const id of this.moveDetails(settled)) moved.add(id);
    for (const s of this.layouts.keys()) for (const e of [...this.at(s).entities.values()]) {
      if (e.type !== 'view') continue;
      alive.add(e.id);
      // Przekrój z przesuniętą linią czeka na swoje nowe kreski; do tego czasu wymiary stoją przy starych.
      if (this.recut.has(e.id) && !settled.has(e.id) && !this.views.current(e)) continue;
      this.recut.delete(e.id);
      const now = this.views.state(e);
      const old = this.seen.get(e.id);
      this.seen.set(e.id, now);
      if (!old?.from || !now.from || settled.has(e.id) || (old.from === now.from && old.mm === now.mm && old.e === now.e)) continue;
      if (old.from !== now.from && resized(old.lines.box, now.lines.box)) {
        const was = this.grown.get(s) ?? { lines: new Map(), entities: new Map() };
        if (!was.lines.has(e.id)) was.lines.set(e.id, old.lines);
        this.grown.set(s, was);
      }
      const holes = old.from !== now.from ? holeMoves(old.from.holes, facingAs(now.from.holes, frameOf(e), frameOf(old.e)), frameOf(old.e), old.map, now.map) : null;
      for (const id of [...(this.at(s).links.get(e.id) ?? [])]) {
        const d = this.at(s).entities.get(id);
        if (d?.type !== 'dim' && d?.type !== 'leader') continue;
        const past = this.trail.get(d);
        const back = this.backTo(d, old, now) as DimEnt | LeaderEnt | null;
        const { dim: next, lost } = back ? { dim: back, lost: false } : d.type === 'leader' ? followLeader(d, e.id, old, now, holes, () => nextHole(this, d, e)) : followView(d, e.id, old, now, holes);
        // Opis otworu liczy się z bryły, więc zmienia się razem z rzutem.
        const text = next.type === 'leader' && next.hole && !lost ? holeUnder(this, next.tips[0]!, e, 1)?.text : undefined;
        const dim = next.type === 'leader' && text !== undefined && text !== next.text ? { ...next, text } : next;
        if (lost) stuck.push(d.type === 'leader' ? noteKind(d) : d.type);
        if (dim === d) continue;
        if (!past || past.dim !== dim) this.trail.set(dim, { from: old.from, mm: old.mm, view: old.e, dim: d });
        this.at(s).put(id, dim, this.contextOf(s));
        // Opis też mógł urosnąć, więc do porównania potrzebny jest ten sprzed zmiany.
        const was = this.grown.get(s);
        if (was && !was.entities.has(id)) was.entities.set(id, d);
        if (s === this.space) moved.add(id);
      }
    }
    for (const id of this.seen.keys()) if (!alive.has(id)) { this.seen.delete(id); this.recut.delete(id); }
    if (stuck.length) { const one = stuck.length === 1; this.notice(`${named(stuck)} ${one ? 'został' : 'zostały'} na miejscu, bo punktu, na którym ${one ? 'stał' : 'stały'}, nie ma już na rzucie`); }
    return moved;
  }
  /**
   * Linie przekrojów idą za otworami, kółka szczegółów za miejscem, które powiększają, a tabele za swoimi otworami;
   * tak jak wymiary, poza historią i z powrotem co do bajta.
   */
  private moveDetails(settled: ReadonlySet<EntityId>): EntityId[] {
    const moved: EntityId[] = [];
    const isCut = (d: Entity) => d.type === 'view' && !!d.section && !d.detail;
    // Najpierw przekroje, bo szczegół może być wycięty z przekroju.
    for (const cuts of [true, false]) for (const s of this.layouts.keys()) for (const d of [...this.at(s).entities.values()]) {
      if ((d.type !== 'view' && d.type !== 'holes') || isCut(d) !== cuts || settled.has(d.id)) continue;
      const parent = d.type === 'view' ? (d.detail ?? d.section)?.parent : d.view;
      if (parent === undefined) continue;
      const on = this.at(s).entities.get(parent);
      const old = on && this.seen.get(on.id);
      // Tabela nie zależy od miejsca i skali rzutu, tylko od tego, z której strony i na co patrzy.
      if (on?.type !== 'view' || !old?.from || (settled.has(on.id) && (d.type === 'view' || old.e.look !== on.look || old.e.sources !== on.sources))) continue;
      if (this.recut.has(on.id) && !this.views.current(on)) continue;
      const now = this.views.state(on);
      if (!now.from || old.from === now.from) continue;
      const past = this.trail.get(d);
      const back = this.backTo(d, old, now) as ViewEnt | HoleTableEnt | null;
      const next = back ?? (d.type === 'holes' ? this.follow(d, old, now) : cuts ? this.guide(d, old, now) : withSection(followDetail(d, old, now), on));
      if (next === d) continue;
      if (!past || past.dim !== next) this.trail.set(next, { from: old.from, mm: old.mm, view: old.e, dim: d });
      this.at(s).put(d.id, next, this.contextOf(s));
      if (cuts) { this.recut.add(d.id); this.views.touchSheets(); }
      moved.push(d.id, on.id);
    }
    if (moved.length) { this.views.touchSheets(); this.reindexViews(); }
    return moved;
  }
  private guide(e: ViewEnt, old: ViewState, now: ViewState): ViewEnt {
    const { view, note } = followSection(this, e, old, now);
    if (note) this.notice(note);
    return view;
  }
  private follow(t: HoleTableEnt, old: ViewState, now: ViewState): HoleTableEnt {
    const { table, lost } = followTable(this, t, old, now);
    if (lost) this.notice('Punkt zerowy tabeli otworów został w tym samym miejscu, bo punktu, na którym stał, nie ma już na rzucie');
    return table;
  }
  /** Stan sprzed zmiany wielkości rzutów, której jeszcze nie sprawdzono: linie rzutów i opisy, które za nimi poszły; według arkusza. */
  private readonly grown = new Map<number, { lines: Map<EntityId, ViewLines>; entities: Map<EntityId, Entity | undefined> }>();
  grownViews(layout: number): { readonly lines: ReadonlyMap<EntityId, ViewLines>; readonly entities: ReadonlyMap<EntityId, Entity | undefined> } | undefined { return this.grown.get(layout); }
  settleGrown(layout: number): void { this.grown.delete(layout); }

  /** Przekroje, których linia właśnie się przesunęła, a nowych kresek jeszcze nie ma. */
  private readonly recut = new Set<EntityId>();
  /** Stany rzutu, przy których obiekt stał tak jak teraz. */
  private readonly stood = new WeakMap<Entity, WeakMap<Projection, { mm: number; view: ViewEnt }>>();
  /**
   * Powrót do stanu rzutu, w którym obiekt już był, oddaje go co do bajta: tego, z którego wyszedł, albo jego samego, gdy przy
   * tamtej zmianie nie drgnął. Bez tego otwór, który dopiero potem trafił na linię przekroju, zabierałby ją ze sobą przy cofaniu.
   */
  private backTo(d: DimEnt | LeaderEnt | ViewEnt | HoleTableEnt, old: ViewState, now: ViewState): Entity | null {
    const past = this.trail.get(d);
    if (past && past.from === now.from && past.mm === now.mm && past.view === now.e) return past.dim;
    let stood = this.stood.get(d);
    if (!stood) this.stood.set(d, (stood = new WeakMap()));
    if (old.from) stood.set(old.from, { mm: old.mm, view: old.e });
    const was = now.from && stood.get(now.from);
    return was && was.mm === now.mm && was.view === now.e ? d : null;
  }
  /** Stan rzutów, do którego dopasowane są wymiary, oraz skąd wymiar przyszedł. */
  private readonly seen = new Map<EntityId, ViewState>();
  private readonly trail = new WeakMap<Entity, { from: Projection; mm: number; view: ViewEnt; dim: DimEnt | LeaderEnt | ViewEnt | HoleTableEnt }>();

  private emit(event: ChangeEvent): void { for (const fn of this.listeners) fn(event); }

  private setBase(s: Settings): void { this.base = s; this.paper = paperSettings(s); }

  /** Wymiana całej zawartości (nowy plik, import). Czyści historię i wraca do modelu. */
  load(data: { entities: Iterable<Entity>; layers: Iterable<Layer>; blocks: Iterable<BlockDef>; settings: Settings; layouts?: Iterable<Sheet>; linetypes?: Iterable<Linetype>; projections?: Iterable<readonly [EntityId, Projection, true?]> }): void {
    if (this.open) this.open.rollback();
    const { model } = this;
    model.entities.clear(); model.items.clear(); model.index.clear(); model.links.clear(); this.sheets.clear();
    this.layers.clear(); this.blocks.clear(); this.layouts.clear(); this.linetypes.clear();
    for (const t of data.linetypes ?? []) this.linetypes.set(t.name, t);
    this.undoStack = []; this.redoStack = []; this.session = null;
    this.views.clear();
    this.seen.clear();
    this.recut.clear();
    this.grown.clear();
    const projections = new Map([...(data.projections ?? [])].map(([id, p, old]) => [id, { p, old }]));
    for (const l of data.layers) this.layers.set(l.name, l);
    if (!this.layers.has('0')) this.layers.set('0', DEFAULT_LAYER);
    for (const b of data.blocks) this.blocks.set(b.name, b);
    this.setBase(this.layers.has(data.settings.currentLayer) ? data.settings : { ...data.settings, currentLayer: '0' });
    model.load(data.entities, this.contextOf(MODEL));
    for (const { entities, ...layout } of data.layouts ?? []) {
      this.layouts.set(layout.id, layout);
      // Zapisane linie pasują do zapisanych brył, więc rysunek otwiera się bez silnika.
      for (const e of entities) {
        const known = e.type === 'view' ? projections.get(e.id) : undefined;
        if (e.type !== 'view' || !known) continue;
        if (known.old) this.views.showOld(e.id, known.p); else this.views.set(this.views.key(e), known.p);
      }
      this.at(layout.id).load(entities, this.contextOf(layout.id));
    }
    this.nextId = 1;
    const seen = (id: number) => { this.nextId = Math.max(this.nextId, id + 1); };
    for (const b of this.blocks.values()) for (const e of b.entities) seen(e.id);
    for (const id of this.layouts.keys()) seen(id);
    for (const e of this.everything()) seen(e.id);
    // Rzuty wczytywały się po kolei, więc pierwsze nie znały jeszcze swoich przekrojów i szczegółów.
    this.views.touchSheets();
    this.reindexViews();
    this.followViews(new Set());
    if (this.space !== MODEL) this.switchTo(MODEL);
    this.revision++;
    this.emit({ ids: null, space: MODEL });
  }

  // ── Zapytania ─────────────────────────────────────────────────────────────

  /** Obiekty, których obrys styka się z prostokątem, w kolejności rysowania. */
  search(box: BBox, space = this.space): Entity[] {
    const s = this.at(space);
    return s.index.search(box).map((i) => s.entities.get(i.id)!).sort((a, b) => a.id - b.id);
  }

  boxOf(id: EntityId, space = this.space): BBox | undefined { return this.at(space).items.get(id); }

  isVisible(e: Entity): boolean { return this.layers.get(e.layer)?.visible ?? true; }
  /** Podczas edycji bloku pozostałe obiekty są tylko tłem. */
  inScope(e: Entity): boolean { return !this.session || e.id >= this.session.firstId; }
  isEditable(e: Entity): boolean {
    if (!this.inScope(e)) return false;
    const l = this.layers.get(e.layer);
    return !l || (l.visible && !l.locked);
  }

  /** Zasięg widocznych obiektów albo null dla pustego modelu. Arkusz obejmuje zawsze całą kartkę. */
  extents(space = this.space): BBox | null {
    const b: BBox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    const s = this.at(space);
    for (const e of s.entities.values()) {
      if (!this.isVisible(e)) continue;
      // Wstawienie pustego bloku niczego nie rysuje, a potrafi stać kilometry od rysunku.
      if (e.type === 'insert' && !this.blocks.get(e.block)?.entities.length) continue;
      const i = s.items.get(e.id)!;
      b.minX = Math.min(b.minX, i.minX); b.minY = Math.min(b.minY, i.minY);
      b.maxX = Math.max(b.maxX, i.maxX); b.maxY = Math.max(b.maxY, i.maxY);
    }
    const sheet = this.layouts.get(space);
    if (sheet) return { minX: Math.min(b.minX, 0), minY: Math.min(b.minY, 0), maxX: Math.max(b.maxX, sheet.width), maxY: Math.max(b.maxY, sheet.height) };
    return Number.isFinite(b.minX) ? b : null;
  }

  layerOf(e: { layer: string }): Layer { return this.layers.get(e.layer) ?? DEFAULT_LAYER; }
}

/** Szczegół wycięty z przekroju tnie bryłę w tym samym miejscu co on. */
const withSection = (d: ViewEnt, on: ViewEnt): ViewEnt => (on.section && JSON.stringify(d.section) !== JSON.stringify(on.section) ? { ...d, section: on.section } : d);
/** Otwory widziane w osiach to tak, jak w osiach from; potrzebne, gdy linia przekroju się obróciła. */
function facingAs(holes: Projection['holes'], from: Frame, to: Frame): Projection['holes'] {
  if (!holes || sameFrame(from, to)) return holes;
  const cell = (a: 'x' | 'y' | 'z', b: 'x' | 'y' | 'z') => to.right[a] * from.right[b] + to.up[a] * from.up[b] + to.back[a] * from.back[b];
  const m: Mat3D = [cell('x', 'x'), cell('y', 'x'), cell('z', 'x'), cell('x', 'y'), cell('y', 'y'), cell('z', 'y'), cell('x', 'z'), cell('y', 'z'), cell('z', 'z'), 0, 0, 0];
  return holes.map((h) => ({ ...h, f: moveFeature(h.f, m) }));
}

const resized = (a: BBox, b: BBox): boolean => (['minX', 'minY', 'maxX', 'maxY'] as const).some((k) => Math.abs(a[k] - b[k]) > 1e-6);

type Follower = 'dim' | NoteKind;
/** Podmiot komunikatu: „Wymiar”, „Odnośniki (3)”, „Wymiary i odnośniki (5)”. */
function named(list: readonly Follower[]): string {
  const names = { dim: ['Wymiar', 'wymiary'], leader: ['Odnośnik', 'odnośniki'], finish: ['Znak chropowatości', 'znaki chropowatości'], frame: ['Ramka tolerancji', 'ramki tolerancji'], datum: ['Oznaczenie bazy', 'oznaczenia baz'] } as const;
  if (list.length === 1) return names[list[0]!][0];
  const all = (['dim', 'leader', 'finish', 'frame', 'datum'] as const).filter((k) => list.includes(k)).map((k) => names[k][1]);
  const text = [all.slice(0, -1).join(', '), all.at(-1)!].filter(Boolean).join(' i ');
  return `${text[0]!.toUpperCase()}${text.slice(1)} (${list.length})`;
}

const paperSettings = (s: Settings): Settings => ({ ...s, units: 'mm', annoScale: 1, ...(s.ltScale && { ltScale: s.ltScale * paperMm(s.units) }) });

const toWrite = (c: Change, value: unknown): Write => ({ t: c.t, key: c.key, ...(c.t === 'entity' && { space: c.space }), value }) as Write;

function set<K, V>(map: Map<K, V>, key: K, value: V | undefined): void {
  if (value === undefined) map.delete(key); else map.set(key, value);
}

/**
 * Jedyna droga do zmiany rysunku. Zmiany widać od razu, a commit zamyka je w jeden krok undo.
 */
export class Transaction {
  private changes = new Map<string, Change>();
  private done = false;

  constructor(private readonly doc: Drawing, readonly name: string, private readonly finish: (changes: readonly Change[] | null) => void) {}

  get isOpen(): boolean { return !this.done; }

  add(draft: Draft, space = this.doc.active): Entity {
    const e = {
      layer: this.doc.modelSettings.currentLayer, color: null, linetype: null, weight: null,
      ...draft, id: this.doc.newId(),
    } as Entity;
    this.write({ t: 'entity', key: e.id, space, after: e });
    return e;
  }

  addMany(drafts: readonly Draft[]): Entity[] { return drafts.map((d) => this.add(d)); }

  replace(e: Entity): void {
    const space = this.doc.spaceOf(e.id);
    if (space === null) throw new Error(`Brak obiektu ${e.id}`);
    const before = this.doc.entitiesOf(space).get(e.id)!;
    if (before !== e) this.write({ t: 'entity', key: e.id, space, before, after: e });
  }

  modify(id: EntityId, fn: (e: Entity) => Entity): void {
    const space = this.doc.spaceOf(id);
    if (space !== null) this.replace(fn(this.doc.entitiesOf(space).get(id)!));
  }

  erase(id: EntityId): void {
    const space = this.doc.spaceOf(id);
    if (space !== null) this.write({ t: 'entity', key: id, space, before: this.doc.entitiesOf(space).get(id)! });
  }

  /** Przywraca usunięty wcześniej obiekt pod jego dawnym identyfikatorem. */
  restore(e: Entity, space = this.doc.active): void {
    this.write({ t: 'entity', key: e.id, space, before: this.doc.entitiesOf(space).get(e.id), after: e });
  }

  setSession(session: BlockSession | null): void {
    this.write({ t: 'session', key: '', before: this.doc.session, after: session });
  }

  setLayer(layer: Layer): void {
    this.write({ t: 'layer', key: layer.name, before: this.doc.layers.get(layer.name), after: layer });
  }

  removeLayer(name: string): void {
    const before = this.doc.layers.get(name);
    if (before && name !== '0') this.write({ t: 'layer', key: name, before });
  }

  setBlock(block: BlockDef): void {
    this.write({ t: 'block', key: block.name, before: this.doc.blocks.get(block.name), after: block });
  }

  setLayout(layout: Layout): void {
    this.write({ t: 'layout', key: layout.id, before: this.doc.layouts.get(layout.id), after: layout });
  }

  /** Usuwa arkusz razem z tym, co na nim leży. */
  removeLayout(id: number): void {
    const before = this.doc.layouts.get(id);
    if (!before) return;
    for (const e of [...this.doc.entitiesOf(id).values()]) this.write({ t: 'entity', key: e.id, space: id, before: e });
    this.write({ t: 'layout', key: id, before });
  }

  /** Zmienia ustawienia rysunku; dotyczą modelu, także gdy otwarty jest arkusz. */
  set(patch: Partial<Settings>): void {
    this.write({ t: 'settings', key: '', before: this.doc.modelSettings, after: { ...this.doc.modelSettings, ...patch } });
  }

  /** Układ rzutów ustalono już w tej transakcji; nie trzeba go sprawdzać drugi raz. */
  arranged = false;

  commit(): void {
    if (this.done) return;
    const now = () => [...this.changes.values()].filter((c): c is EntityChange => c.t === 'entity');
    // Wszystko poniżej jest dodatkiem do zmiany użytkownika; jego kłopoty nie mogą jej zablokować.
    const attempt = <T>(what: string, none: T, work: () => T): T => { try { return work(); } catch (e) { console.warn(`Nie udało się odświeżyć: ${what}`, e); return none; } };
    // Najpierw to, co zmienia miejsce rzutów, bo wymiary i odnośniki idą za nimi.
    const notes = attempt('wykaz części', [], () => refreshParts(this.doc, this, now()));
    notes.push(...attempt<string[]>('bazy', [], () => refreshDatums(this.doc, this, now())));
    notes.push(...attempt<string[]>('kłady', [], () => refreshProfiles(this.doc, this, now())));
    notes.push(...attempt<string[]>('szczegóły', [], () => refreshDetails(this.doc, this, now())));
    notes.push(...attempt<string[]>('tabele otworów', [], () => refreshHoleTables(this.doc, this, now(), [...this.changes.values()].some((c) => c.t === 'settings'))));
    attempt('znak zbiorczy', undefined, () => refreshDocked(this.doc, this, [...this.changes.values()]));
    if (!this.arranged) notes.push(...attempt<string[]>('układ rzutów', [], () => refreshArrangement(this.doc, this, now(), [...this.changes.values()].flatMap((c) => (c.t === 'layout' ? [{ before: c.before, after: c.after }] : [])))));
    // Rozsunięte rzuty zabierają swoje kłady.
    if (this.arranged) attempt<string[]>('kłady', [], () => refreshProfiles(this.doc, this, now()));
    const blocks = [...this.changes.values()].flatMap((c) => (c.t === 'block' && c.before && c.after ? [{ name: c.key, before: c.before }] : []));
    const entities = now();
    const lost = attempt('kreskowania', 0, () => refreshHatches(this.doc, this, entities, blocks.map((b) => b.name)));
    const loose = attempt('wymiary', 0, () => refreshDims(this.doc, this, entities, blocks));
    // Kreskowania mogły się właśnie zmienić, a odnośnik do materiału wskazuje często samo kreskowanie.
    const free = attempt<Follower[]>('odnośniki', [], () => refreshLeaders(this.doc, this, now(), blocks));
    this.done = true;
    this.finish([...this.changes.values()]);
    if (lost) this.doc.notice(lost === 1 ? 'Kreskowanie straciło powiązanie z obrysem' : `Kreskowania (${lost}) straciły powiązanie z obrysem`);
    for (const m of notes) this.doc.notice(m);
    const apart = [...Array<Follower>(loose).fill('dim'), ...free];
    if (apart.length) this.doc.notice(`${named(apart)} ${apart.length === 1 ? 'stracił powiązanie z obiektem' : 'straciły powiązanie z obiektami'}`);
  }

  rollback(): void {
    if (this.done) return;
    this.done = true;
    const back = [...this.changes.values()].reverse().map((c) => toWrite(c, c.before));
    if (back.length) this.doc.put(back);
    this.finish(null);
  }

  /** Kolejne zmiany tego samego rekordu łączą się w jedną, od pierwszego stanu do ostatniego. */
  private write(c: Change): void {
    if (this.done) throw new Error('Transakcja jest zamknięta');
    const key = `${c.t}:${c.key}`;
    const prev = this.changes.get(key);
    const merged = (prev ? { ...c, before: prev.before } : c) as Change;
    if (merged.before === undefined && merged.after === undefined) this.changes.delete(key);
    else this.changes.set(key, merged);
    this.doc.put([toWrite(c, c.after)]);
  }
}
