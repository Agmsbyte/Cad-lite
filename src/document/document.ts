import RBush from 'rbush';
import type { BBox } from '../geometry/bbox';
import type { BlockSession } from './blockEdit';
import { boundsOf } from './entity';
import {
  type BlockDef, DEFAULT_LAYER, DEFAULT_SETTINGS, type Draft, type Entity, type EntityId, type Layer, type Settings,
} from './types';

/** Jedna zmiana rekordu: brak before = dodanie, brak after = usunięcie. */
type Change =
  | { t: 'entity'; key: EntityId; before?: Entity; after?: Entity }
  | { t: 'layer'; key: string; before?: Layer; after?: Layer }
  | { t: 'block'; key: string; before?: BlockDef; after?: BlockDef }
  | { t: 'settings'; key: ''; before: Settings; after: Settings }
  | { t: 'session'; key: ''; before: BlockSession | null; after: BlockSession | null };

export interface UndoRecord { readonly name: string; readonly changes: readonly Change[] }

/** Co się zmieniło; null w ids oznacza „wszystko do odświeżenia” (warstwy, bloki, ustawienia). */
export interface ChangeEvent { ids: ReadonlySet<EntityId> | null }

interface Item extends BBox { id: EntityId }

/**
 * Rysunek. Rekordy są niezmienne: edycja podmienia obiekt na nowy, dlatego dziennik undo
 * przechowuje tylko odwołania do starej i nowej wersji zamiast kopii.
 */
export class Drawing {
  readonly entities = new Map<EntityId, Entity>();
  readonly layers = new Map<string, Layer>([['0', DEFAULT_LAYER]]);
  readonly blocks = new Map<string, BlockDef>();
  settings: Settings = DEFAULT_SETTINGS;
  /** Trwająca edycja bloku w miejscu albo null. */
  session: BlockSession | null = null;

  private nextId = 1;
  private readonly index = new RBush<Item>(16);
  private readonly items = new Map<EntityId, Item>();
  private undoStack: UndoRecord[] = [];
  private redoStack: UndoRecord[] = [];
  private listeners = new Set<(e: ChangeEvent) => void>();
  private open: Transaction | null = null;
  /** Rośnie przy każdej zatwierdzonej zmianie; pozwala wykryć niezapisane zmiany. */
  revision = 0;

