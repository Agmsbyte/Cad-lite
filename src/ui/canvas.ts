import { type Vec, DEG, angleOf, dist, normAngle, sub } from '../geometry/vec';
import { apply } from '../geometry/mat';
import { heavyOutline } from '../document/blockIndex';
import type { Drawing } from '../document/document';
import { SCALES, fitModel, layoutFrame, viewportContext, viewportFactor, viewportRect, viewportsOf } from '../document/layout';
import { type Draft, type Entity, MODEL, type ViewportEnt, type Picture } from '../document/types';
import { containsPoint } from '../geometry/bbox';
import type { CommandManager, Selection } from '../interaction/command';
import { type Grip, gripsOf } from '../interaction/grips';
import { PICK_PX, SNAPS, type SnapHit, type SnapKind, constrain, findSnap, toGrid } from '../interaction/snap';
import { pickAt, pickBox } from '../interaction/pick';
import type { View } from '../interaction/view';
import { Bitmaps } from '../render/bitmaps';
import { drawOnCanvas } from '../render/canvas2d';
import { Renderer, type SheetView, type Theme, viewportCamera } from '../render/renderer';
import { formatNumber } from '../document/dimension';
import { $ } from './dom';

export interface Modes { grid: boolean; snapGrid: boolean; ortho: boolean; polar: boolean; osnap: boolean; weights: boolean; polarStep: number; snaps: Set<SnapKind> }

interface Colors extends Theme { snap: string }

const GRIP_PX = 5;
const MAX_GRIP_OBJECTS = 60;

/** Płótno: kamera, wskaźnik, przyciąganie, zaznaczanie i warstwa podglądu nad renderem GPU. */
export class CanvasView {
  readonly renderer: Renderer | null;
  private readonly bitmaps = new Bitmaps(() => this.redraw());
  private readonly images = (p: Picture): ImageBitmap | null => this.bitmaps.get(p);
  private readonly gl = $<HTMLCanvasElement>('gl');
  private readonly top = $<HTMLCanvasElement>('overlay');
  private readonly note = $('cursor-note');
  private readonly g: CanvasRenderingContext2D;
  private modelColors!: Colors;
  /** Kartka jest biała w obu motywach, bo ma wyglądać jak wydruk. */
  private paperColors!: Colors;
  get modelTheme(): Theme & { snap: string } { return this.modelColors; }
  onTheme: () => void = () => {};
  private get colors(): Colors { return this.doc.layout ? this.paperColors : this.modelColors; }
  /** Ustawianie widoku w rzucie: live to rzut w trakcie zmian, jeszcze niezapisany. */
  private adjust: { start: ViewportEnt; live: ViewportEnt; wheel: number } | null = null;
  onAdjust: () => void = () => {};
  private dpr = 1;
  private frame = 0;
  private sceneDirty = true;

  /** Położenie kursora na ekranie i w rysunku (po przyciągnięciu). */
  private screen: Vec | null = null;
  cursor: Vec = { x: 0, y: 0 };
  private snap: SnapHit | null = null;
  private guide: number | null = null;
  private hover: Entity | null = null;
  private windowStart: Vec | null = null;
  private grip: { entity: Entity; grip: Grip; moved: boolean } | null = null;
  private press: { at: Vec; button: number; panning: boolean; touch: boolean; opened: boolean } | null = null;
  private readonly touches = new Map<number, Vec>();
  private pinch: { d: number; c: Vec } | null = null;
  private touch = false;
  hand = false;
  onCursor: (p: Vec) => void = () => {};
  onEdit: (e: Entity) => void = () => {};

  constructor(
    private readonly doc: Drawing, readonly view: View, private readonly sel: Selection,
    private readonly cad: CommandManager, readonly modes: Modes,
  ) {
    this.g = this.top.getContext('2d')!;
    this.readColors();
    try { this.renderer = new Renderer(this.gl, doc, this.colors, () => this.redraw()); } catch { this.renderer = null; }
    doc.onChange(() => { this.hover = null; this.redraw(); });
    doc.onActivate(() => {
      this.adjust = null;
      this.grip = null;
      this.windowStart = null;
      this.hover = null;
      this.renderer?.setTheme(this.colors);
      this.onAdjust();
    });
    sel.onChange(() => { this.renderer?.setSelection(sel.ids); this.redraw(); });
    new ResizeObserver(() => this.resize()).observe(this.top.parentElement!);
    const themed = () => { this.readColors(); this.renderer?.setTheme(this.colors); this.redraw(); this.onTheme(); };
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', themed);
    new MutationObserver(themed).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    this.bind();
    this.resize();
  }

