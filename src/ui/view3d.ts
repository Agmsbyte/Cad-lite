import type { Drawing } from '../document/document';
import type { Box3 } from '../document/solid';
import { type PlacedSolid, placedSolids, spaceBox } from '../document/space';
import type { Draft, Entity, EntityId, SolidEnt } from '../document/types';
import { type Vec3, apply3 } from '../geometry/mat3d';
import { type Vec, dist } from '../geometry/vec';
import { formatNumber } from '../document/dimension';
import { faceRim, faceTriangles } from '../document/faces';
import { Camera, type EdgeHit, type Look, hitEdge, hitFace, hitSolid, onPlane, riseAt } from '../interaction/camera';
import type { CommandManager, Selection } from '../interaction/command';
import { pickAt } from '../interaction/pick';
import { PICK_PX, SNAPS, type SnapHit, constrain, findSnap, toGrid } from '../interaction/snap';
import { type Sink, display } from '../render/display';
import type { Theme } from '../render/renderer';
import { MAX_FLAT, Scene3D } from '../render/scene3d';
import type { Modes } from './canvas';
import { $, h } from './dom';

const LOOKS: [Look, string][] = [['iso', 'Izometria'], ['top', 'Góra'], ['front', 'Przód'], ['right', 'Bok']];
const EMPTY: Box3 = { minX: 0, minY: 0, minZ: 0, maxX: 100, maxY: 100, maxZ: 0 };
/** Powyżej tylu trójkątów podświetlanie pod kursorem opóźniałoby ruch myszy. */
const MAX_HOVER = 400000;

/** Widok 3D modelu. Zastępuje płótno 2D, ale korzysta z tych samych komend, zaznaczenia i rysunku. */
export class SpaceView {
  readonly cam = new Camera();
  visible = false;
  hand = false;
  cursor: Vec = { x: 0, y: 0 };
  onCursor: (p: Vec) => void = () => {};
  private readonly root = $('space');
  private readonly glCanvas = $<HTMLCanvasElement>('gl3d');
  private readonly top = $<HTMLCanvasElement>('over3d');
  private readonly g = this.top.getContext('2d')!;
  private scene: Scene3D | null = null;
  private solids: PlacedSolid[] = [];
  private box: Box3 = EMPTY;
  private triangles = 0;
  private stale = true;
  private themed: Theme | null = null;
  private frame = 0;
  private dpr = 1;
  private entered = false;

  private screen: Vec | null = null;
  private snap: SnapHit | null = null;
  private rise: number | null = null;
  private hover: EntityId | null = null;
  private edge: EdgeHit | null = null;
  private face: EdgeHit | null = null;
  private press: { at: Vec; last: Vec; mode: 'orbit' | 'pan'; button: number; moved: boolean } | null = null;
  private readonly touches = new Map<number, Vec>();
  private pinch: { d: number; c: Vec } | null = null;

  constructor(
    private readonly doc: Drawing, private readonly sel: Selection, private readonly cad: CommandManager,
    private readonly modes: Modes, private readonly theme: () => Theme & { snap: string }, private readonly say: (m: string) => void,
  ) {
    doc.onChange(() => { this.stale = true; this.hover = null; this.refresh(); });
    sel.onChange(() => this.refresh());
    new ResizeObserver(() => this.resize()).observe(this.root.parentElement!);
    this.bind();
  }

  /** Włącza widok. Zwraca false, gdy przeglądarka nie ma WebGL2. */
  open(): boolean {
    if (this.visible) return true;
    try { this.scene ??= new Scene3D(this.glCanvas); } catch { this.say('Widok 3D wymaga WebGL2, którego ta przeglądarka nie udostępnia'); return false; }
    this.visible = true;
    this.root.hidden = false;
    this.stale = true;
    this.buildBar();
    this.resize();
    this.sync();
    if (!this.entered) { this.entered = true; this.cam.look('iso'); this.fit(); }
    if (this.doc.entities.size > MAX_FLAT) this.say('Rysunek jest bardzo duży, więc w 3D widać tylko bryły');
    this.refresh();
    return true;
  }