  onChange(fn: (e: ChangeEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  get canUndo(): boolean { return this.undoStack.length > 0; }
  get canRedo(): boolean { return this.redoStack.length > 0; }

  begin(name: string): Transaction {
    if (this.open) throw new Error('Transakcja już trwa');
    this.open = new Transaction(this, name, (record) => {
      this.open = null;
      if (record?.changes.length) {
        this.undoStack.push(record);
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
    this.put(list.map((c) => ({ t: c.t, key: c.key, value: back ? c.before : c.after }) as Write));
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
    for (const w of writes) {
      if (w.t === 'entity') {
        const old = this.items.get(w.key);
        if (old) { this.index.remove(old); this.items.delete(w.key); }
        if (w.value) {
          this.entities.set(w.key, w.value);
          this.addItem(w.value);
        } else this.entities.delete(w.key);
        ids?.add(w.key);
        continue;
      }
      ids = null;
      if (w.t === 'layer') set(this.layers, w.key, w.value);
      else if (w.t === 'block') set(this.blocks, w.key, w.value);
      else if (w.t === 'session') this.session = w.value ?? null;
      else if (w.value) this.settings = w.value;
    }
    // Definicja bloku lub skala opisu zmienia obrys obiektów, które z nich korzystają.
    if (!ids) this.reindex((e) => e.type === 'insert' || e.type === 'dim');
    const event = { ids };
    for (const fn of this.listeners) fn(event);
  }

  private addItem(e: Entity): void {
    const item = { ...boundsOf(e, this), id: e.id };
    this.items.set(e.id, item);
    this.index.insert(item);
  }

  private reindex(which: (e: Entity) => boolean): void {
    for (const e of this.entities.values()) {
      if (!which(e)) continue;
      const old = this.items.get(e.id);
      if (old) this.index.remove(old);
      this.addItem(e);
    }
  }

  /** Wymiana całej zawartości (nowy plik, import). Czyści historię. */
  load(data: { entities: Iterable<Entity>; layers: Iterable<Layer>; blocks: Iterable<BlockDef>; settings: Settings }): void {
    if (this.open) this.open.rollback();
    this.entities.clear(); this.layers.clear(); this.blocks.clear(); this.items.clear(); this.index.clear();
    this.undoStack = []; this.redoStack = []; this.session = null;
    for (const l of data.layers) this.layers.set(l.name, l);
    if (!this.layers.has('0')) this.layers.set('0', DEFAULT_LAYER);
    for (const b of data.blocks) this.blocks.set(b.name, b);
    this.settings = this.layers.has(data.settings.currentLayer) ? data.settings : { ...data.settings, currentLayer: '0' };
    this.nextId = 1;
    const items: Item[] = [];
    const add = (e: Entity) => { this.nextId = Math.max(this.nextId, e.id + 1); };
    for (const b of this.blocks.values()) b.entities.forEach(add);
    for (const e of data.entities) {
      this.entities.set(e.id, e);
      add(e);
      const item = { ...boundsOf(e, this), id: e.id };
      this.items.set(e.id, item);
      items.push(item);
    }
    this.index.load(items);
    this.revision++;
    for (const fn of this.listeners) fn({ ids: null });
  }

  /** Obiekty, których obrys styka się z prostokątem, w kolejności rysowania. */
  search(box: BBox): Entity[] {
    return this.index.search(box).map((i) => this.entities.get(i.id)!).sort((a, b) => a.id - b.id);
  }

  boxOf(id: EntityId): BBox | undefined { return this.items.get(id); }

  isVisible(e: Entity): boolean { return this.layers.get(e.layer)?.visible ?? true; }
  /** Podczas edycji bloku pozostałe obiekty są tylko tłem. */
  inScope(e: Entity): boolean { return !this.session || e.id >= this.session.firstId; }
  isEditable(e: Entity): boolean {
    if (!this.inScope(e)) return false;
    const l = this.layers.get(e.layer);
    return !l || (l.visible && !l.locked);
  }

  /** Zasięg widocznych obiektów albo null dla pustego rysunku. */
  extents(): BBox | null {
    const b: BBox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const e of this.entities.values()) {
      if (!this.isVisible(e)) continue;
      const i = this.items.get(e.id)!;
      b.minX = Math.min(b.minX, i.minX); b.minY = Math.min(b.minY, i.minY);
      b.maxX = Math.max(b.maxX, i.maxX); b.maxY = Math.max(b.maxY, i.maxY);
    }
    return Number.isFinite(b.minX) ? b : null;
  }

  layerOf(e: { layer: string }): Layer { return this.layers.get(e.layer) ?? DEFAULT_LAYER; }
}

type Write =
  | { t: 'entity'; key: EntityId; value?: Entity }
  | { t: 'layer'; key: string; value?: Layer }
  | { t: 'block'; key: string; value?: BlockDef }
  | { t: 'settings'; key: ''; value?: Settings }
  | { t: 'session'; key: ''; value?: BlockSession | null };

function set<K, V>(map: Map<K, V>, key: K, value: V | undefined): void {
  if (value === undefined) map.delete(key); else map.set(key, value);
}

/**
 * Jedyna droga do zmiany rysunku. Zmiany widać od razu, a commit zamyka je w jeden krok undo.
 */
export class Transaction {
  private changes = new Map<string, Change>();
  private done = false;

  constructor(private readonly doc: Drawing, readonly name: string, private readonly finish: (r: UndoRecord | null) => void) {}

  get isOpen(): boolean { return !this.done; }

  add(draft: Draft): Entity {
    const e = {
      layer: this.doc.settings.currentLayer, color: null, linetype: null, weight: null,
      ...draft, id: this.doc.newId(),
    } as Entity;
    this.write({ t: 'entity', key: e.id, after: e });
    return e;
  }

  addMany(drafts: readonly Draft[]): Entity[] { return drafts.map((d) => this.add(d)); }

  replace(e: Entity): void {
    const before = this.doc.entities.get(e.id);
    if (!before) throw new Error(`Brak obiektu ${e.id}`);
    if (before !== e) this.write({ t: 'entity', key: e.id, before, after: e });
  }

  modify(id: EntityId, fn: (e: Entity) => Entity): void {
    const e = this.doc.entities.get(id);
    if (e) this.replace(fn(e));
  }

  erase(id: EntityId): void {
    const before = this.doc.entities.get(id);
    if (before) this.write({ t: 'entity', key: id, before });
  }

  /** Przywraca usunięty wcześniej obiekt pod jego dawnym identyfikatorem. */
  restore(e: Entity): void {
    this.write({ t: 'entity', key: e.id, before: this.doc.entities.get(e.id), after: e });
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

  set(patch: Partial<Settings>): void {
    this.write({ t: 'settings', key: '', before: this.doc.settings, after: { ...this.doc.settings, ...patch } });
  }

  commit(): void {
    if (this.done) return;
    this.done = true;
    this.finish({ name: this.name, changes: [...this.changes.values()] });
  }

  rollback(): void {
    if (this.done) return;
    this.done = true;
    const back = [...this.changes.values()].reverse().map((c) => ({ t: c.t, key: c.key, value: c.before }) as Write);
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
    this.doc.put([{ t: c.t, key: c.key, value: c.after } as Write]);
  }
}