  /** Kolory motywu w postaci #rrggbb, bo GPU nie zna zmiennych CSS. */
  private readColors(): void {
    const probe = document.createElement('i');
    document.body.append(probe);
    const px = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    const read = (name: string): string => {
      probe.style.color = `var(--${name})`;
      px.fillStyle = getComputedStyle(probe).color;
      px.fillRect(0, 0, 1, 1);
      return `#${[...px.getImageData(0, 0, 1, 1).data].slice(0, 3).map((n) => n.toString(16).padStart(2, '0')).join('')}`;
    };
    const [desk, shadow] = [read('desk'), read('desk-shadow')];
    this.paperColors = { desk, shadow, bg: '#ffffff', fg: '#141211', grid: '#f0eeeb', gridMajor: '#dedad5', axis: '#dedad5', select: '#c4006e', snap: '#c25700' };
    this.modelColors = { desk, shadow, bg: read('sheet'), fg: read('sheet-ink'), grid: read('grid'), gridMajor: read('grid-major'), axis: read('axis'), select: read('select'), snap: read('snap') };
    probe.remove();
  }

  private resize(): void {
    const box = this.top.parentElement!.getBoundingClientRect();
    if (!box.width || !box.height) return;
    this.dpr = Math.min(3, devicePixelRatio || 1);
    this.view.width = box.width;
    this.view.height = box.height;
    for (const c of [this.gl, this.top]) { c.width = Math.round(box.width * this.dpr); c.height = Math.round(box.height * this.dpr); }
    this.redraw();
  }

  /** Pełne odświeżenie: scena i podgląd. */
  redraw(): void { this.sceneDirty = true; this.refresh(); }
  /** Tylko warstwa podglądu, np. po ruchu kursora. */
  refresh(): void { this.frame ||= requestAnimationFrame(() => this.paint()); }

  private paint(): void {
    this.frame = 0;
    if (this.sceneDirty) {
      this.sceneDirty = false;
      if (this.renderer) {
        // Na kartce siatka tylko przeszkadza, chyba że ktoś do niej przyciąga.
        this.renderer.showGrid = this.modes.grid && (!this.doc.layout || this.modes.snapGrid);
        this.renderer.showWeights = this.modes.weights;
        if (this.renderer.draw(this.view, this.dpr, this.sheet())) this.redraw();
      }
    }
    this.paintOverlay();
  }

  /** Otwarty arkusz z ramką i rzutami; w modelu null. */
  private sheet(): SheetView | null {
    const { layout } = this.doc;
    if (!layout) return null;
    const { adjust } = this;
    const frame = layoutFrame(this.doc, layout).map((d, i) => ({ layer: '', color: null, linetype: null, weight: null, ...d, id: -1 - i }) as Entity);
    return { layout, frame, viewports: viewportsOf(this.doc, layout.id).map((vp) => (adjust?.start.id === vp.id ? adjust.live : vp)) };
  }

  // ── Widok w rzucie ────────────────────────────────────────────────────────

  get adjusting(): ViewportEnt | null { return this.adjust?.live ?? null; }

  /** Trwa przeciąganie uchwytu, okna zaznaczania albo widoku w rzucie. */
  get busy(): boolean { return !!this.grip || !!this.windowStart || !!this.adjust; }

  beginAdjust(id: number): void {
    const vp = this.doc.entities.get(id);
    if (vp?.type !== 'viewport') return;
    this.endAdjust(true);
    this.escape();
    this.sel.clear();
    this.adjust = { start: vp, live: vp, wheel: 0 };
    this.top.classList.add('pan');
    this.onAdjust();
    this.redraw();
  }

  /** Kończy ustawianie widoku: zapisuje je jednym krokiem undo albo wraca do poprzedniego. */
  endAdjust(keep: boolean): boolean {
    const a = this.adjust;
    if (!a) return false;
    this.adjust = null;
    this.top.classList.toggle('pan', this.hand);
    if (keep && a.live !== a.start && this.doc.entities.has(a.start.id)) {
      const { center, scale } = a.live;
      this.doc.transact('Widok rzutu', (tx) => tx.modify(a.start.id, (e) => ({ ...e, center, scale }) as ViewportEnt));
    }
    this.onAdjust();
    this.redraw();
    return true;
  }