  close(): void {
    this.visible = false;
    this.root.hidden = true;
    $('space-bar').hidden = true;
    this.screen = null;
  }

  /** Po wczytaniu innego rysunku widok zaczyna od nowa. */
  reset(): void { this.entered = false; if (this.visible) { this.sync(); this.entered = true; this.cam.look('iso'); this.fit(); } }

  private get barBelow(): boolean { return matchMedia('(max-width: 640px)').matches; }

  fit(): void {
    this.sync();
    const bar = $('space-bar');
    // Na telefonie pasek jest na dole, więc obraz przesuwa się w górę.
    const room = bar.offsetHeight + 16;
    this.cam.fit(this.box, room);
    if (this.barBelow) this.cam.pan(0, -room);
    this.refresh();
  }
  zoom(k: number): void { this.cam.zoomAt({ x: this.cam.width / 2, y: this.cam.height / 2 }, k); this.refresh(); }
  look(name: Look): void { this.cam.look(name); this.fit(); }
  /** Po zmianie pytania komendy to samo położenie myszy znaczy co innego. */
  retrack(): void { if (this.visible) { if (this.screen) this.track(this.screen); else this.refresh(); } }

  refresh(): void { if (this.visible) this.frame ||= requestAnimationFrame(() => this.paint()); }

  private buildBar(): void {
    const bar = $('space-bar');
    bar.hidden = false;
    if (bar.childElementCount) return;
    bar.append(
      h('div', {}, h('b', {}, 'Widok 3D'), ' ', h('span', {}, matchMedia('(pointer: coarse)').matches ? 'Obróć palcem' : 'Przeciągnij, aby obrócić')),
      ...LOOKS.map(([k, name]) => h('button', { type: 'button', class: 'btn', onclick: () => this.look(k) }, name)),
      h('button', { type: 'button', class: 'btn', title: 'Nowy arkusz z rzutami brył', onclick: () => this.cad.run('VIEWBASE') }, 'Rzuty'),
      h('button', { type: 'button', class: 'btn main', onclick: () => this.cad.run('3D') }, 'Wróć do 2D'));
  }

  private resize(): void {
    if (!this.visible) return;
    const r = this.root.parentElement!.getBoundingClientRect();
    if (!r.width || !r.height) return;
    this.dpr = Math.min(3, devicePixelRatio || 1);
    this.cam.width = r.width;
    this.cam.height = r.height;
    for (const c of [this.glCanvas, this.top]) { c.width = Math.round(r.width * this.dpr); c.height = Math.round(r.height * this.dpr); }
    this.refresh();
  }

  /** Przygotowuje scenę po zmianie rysunku. */
  private sync(): void {
    const theme = this.theme();
    if (!this.stale && theme === this.themed) return;
    this.stale = false;
    this.themed = theme;
    this.solids = placedSolids(this.doc, (e) => this.doc.isVisible(e));
    this.triangles = this.solids.reduce((n, s) => n + s.solid.shape.idx.length / 3, 0);
    this.box = spaceBox(this.doc, this.solids) ?? EMPTY;
    this.scene!.setFlat(this.doc, Math.max(this.box.maxX - this.box.minX, this.box.maxY - this.box.minY, 1e-9), theme, new Set());
  }

  // ── Rysowanie ─────────────────────────────────────────────────────────────