  private setLive(patch: Partial<Pick<ViewportEnt, 'center' | 'scale'>>): void {
    if (!this.adjust) return;
    this.adjust.live = { ...this.adjust.live, ...patch };
    this.onAdjust();
    this.redraw();
  }

  /** Zmienia skalę, zostawiając w miejscu punkt modelu widoczny w punkcie papieru at. */
  adjustScale(scale: number, at?: Vec): void {
    const vp = this.adjust?.live;
    if (!vp) return;
    const p = at ?? vp.p;
    const model = this.doc.modelSettings;
    const [k0, k1] = [viewportFactor(vp, model), viewportFactor({ ...vp, scale }, model)];
    this.setLive({ scale, center: { x: vp.center.x + (p.x - vp.p.x) * (1 / k0 - 1 / k1), y: vp.center.y + (p.y - vp.p.y) * (1 / k0 - 1 / k1) } });
  }

  adjustFit(): void { if (this.adjust) this.setLive(fitModel(this.doc, this.adjust.live)); }

  /** Następna znormalizowana skala: dir > 0 przybliża. */
  private stepScale(dir: number, at: Vec): void {
    const now = this.adjust!.live.scale;
    const next = dir > 0 ? [...SCALES].reverse().find((s) => s < now * 0.999) : SCALES.find((s) => s > now * 1.001);
    if (next) this.adjustScale(next, at);
  }

  private panLive(dx: number, dy: number): void {
    const vp = this.adjust!.live;
    const k = viewportFactor(vp, this.doc.modelSettings) * this.view.scale;
    this.setLive({ center: { x: vp.center.x - dx / k, y: vp.center.y + dy / k } });
  }

  private inLive(screen: Vec): boolean { return !!this.adjust && containsPoint(viewportRect(this.adjust.live), this.view.toWorld(screen)); }

  // ── Kursor ────────────────────────────────────────────────────────────────

  private get base(): Vec | null {
    if (this.grip) return this.grip.grip.p;
    const ask = this.cad.ask;
    return ask && (ask.kind === 'point' || ask.kind === 'number') ? (ask.base ?? null) : null;
  }

  /** Czy program czeka teraz na punkt (a nie na wybór obiektu)? */
  private get wantsPoint(): boolean {
    const ask = this.cad.ask;
    return !!this.grip || ask?.kind === 'point' || (ask?.kind === 'number' && !!ask.base);
  }

  private track(screen: Vec): void {
    this.screen = screen;
    const raw = this.view.toWorld(screen);
    this.snap = null;
    this.guide = null;
    this.hover = null;
    let p = raw;
    const ask = this.cad.ask;
    if (this.wantsPoint) {
      const free = this.grip ? this.grip.grip.noSnap : (ask?.kind === 'point' || ask?.kind === 'number') && ask.noSnap;
      const { base } = this;
      if (!free && this.modes.osnap) this.snap = findSnap(this.doc, raw, this.view.scale, { modes: this.modes.snaps, base, edge: ask?.kind === 'point' && !!ask.edge, measure: ask?.kind === 'number' && !ask.angle, ...(this.grip && { exclude: new Set([this.grip.entity.id]) }) });
      if (this.snap) p = this.snap.p;
      else {
        if (!free && this.modes.snapGrid) p = toGrid(p, this.view.gridStep());
        // Narożnik prostokąta nie może być zablokowany w poziomie ani w pionie.
        if (base && !(ask?.kind === 'point' && ask.box) && !free) {
          const c = constrain(base, p, this.view.scale, { ortho: this.modes.ortho, polar: this.modes.polar, step: this.modes.polarStep });
          p = c.p;
          this.guide = c.angle;
        }
      }
    } else if (!this.windowStart && !this.press?.panning && !this.hand && !this.adjust) {
      // Komendy mogą wskazywać tło edytowanego bloku (np. jako krawędź), ale zaznaczyć go nie można.
      const accept = ask?.kind === 'pick' ? ask.accept : (e: Entity) => this.doc.isEditable(e);
      this.hover = pickAt(this.doc, raw, (this.touch ? 18 : PICK_PX) / this.view.scale, accept);
    }
    this.cursor = p;
    this.onCursor(p);
    this.refresh();
  }

  // ── Zdarzenia ─────────────────────────────────────────────────────────────

  private at(e: PointerEvent | WheelEvent | MouseEvent): Vec {
    const r = this.top.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private bind(): void {
    const c = this.top;
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      if (this.adjust && this.inLive(this.at(e))) {
        // Skala przeskakuje po znormalizowanych wartościach; gładzik wysyła wiele drobnych ruchów, więc je sumujemy.
        this.adjust.wheel += e.deltaY * unit * (e.ctrlKey ? 5 : 1);
        if (Math.abs(this.adjust.wheel) < 60) return;
        const dir = -Math.sign(this.adjust.wheel);
        this.adjust.wheel = 0;
        this.stepScale(dir, this.view.toWorld(this.at(e)));
        return;
      }
      if (e.shiftKey) this.view.pan(-(e.deltaX + e.deltaY) * unit, 0);
      else this.view.zoomAt(this.at(e), Math.exp(-Math.max(-240, Math.min(240, e.deltaY * unit)) * (e.ctrlKey ? 0.01 : 0.0018)));
      this.track(this.at(e));
      this.redraw();
    }, { passive: false });
    c.addEventListener('pointerdown', (e) => this.down(e));
    c.addEventListener('pointermove', (e) => this.move(e));
    c.addEventListener('pointerup', (e) => this.up(e));
    c.addEventListener('pointercancel', (e) => { this.touches.delete(e.pointerId); this.press = null; this.pinch = null; });
    c.addEventListener('pointerleave', () => { if (!this.press) { this.screen = null; this.hover = null; this.refresh(); } });
    c.addEventListener('dblclick', (e) => {
      if (this.cad.active) return;
      const hit = pickAt(this.doc, this.view.toWorld(this.at(e)), PICK_PX / this.view.scale, (x) => this.doc.inScope(x));
      // Pierwsze kliknięcie mogło już chwycić uchwyt albo otworzyć okno.
      this.escape();
      const p = this.view.toWorld(this.at(e));
      const vp = this.doc.layout && !this.adjust && (!hit || hit.type === 'viewport') ? viewportsOf(this.doc, this.doc.active).reverse().find((x) => containsPoint(viewportRect(x), p)) : undefined;
      if (vp) { this.beginAdjust(vp.id); return; }
      if (this.adjust) return;
      if (hit) { this.sel.replace([hit.id]); this.onEdit(hit); }
    });
    c.addEventListener('auxclick', (e) => { if (e.button === 1 && e.detail === 2) this.cad.run('ZOOM'); });
  }

  private down(e: PointerEvent): void {
    this.touch = e.pointerType === 'touch';
    const at = this.at(e);
    try { this.top.setPointerCapture(e.pointerId); } catch { /* wskaźnik mógł już zniknąć */ }
    if (this.touch) {
      this.touches.set(e.pointerId, at);
      if (this.touches.size === 2) {
        // Drugi palec zamienia gest w przesuwanie i powiększanie.
        this.press = null;
        if (this.grip) this.grip = null;
        this.pinch = this.pinchState();
        this.screen = null;
        this.refresh();
        return;
      }
      if (this.touches.size > 2) return;
    } else this.top.focus({ preventScroll: true });
    this.track(at);
    if (this.adjust && e.button !== 1) {
      // Przeciąganie w rzucie przesuwa model, a kliknięcie poza nim kończy ustawianie.
      if (e.button === 0 && this.inLive(at)) this.press = { at, button: 0, panning: true, touch: this.touch, opened: true };
      else this.endAdjust(true);
      return;
    }
    if (e.button === 2) {
      // Prawy przycisk zatwierdza jak Enter.
      if (this.windowStart) { this.windowStart = null; this.refresh(); }
      else this.cad.submit('', this.cursor);
      return;
    }
    const panning = e.button === 1 || this.hand;
    if (e.button === 1) e.preventDefault();
    this.press = { at, button: e.button, panning, touch: this.touch, opened: false };
    if (panning || e.button !== 0 || this.touch) return;
    this.pressPrimary(at, e.shiftKey);
  }

  private pressPrimary(at: Vec, shift: boolean): void {
    if (this.grip) return;
    if (this.wantsPoint) { this.cad.click(this.cursor); this.track(at); return; }
    const ask = this.cad.ask;
    const world = this.view.toWorld(at);
    if (ask?.kind === 'pick') {
      if (this.hover) { this.cad.answer({ t: 'pick', e: this.hover, p: world }); this.track(at); }
      return;
    }
    if (ask && ask.kind !== 'select') return;
    if (this.windowStart) return;
    if (!ask && this.startGrip(at)) { this.grip!.moved = this.touch; return; }
    if (this.hover) this.toggle(this.hover, shift);
    else { this.windowStart = world; if (this.press) this.press.opened = true; }
    this.refresh();
  }

  private toggle(e: Entity, remove: boolean): void {
    if (remove || (this.touch && this.sel.ids.has(e.id))) this.sel.remove([e.id]);
    else this.sel.add([e.id]);
  }

  private startGrip(at: Vec): boolean {
    for (const { entity, grip } of this.grips()) {
      if (dist(this.view.toScreen(grip.p), at) > GRIP_PX + (this.touch ? 14 : 4)) continue;
      if (!this.doc.isEditable(entity)) return false;
      this.grip = { entity, grip, moved: false };
      this.track(at);
      return true;
    }
    return false;
  }

  private move(e: PointerEvent): void {
    const at = this.at(e);
    this.touch = e.pointerType === 'touch';
    if (this.touch) {
      if (!this.touches.has(e.pointerId)) return;
      this.touches.set(e.pointerId, at);
      if (this.pinch) {
        const next = this.pinchState();
        if (!next) return;
        if (this.adjust && this.inLive(next.c)) {
          this.panLive(next.c.x - this.pinch.c.x, next.c.y - this.pinch.c.y);
          const ratio = next.d / Math.max(1, this.pinch.d);
          if (ratio > 1.35 || ratio < 0.74) { this.stepScale(ratio > 1 ? 1 : -1, this.view.toWorld(next.c)); this.pinch = next; } else this.pinch = { d: this.pinch.d, c: next.c };
          return;
        }
        this.view.pan(next.c.x - this.pinch.c.x, next.c.y - this.pinch.c.y);
        this.view.zoomAt(next.c, next.d / Math.max(1, this.pinch.d));
        this.pinch = next;
        this.redraw();
        return;
      }
    }
    const p = this.press;
    if (p && !p.panning && p.touch && !this.wantsPoint && !this.windowStart && dist(p.at, at) > 10) {
      const ask = this.cad.ask;
      // Palec poza komendą przesuwa kartkę, przy wyborze obiektów rozciąga okno.
      if (ask?.kind === 'select') this.windowStart = this.view.toWorld(p.at);
      else if (!this.startGrip(p.at)) p.panning = true;
      p.opened = true;
    }
    if (p?.panning) {
      if (this.adjust && p.button === 0) this.panLive(at.x - p.at.x, at.y - p.at.y);
      else this.view.pan(at.x - p.at.x, at.y - p.at.y);
      p.at = at;
      this.track(at);
      this.redraw();
      return;
    }
    if (this.grip && p && dist(p.at, at) > 4) this.grip.moved = true;
    this.track(at);
  }

  private up(e: PointerEvent): void {
    const at = this.at(e);
    if (e.pointerType === 'touch') {
      this.touches.delete(e.pointerId);
      if (this.pinch) { if (!this.touches.size) this.pinch = null; return; }
    }
    const p = this.press;
    this.press = null;
    if (!p || p.panning || p.button !== 0) return;
    this.track(at);
    if (this.grip) {
      // Przeciągnięcie kończy się puszczeniem, a kliknięcie w uchwyt czeka na drugie kliknięcie.
      if (this.grip.moved) this.dropGrip(); else this.grip.moved = true;
      return;
    }
    if (this.windowStart) {
      if (p.opened && dist(p.at, at) < 6) { this.refresh(); return; }
      this.closeWindow(e.shiftKey);
      return;
    }
    if (p.touch && !p.opened) this.pressPrimary(at, false);
  }

  private dropGrip(): void {
    const { entity, grip } = this.grip!;
    const to = this.cursor;
    this.grip = null;
    if (dist(to, grip.p) > 0) this.doc.transact('Edycja uchwytem', (tx) => tx.replace(grip.move(to)));
    this.sel.add([entity.id]);
    this.refresh();
  }

  private closeWindow(remove: boolean): void {
    const [a, b] = [this.windowStart!, this.view.toWorld(this.screen!)];
    this.windowStart = null;
    const box = { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) };
    const ids = pickBox(this.doc, box, b.x >= a.x ? 'window' : 'crossing').filter((e) => this.doc.isEditable(e)).map((e) => e.id);
    if (remove) this.sel.remove(ids); else if (ids.length) this.sel.add(ids);
    this.refresh();
  }

  /** Esc na płótnie: przerywa uchwyt i okno. Zwraca true, gdy było co przerwać. */
  escape(): boolean {
    if (this.adjust) return this.endAdjust(false);
    const busy = !!this.grip || !!this.windowStart;
    this.grip = null;
    this.windowStart = null;
    this.refresh();
    return busy;
  }

  /** Po zmianie pytania komendy trzeba przeliczyć przyciąganie w tym samym miejscu. */
  retrack(): void { if (this.screen) this.track(this.screen); else this.refresh(); }

  zoom(k: number): void { this.view.zoomAt({ x: this.view.width / 2, y: this.view.height / 2 }, k); this.redraw(); }

  private pinchState(): { d: number; c: Vec } | null {
    const [a, b] = [...this.touches.values()];
    return a && b ? { d: dist(a, b), c: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } } : null;
  }

  private grips(): { entity: Entity; grip: Grip }[] {
    if (this.sel.size > MAX_GRIP_OBJECTS || this.cad.active) return [];
    return this.sel.entities.flatMap((entity) => gripsOf(entity, entity.type === 'viewport' ? viewportFactor(entity, this.doc.modelSettings) : 1, this.doc.settings, this.doc).map((grip) => ({ entity, grip })));
  }

  // ── Warstwa podglądu ──────────────────────────────────────────────────────

  private paintOverlay(): void {
    const { g, view, colors: c } = this;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, view.width, view.height);
    const look = { fg: c.fg, bg: c.bg };
    if (!this.renderer) {
      this.paintSheet();
      const seen = this.doc.search(view.box());
      const images = this.images;
      g.globalAlpha = 0.28;
      drawOnCanvas(g, view, this.doc, seen.filter((e) => !this.doc.inScope(e)), { ...look, weights: this.modes.weights, images });
      g.globalAlpha = 1;
      drawOnCanvas(g, view, this.doc, seen.filter((e) => this.doc.inScope(e)), { ...look, weights: this.modes.weights, images });
      if (this.sel.size) drawOnCanvas(g, view, this.doc, this.sel.entities, { ...look, color: c.select, width: 2 });
    }
    const asEntities = (list: readonly Draft[]) => list.map((d, i) => ({ layer: this.doc.settings.currentLayer, color: null, linetype: null, weight: null, ...d, id: -1 - i }) as Entity);

    if (this.hover && !this.sel.ids.has(this.hover.id)) {
      g.globalAlpha = 0.45;
      drawOnCanvas(g, view, this.doc, this.light([this.hover]), { ...look, color: c.select, width: 3 });
      g.globalAlpha = 1;
    }
    const ask = this.cad.ask;
    if (this.screen && ask?.kind === 'pick' && ask.hint && this.hover) {
      try { drawOnCanvas(g, view, this.doc, asEntities(ask.hint(this.hover, view.toWorld(this.screen))), { ...look, color: c.snap, width: 3 }); } catch { /* podpowiedź jest opcjonalna */ }
    }
    if (ask?.show) drawOnCanvas(g, view, this.doc, this.light(asEntities(ask.show)), { ...look, color: c.select, width: 1.5 });
    if (this.grip) drawOnCanvas(g, view, this.doc, this.light([this.grip.grip.move(this.cursor), ...(this.grip.grip.preview?.(this.cursor) ?? []).map((d) => ({ layer: '0', color: null, linetype: null, weight: null, ...d, id: -1 }) as Entity)]), { ...look, color: c.select, width: 1.5 });
    else if (this.screen && this.wantsPoint) drawOnCanvas(g, view, this.doc, this.light(asEntities(this.cad.preview(this.cursor))), { ...look, color: c.select, width: 1.5 });

    for (const { grip } of this.grips()) {
      const p = view.toScreen(grip.p);
      g.fillStyle = c.bg;
      g.strokeStyle = c.select;
      g.lineWidth = 1.5;
      g.beginPath();
      if (grip.shape === 'side') g.arc(p.x, p.y, GRIP_PX - 1, 0, 7); else g.rect(p.x - GRIP_PX + 0.5, p.y - GRIP_PX + 0.5, 2 * GRIP_PX - 1, 2 * GRIP_PX - 1);
      g.fill();
      g.stroke();
    }

    if (this.windowStart && this.screen) {
      const a = view.toScreen(this.windowStart);
      const b = this.screen;
      const cross = b.x < a.x;
      g.fillStyle = g.strokeStyle = c.select;
      g.globalAlpha = 0.1;
      g.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
      g.globalAlpha = 1;
      g.lineWidth = 1;
      g.setLineDash(cross ? [5, 4] : []);
      g.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
      g.setLineDash([]);
    }

    const { session } = this.doc;
    if (session) {
      // Punkt bazowy bloku: w tym miejscu trzyma go każde wstawienie.
      const base = view.toScreen(apply(session.matrix, this.doc.blocks.get(session.block)!.base));
      paintMarker(g, 'nod', base, c.snap);
    }

    if (this.adjust) {
      const r = viewportRect(this.adjust.live);
      const [a, b] = [view.toScreen({ x: r.minX, y: r.maxY }), view.toScreen({ x: r.maxX, y: r.minY })];
      // Reszta kartki przygasa, żeby było widać, które okno się ustawia.
      g.fillStyle = c.desk;
      g.globalAlpha = 0.55;
      g.beginPath();
      g.rect(0, 0, view.width, view.height);
      g.rect(a.x, a.y, b.x - a.x, b.y - a.y);
      g.fill('evenodd');
      g.globalAlpha = 1;
      g.strokeStyle = c.snap;
      g.lineWidth = 2;
      g.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
    }

    this.paintCursor();
  }

  /** Kartka i rzuty na zwykłym płótnie, gdy nie ma WebGL2. */
  private paintSheet(): void {
    const sheet = this.sheet();
    if (!sheet) return;
    const { g, view, colors: c } = this;
    const at = (x: number, y: number) => view.toScreen({ x, y });
    const rect = (r: { minX: number; minY: number; maxX: number; maxY: number }): [number, number, number, number] => {
      const [a, b] = [at(r.minX, r.maxY), at(r.maxX, r.minY)];
      return [a.x, a.y, b.x - a.x, b.y - a.y];
    };
    g.fillStyle = c.desk;
    g.fillRect(0, 0, view.width, view.height);
    g.fillStyle = c.bg;
    g.fillRect(...rect({ minX: 0, minY: 0, maxX: sheet.layout.width, maxY: sheet.layout.height }));
    const look = { fg: c.fg, bg: c.bg, weights: this.modes.weights, perMm: view.scale };
    for (const vp of sheet.viewports) {
      const camera = viewportCamera(view, vp, this.doc.modelSettings);
      if (!camera) continue;
      g.save();
      g.beginPath();
      g.rect(...rect(viewportRect(vp)));
      g.clip();
      drawOnCanvas(g, { ...camera, width: view.width, height: view.height }, viewportContext(this.doc, vp), this.doc.search(camera.box(), MODEL), { ...look, images: this.images });
      g.restore();
    }
    drawOnCanvas(g, view, this.doc, sheet.frame, look);
  }

  /** Podgląd pod myszą odświeża się z każdym jej ruchem, więc zamiast tysięcy linii podkładu pokazuje jego obrys. */
  private light(list: readonly Entity[]): Entity[] {
    return list.map((e) => { const pts = heavyOutline(e, this.doc); return pts ? { ...e, type: 'polyline', closed: true, pts } as Entity : e; });
  }

  private paintCursor(): void {
    const { g, view, colors: c } = this;
    const { base } = this;
    if (!this.screen) { this.note.hidden = true; return; }
    const s = this.wantsPoint ? view.toScreen(this.cursor) : this.screen;

    if (this.guide !== null && base) {
      const o = view.toScreen(base);
      const far = view.width + view.height;
      g.strokeStyle = c.snap;
      g.lineWidth = 1;
      g.setLineDash([2, 4]);
      g.beginPath(); g.moveTo(o.x, o.y); g.lineTo(o.x + Math.cos(this.guide) * far, o.y - Math.sin(this.guide) * far); g.stroke();
      g.setLineDash([]);
    }
    if (this.snap) paintMarker(g, this.snap.kind, s, c.snap);

    if (!this.hand && !this.adjust && !this.press?.panning && (!this.touch || this.wantsPoint)) {
      const arm = this.wantsPoint ? 26 : 16;
      const box = this.wantsPoint ? 0 : 4;
      g.strokeStyle = c.fg;
      g.lineWidth = 1;
      g.beginPath();
      const [x, y] = [Math.round(s.x) + 0.5, Math.round(s.y) + 0.5];
      g.moveTo(x - arm, y); g.lineTo(x - box, y); g.moveTo(x + box, y); g.lineTo(x + arm, y);
      g.moveTo(x, y - arm); g.lineTo(x, y - box); g.moveTo(x, y + box); g.lineTo(x, y + arm);
      if (box) g.rect(x - box, y - box, 2 * box, 2 * box);
      g.stroke();
    }

    const parts: string[] = [];
    if (this.snap) parts.push(SNAPS.find((k) => k.kind === this.snap!.kind)!.label);
    if (base && this.wantsPoint) {
      const d = sub(this.cursor, base);
      const ask = this.cad.ask;
      const n = (x: number) => formatNumber(x, 2);
      if (ask?.kind === 'point' && ask.box) parts.push(`${n(Math.abs(d.x))} × ${n(Math.abs(d.y))}`);
      else parts.push(`${n(dist(this.cursor, base))} < ${n(normAngle(angleOf(d)) / DEG)}°`);
    }
    this.note.hidden = !parts.length;
    if (parts.length) {
      this.note.textContent = parts.join('  ');
      const w = this.note.offsetWidth;
      // Dymek przy prawej i dolnej krawędzi przeskakuje na drugą stronę kursora; pod palcem idzie nad niego.
      const x = s.x + 18 + w > view.width ? s.x - 18 - w : s.x + 18;
      const y = this.touch ? s.y - 64 : s.y + 44 > view.height ? s.y - 38 : s.y + 18;
      this.note.style.transform = `translate(${Math.round(Math.max(2, x))}px, ${Math.round(Math.max(2, y))}px)`;
    }
  }
}