  private paint(): void {
    this.frame = 0;
    if (!this.visible) return;
    this.sync();
    const theme = this.theme();
    this.scene!.draw(this.cam, this.dpr, this.solids, this.box, theme, { grid: this.modes.grid, selected: this.sel.ids, hover: this.hover });

    const { g } = this;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, this.cam.width, this.cam.height);
    const flat = (e: Entity | undefined): e is Entity => !!e && e.type !== 'solid';
    if (this.sel.size <= 2000) this.sketch(this.sel.entities.filter(flat), 0, theme.select, 2);
    const hovered = this.hover === null || this.sel.ids.has(this.hover) ? undefined : this.doc.entities.get(this.hover);
    if (flat(hovered)) this.sketch([hovered], 0, theme.select, 3);
    this.paintEdges(theme);
    this.paintFaces(theme);
    if (this.screen) this.paintAsk(theme);
    this.paintAxes();
  }

  /** Krawędzie wybrane do obróbki i ta pod kursorem. */
  private paintEdges(theme: Theme & { snap: string }): void {
    const { ask } = this.cad;
    if (ask?.kind !== 'edge') return;
    const draw = (e: Entity | undefined, i: number, color: string, width: number) => {
      const line = e?.type === 'solid' ? e.shape.edges[i] : undefined;
      if (line && e?.type === 'solid') this.stroke(Array.from({ length: line.length / 3 }, (_, k) => apply3(e.m, line[k * 3]!, line[k * 3 + 1]!, line[k * 3 + 2]!)), color, width);
    };
    for (const c of ask.chosen) draw(this.doc.entities.get(c.id), c.i, theme.select, 4);
    if (this.edge) draw(this.edge.e, this.edge.i, theme.snap, 4);
  }

  /** Ściany wybrane do pochylenia, podstawa i ściana pod kursorem. */
  private paintFaces(theme: Theme & { snap: string }): void {
    const { ask } = this.cad;
    if (ask?.kind !== 'face') return;
    const { g, cam } = this;
    const draw = (e: Entity | undefined, i: number, color: string, alpha: number, width: number) => {
      if (e?.type !== 'solid') return;
      const at = (p: Vec3) => cam.toScreen(apply3(e.m, p.x, p.y, p.z));
      g.fillStyle = color;
      g.globalAlpha = alpha;
      let front = false;
      g.beginPath();
      for (const t of faceTriangles(e.shape, i)) {
        const [a, b, c] = [at(t[0]!), at(t[1]!), at(t[2]!)];
        // Trójkąt odwrócony od patrzącego należy do ściany z tyłu; z niej widać tylko cienki brzeg.
        if ((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) >= 0) continue;
        front = true;
        g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.lineTo(c.x, c.y); g.closePath();
      }
      g.fill();
      g.globalAlpha = 1;
      if (!front) width = 1;
      for (const [a, b] of faceRim(e.shape, i)) this.stroke([apply3(e.m, a.x, a.y, a.z), apply3(e.m, b.x, b.y, b.z)], color, width);
    };
    if (ask.base) draw(this.doc.entities.get(ask.base.id), ask.base.i, theme.fg, 0.25, 2);
    for (const c of ask.chosen) draw(this.doc.entities.get(c.id), c.i, theme.select, 0.35, 2.5);
    if (this.face) draw(this.face.e, this.face.i, theme.snap, 0.3, 3);
  }

  private paintAsk(theme: Theme & { snap: string }): void {
    const { g, cad } = this;
    const { ask } = cad;
    if (ask?.kind === 'number' && ask.rise) {
      if (this.rise === null) return;
      const { at, outline } = ask.rise;
      const list = this.asEntities(outline);
      this.sketch(list, 0, theme.snap, 1.5);
      this.sketch(list, this.rise, theme.snap, 1.5);
      // Pionowe krawędzie przyszłej bryły.
      const feet = outline.flatMap((d): Vec[] => (d.type === 'polyline' && d.pts.length <= 60 ? [...d.pts] : d.type === 'circle' ? [0, 1, 2, 3].map((k) => ({ x: d.c.x + d.r * Math.cos((k * Math.PI) / 2), y: d.c.y + d.r * Math.sin((k * Math.PI) / 2) })) : []));
      for (const f of feet.length ? feet : [at]) this.stroke([{ ...f, z: 0 }, { ...f, z: this.rise }], theme.snap, 1.5);
      this.label(`${formatNumber(this.rise, 3)}`, theme);
      return;
    }
    if (!this.wantsPoint) return;
    this.sketch(this.asEntities(cad.preview(this.cursor)), 0, theme.snap, 1.5);
    const s = this.cam.toScreen({ ...this.cursor, z: 0 });
    g.strokeStyle = this.snap ? theme.snap : theme.fg;
    g.lineWidth = this.snap ? 2 : 1;
    g.beginPath();
    if (this.snap) g.rect(s.x - 6, s.y - 6, 12, 12);
    // Krzyż leży na płaszczyźnie rysunku, więc widać, gdzie trafi punkt.
    const r = 14 / this.cam.scale;
    for (const [dx, dy] of [[r, 0], [0, r]] as const) {
      const [a, b] = [this.cam.toScreen({ x: this.cursor.x - dx, y: this.cursor.y - dy, z: 0 }), this.cam.toScreen({ x: this.cursor.x + dx, y: this.cursor.y + dy, z: 0 })];
      g.moveTo(a.x, a.y); g.lineTo(b.x, b.y);
    }
    g.stroke();
    if (this.snap) this.label(SNAPS.find((x) => x.kind === this.snap!.kind)!.label, theme);
  }

  private label(text: string, theme: Theme): void {
    const { g, screen } = this;
    if (!screen) return;
    g.font = '13px "IBM Plex Mono", ui-monospace, monospace';
    const w = g.measureText(text).width + 12;
    const x = Math.min(screen.x + 14, this.cam.width - w - 4);
    const y = Math.max(screen.y - 30, 4);
    g.fillStyle = theme.fg;
    g.fillRect(x, y, w, 21);
    g.fillStyle = theme.bg;
    g.fillText(text, x + 6, y + 15);
  }

  /** Obiekty płaskie na wysokości z, narysowane na wierzchu. */
  private sketch(list: readonly Entity[], z: number, color: string, width: number): void {
    const sink: Sink = { line: (ax, ay, bx, by) => this.stroke([{ x: ax, y: ay, z }, { x: bx, y: by, z }], color, width), fill: () => {} };
    for (const e of list) display(e, this.doc, { px: 1 / this.cam.scale, flat: true }, sink);
  }

  private stroke(pts: readonly Vec3[], color: string, width: number): void {
    const { g } = this;
    g.strokeStyle = color;
    g.lineWidth = width;
    g.beginPath();
    pts.forEach((p, i) => { const s = this.cam.toScreen(p); if (i) g.lineTo(s.x, s.y); else g.moveTo(s.x, s.y); });
    g.stroke();
  }

  private paintAxes(): void {
    const { g, cam } = this;
    const { right, up } = cam.axes();
    const [ox, oy] = [46, cam.height - 46 - (this.barBelow ? $('space-bar').offsetHeight + 12 : 0)];
    g.font = '600 13px Barlow, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (const [name, k, color] of [['X', 'x', '#c8402f'], ['Y', 'y', '#3d8b40'], ['Z', 'z', '#2f6fc0']] as const) {
      const [x, y] = [right[k], -up[k]];
      g.strokeStyle = g.fillStyle = color;
      g.lineWidth = 2;
      g.beginPath(); g.moveTo(ox, oy); g.lineTo(ox + x * 28, oy + y * 28); g.stroke();
      if (Math.hypot(x, y) > 0.15) g.fillText(name, ox + x * 38, oy + y * 38);
    }
    g.textAlign = 'start';
    g.textBaseline = 'alphabetic';
  }

  private asEntities(list: readonly Draft[]): Entity[] {
    return list.map((d, i) => ({ layer: this.doc.settings.currentLayer, color: null, linetype: null, weight: null, ...d, id: -1 - i }) as Entity);
  }

  // ── Wskazywanie ───────────────────────────────────────────────────────────

  private get wantsPoint(): boolean {
    const { ask } = this.cad;
    return ask?.kind === 'point' || (ask?.kind === 'number' && !!ask.base);
  }

  private track(screen: Vec): void {
    this.screen = screen;
    this.snap = null;
    this.rise = null;
    this.hover = null;
    this.edge = this.face = null;
    const { ask } = this.cad;
    const ray = this.cam.ray(screen);
    const raw = onPlane(ray);
    if (ask?.kind === 'number' && ask.rise) {
      const n = riseAt(this.cam, ask.rise.at, screen);
      // Wartość zaokrąglona do tego, co na ekranie da się odróżnić.
      const step = 10 ** Math.floor(Math.log10(5 / this.cam.scale));
      this.rise = n === null ? null : Math.round(n / step) * step;
    } else if (ask?.kind === 'edge') this.edge = this.pickEdge(screen);
    else if (ask?.kind === 'face') this.face = hitFace(this.cam.ray(screen), this.own, this.solids.map((s) => s.solid));
    else if (this.wantsPoint && raw) {
      const { modes, cam } = this;
      const scale = cam.scale * Math.max(0.3, Math.abs(cam.axes().back.z));
      const base = ask && (ask.kind === 'point' || ask.kind === 'number') ? (ask.base ?? null) : null;
      const free = ask?.kind === 'point' && ask.noSnap;
      // Krawędzie brył leżą na różnych wysokościach; do ich obrysu przyciąga tylko widok z góry.
      const exclude = cam.tilt > 1.56 ? undefined : new Set(this.solids.map((s) => s.solid.id));
      let p = raw;
      if (!free && modes.osnap) this.snap = findSnap(this.doc, raw, scale, { modes: modes.snaps, base, ...(exclude && { exclude }) });
      if (this.snap) p = this.snap.p;
      else {
        if (!free && modes.snapGrid) p = toGrid(p, 10 ** Math.ceil(Math.log10(9 / cam.scale)));
        if (base && !(ask?.kind === 'point' && ask.box) && !free) p = constrain(base, p, scale, { ortho: modes.ortho, polar: modes.polar, step: modes.polarStep }).p;
      }
      this.cursor = p;
      this.onCursor(p);
    } else if (!this.press && this.triangles <= MAX_HOVER) this.hover = this.pick(screen)?.e.id ?? null;
    if (raw && !this.wantsPoint) { this.cursor = raw; this.onCursor(raw); }
    this.refresh();
  }

  /** Najbliższy obiekt pod kursorem: bryła albo linia na płaszczyźnie rysunku, zależnie od tego, co jest z przodu. */
  private pick(screen: Vec): { e: Entity; p: Vec } | null {
    const { ask } = this.cad;
    const accept = ask?.kind === 'pick' ? (ask.accept ?? (() => true)) : (e: Entity) => this.doc.inScope(e);
    const ray = this.cam.ray(screen);
    const owners = new Map(this.solids.map((s) => [s.solid, s.owner]));
    const hit = hitSolid(ray, this.solids.map((s) => s.solid));
    const p = onPlane(ray);
    const scale = this.cam.scale * Math.max(0.3, Math.abs(this.cam.axes().back.z));
    const flat = p && this.doc.entities.size <= MAX_FLAT ? pickAt(this.doc, p, (this.touches.size ? 16 : PICK_PX) / scale, (e) => e.type !== 'solid' && accept(e)) : null;
    const solid = hit ? this.doc.entities.get(owners.get(hit.e)!) : undefined;
    const depth = p ? -ray.o.z / ray.d.z : Infinity;
    if (solid && accept(solid) && (!flat || hit!.t < depth - 2 / this.cam.scale)) return { e: solid, p: { x: hit!.p.x, y: hit!.p.y } };
    return flat ? { e: flat, p: p! } : null;
  }

  /** Tylko bryły rysunku: bryły z bloku nie da się zmienić poza edycją bloku. */
  private get own(): SolidEnt[] { return this.solids.filter((s) => s.owner === s.solid.id && this.doc.isEditable(s.solid)).map((s) => s.solid); }
  private pickEdge(screen: Vec): EdgeHit | null {
    return hitEdge(this.cam, screen, this.own, this.touches.size ? 20 : 10, this.solids.map((s) => s.solid));
  }

  private click(at: Vec, shift: boolean): void {
    this.track(at);
    const { cad, sel } = this;
    const { ask } = cad;
    if (ask?.kind === 'number' && ask.rise) {
      if (this.rise === null) this.say('Z góry nie widać wysokości. Wpisz ją albo obróć widok');
      else if (this.rise !== 0) cad.answer({ t: 'number', n: this.rise });
      return;
    }
    if (ask?.kind === 'edge') { if (this.edge) cad.answer({ t: 'edge', e: this.edge.e, i: this.edge.i }); return; }
    if (ask?.kind === 'face') { if (this.face) cad.answer({ t: 'face', e: this.face.e, i: this.face.i }); return; }
    if (this.wantsPoint) {
      if (!onPlane(this.cam.ray(at))) this.say('Z boku nie da się wskazać punktu na rysunku. Obróć widok albo wpisz współrzędne');
      else cad.click(this.cursor);
      return;
    }
    if (ask && ask.kind !== 'pick' && ask.kind !== 'select') return;
    const hit = this.pick(at);
    if (ask?.kind === 'pick') { if (hit) cad.answer({ t: 'pick', ...hit }); return; }
    if (!hit) { if (!ask && !shift) sel.clear(); return; }
    if (shift || (this.touches.size && sel.ids.has(hit.e.id))) sel.remove([hit.e.id]); else sel.add([hit.e.id]);
  }

  // ── Mysz i dotyk ──────────────────────────────────────────────────────────

  private at(e: MouseEvent): Vec { const r = this.top.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }

  private bind(): void {
    const c = this.top;
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      this.cam.zoomAt(this.at(e), Math.exp(-Math.max(-240, Math.min(240, e.deltaY * unit)) * (e.ctrlKey ? 0.01 : 0.0018)));
      this.track(this.at(e));
    }, { passive: false });
    c.addEventListener('pointerdown', (e) => {
      const at = this.at(e);
      try { c.setPointerCapture(e.pointerId); } catch { /* wskaźnik mógł już zniknąć */ }
      if (e.pointerType === 'touch') {
        this.touches.set(e.pointerId, at);
        if (this.touches.size === 2) { this.press = null; this.pinch = this.pinchState(); this.screen = null; return; }
        if (this.touches.size > 2) return;
      } else c.focus({ preventScroll: true });
      if (e.button === 1) e.preventDefault();
      this.press = { at, last: at, button: e.button, moved: false, mode: e.button === 0 && !e.shiftKey && !this.hand ? 'orbit' : 'pan' };
    });
    c.addEventListener('pointermove', (e) => {
      const at = this.at(e);
      if (e.pointerType === 'touch') {
        if (!this.touches.has(e.pointerId)) return;
        this.touches.set(e.pointerId, at);
        if (this.pinch) {
          const next = this.pinchState();
          if (!next) return;
          this.cam.pan(next.c.x - this.pinch.c.x, next.c.y - this.pinch.c.y);
          this.cam.zoomAt(next.c, next.d / Math.max(1, this.pinch.d));
          this.pinch = next;
          this.refresh();
          return;
        }
      }
      const p = this.press;
      if (!p) { this.track(at); return; }
      if (!p.moved && dist(p.at, at) < (e.pointerType === 'touch' ? 8 : 4)) return;
      p.moved = true;
      const [dx, dy] = [at.x - p.last.x, at.y - p.last.y];
      if (p.mode === 'orbit') this.cam.orbit(dx, dy); else this.cam.pan(dx, dy);
      p.last = at;
      this.hover = this.edge = this.face = null;
      this.refresh();
    });
    c.addEventListener('pointerup', (e) => {
      const at = this.at(e);
      const p = this.press;
      const pinching = !!this.pinch;
      this.press = null;
      if (p && !p.moved && !pinching) {
        // Prawy przycisk bez ruchu zatwierdza jak Enter.
        if (p.button === 2) this.cad.submit('', this.cursor); else if (p.button === 0) this.click(at, e.shiftKey);
      } else if (e.pointerType !== 'touch') this.track(at);
      this.touches.delete(e.pointerId);
      if (!this.touches.size) this.pinch = null;
    });
    c.addEventListener('pointercancel', (e) => { this.touches.delete(e.pointerId); this.press = null; this.pinch = null; });
    c.addEventListener('pointerleave', () => { if (!this.press) { this.screen = null; this.hover = this.edge = this.face = null; this.refresh(); } });
  }

  private pinchState(): { d: number; c: Vec } | null {
    const [a, b] = [...this.touches.values()];
    return a && b ? { d: dist(a, b), c: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } } : null;
  }
}