function paintMarker(g: CanvasRenderingContext2D, kind: SnapKind, p: Vec, color: string): void {
  const r = 6;
  const { x, y } = p;
  g.strokeStyle = color;
  g.lineWidth = 2;
  g.beginPath();
  switch (kind) {
    case 'end': g.rect(x - r, y - r, 2 * r, 2 * r); break;
    case 'mid': g.moveTo(x, y - r); g.lineTo(x + r, y + r - 1); g.lineTo(x - r, y + r - 1); g.closePath(); break;
    case 'cen': g.arc(x, y, r, 0, 7); break;
    case 'int': g.moveTo(x - r, y - r); g.lineTo(x + r, y + r); g.moveTo(x + r, y - r); g.lineTo(x - r, y + r); break;
    case 'qua': g.moveTo(x, y - r - 1); g.lineTo(x + r + 1, y); g.lineTo(x, y + r + 1); g.lineTo(x - r - 1, y); g.closePath(); break;
    case 'per': g.moveTo(x - r, y - r); g.lineTo(x - r, y + r); g.lineTo(x + r, y + r); g.moveTo(x - r, y); g.lineTo(x, y); g.lineTo(x, y + r); break;
    case 'tan': g.arc(x, y + 1, r - 1, 0, 7); g.moveTo(x - r - 1, y - r + 1); g.lineTo(x + r + 1, y - r + 1); break;
    case 'nod': g.arc(x, y, r, 0, 7); g.moveTo(x - 4, y - 4); g.lineTo(x + 4, y + 4); g.moveTo(x + 4, y - 4); g.lineTo(x - 4, y + 4); break;
    case 'nea': g.moveTo(x - r, y - r); g.lineTo(x + r, y - r); g.lineTo(x - r, y + r); g.lineTo(x + r, y + r); g.closePath(); break;
  }
  g.stroke();
}
