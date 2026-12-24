import { type BBox, containsBox, inflate } from '../geometry/bbox';
import { clipSegment } from '../geometry/clip';
import type { ChangeEvent, Drawing } from '../document/document';
import { boundsOf, imageCorners } from '../document/entity';
import { viewportContext, viewportFactor, viewportRect } from '../document/layout';
import { DEFAULT_LAYER, type Entity, type EntityId, type ImageEnt, type Layout, MODEL, type Picture, type Settings, type ViewportEnt } from '../document/types';
import type { Vec } from '../geometry/vec';
import type { View } from '../interaction/view';
import { decodePicture } from './bitmaps';
import { AREA_CONTRAST, faded, legible } from './colors';
import { type DisplayContext, type Sink, type Style, display } from './display';

/** desk i shadow: stół i cień kartki, gdy otwarty jest arkusz. */
export interface Theme { bg: string; desk: string; shadow: string; fg: string; grid: string; gridMajor: string; axis: string; select: string }

const LINE_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 corner;
layout(location=1) in vec4 seg;
layout(location=2) in vec4 color;
layout(location=3) in float weight;
layout(location=4) in float state;
uniform vec2 offset, viewport;
uniform float scale, mm, thin;
uniform vec4 selectColor;
out vec4 vColor;
out vec2 vPos;
out float vLen, vHalf;
void main() {
  if (weight < 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 a = seg.xy * scale + offset, b = seg.zw * scale + offset;
  float w = max(thin, weight * mm);
  vColor = color;
  if (state > 0.5) { vColor = selectColor; w += thin; }
  vec2 d = b - a;
  float l = length(d);
  vec2 dir = l > 0.0 ? d / l : vec2(1.0, 0.0);
  float r = w * 0.5 + 1.0;
  vPos = vec2(corner.x < 0.0 ? -r : l + r, corner.y * r);
  vLen = l; vHalf = w * 0.5;
  vec2 p = a + dir * vPos.x + vec2(-dir.y, dir.x) * vPos.y;
  gl_Position = vec4(p / viewport * 2.0 - 1.0, 0.0, 1.0);
}`;
const LINE_FS = `#version 300 es
precision highp float;
in vec4 vColor; in vec2 vPos; in float vLen, vHalf;
out vec4 o;
void main() {
  float x = vPos.x - clamp(vPos.x, 0.0, vLen);
  float a = clamp(vHalf + 0.5 - length(vec2(x, vPos.y)), 0.0, 1.0) * vColor.a;
  o = vec4(vColor.rgb * a, a);
}`;
const FILL_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 pos;
layout(location=1) in vec4 color;
layout(location=2) in float state;
uniform vec2 offset, viewport;
uniform float scale;
uniform vec4 selectColor;
out vec4 vColor;
void main() {
  vColor = state > 0.5 && color.a > 0.0 ? vec4(selectColor.rgb, color.a * 0.6) : color;
  gl_Position = vec4((pos * scale + offset) / viewport * 2.0 - 1.0, 0.0, 1.0);
}`;
const FILL_FS = `#version 300 es
precision highp float;
in vec4 vColor; out vec4 o;
void main() { o = vec4(vColor.rgb * vColor.a, vColor.a); }`;

/** Obraz to cztery wierzchołki; położenie liczy procesor w podwójnej dokładności. */
const IMAGE_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 corner;
uniform vec2 origin, u, v, viewport;
out vec2 at;
void main() {
  vec2 t = corner * 0.5 + 0.5;
  at = vec2(t.x, 1.0 - t.y);
  gl_Position = vec4((origin + u * t.x + v * t.y) / viewport * 2.0 - 1.0, 0.0, 1.0);
}`;
const IMAGE_FS = `#version 300 es
precision highp float;
uniform sampler2D image;
uniform float alpha;
in vec2 at; out vec4 o;
void main() { o = texture(image, at) * alpha; }`;

type Placed = Pick<ImageEnt, 'picture' | 'p' | 'u' | 'v' | 'fade'> & { dim: boolean };

/** Obrazy w pamięci karty graficznej. Najdawniej widziane zwalniają miejsce nowym. */
class Textures {
  private readonly known = new Map<Picture, { id: WebGLTexture | null; pixels: number; seen: number }>();
  private queue: Promise<void> = Promise.resolve();
  private frame = 0;
  constructor(private readonly gl: WebGL2RenderingContext, private readonly ready: () => void) {}

  get(p: Picture): WebGLTexture | null {
    let t = this.known.get(p);
    if (!t) {
      t = { id: null, pixels: 0, seen: this.frame };
      this.known.set(p, t);
      const mine = t;
      this.queue = this.queue.then(() => this.load(p, mine));
    }
    t.seen = this.frame;
    return t.id;
  }

  private async load(p: Picture, t: { id: WebGLTexture | null; pixels: number }): Promise<void> {
    const { gl } = this;
    const b = this.known.get(p) === t ? await decodePicture(p, Math.min(4096, gl.getParameter(gl.MAX_TEXTURE_SIZE) as number)) : null;
    if (b && this.known.get(p) === t && !gl.isContextLost()) {
      t.id = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t.id);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, b);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      t.pixels = b.width * b.height;
      this.ready();
    }
    b?.close();
  }

  /** Koniec klatki. Obrazy z tej klatki zostają zawsze. */
  trim(budget = 64e6): void {
    let total = 0;
    for (const t of this.known.values()) total += t.pixels;
    const old = [...this.known].filter(([, t]) => t.seen < this.frame).sort((a, b) => a[1].seen - b[1].seen);
    for (const [p, t] of old) {
      if (total <= budget) break;
      total -= t.pixels;
      if (t.id) this.gl.deleteTexture(t.id);
      this.known.delete(p);
    }
    this.frame++;
  }
}

interface Range { l0: number; l1: number; t0: number; t1: number }

/**
 * Zestaw buforów dla wycinka rysunku. Współrzędne są zapisane względem origin,
 * więc float w GPU nie traci dokładności nawet daleko od zera układu.
 */
class Batch implements Sink {
  seg = new Float32Array(4096 * 4);
  color = new Uint32Array(4096);
  weight = new Float32Array(4096);
  state = new Uint8Array(4096);
  lines = 0;
  tri = new Float32Array(1024 * 2);
  triColor = new Uint32Array(1024);
  triState = new Uint8Array(1024);
  verts = 0;
  readonly ranges = new Map<EntityId, Range>();
  /** Obiekty uproszczone lub wygładzone pod konkretne powiększenie. */
  detail = false;
  wasted = 0;
  private dim = false;

  constructor(
    readonly region: BBox, readonly ox: number, readonly oy: number, readonly scale: number,
    /** Region obejmuje cały rysunek. */
    readonly complete: boolean,
    private readonly ink: (c: string, dim: boolean, area?: boolean) => number,
  ) {}

  line(ax: number, ay: number, bx: number, by: number, style: Style): void {
    if (!this.complete) {
      const c = clipSegment(ax, ay, bx, by, this.region);
      if (!c) return;
      [ax, ay, bx, by] = c;
    }
    const i = this.lines++;
    if (i >= this.color.length) this.growLines();
    const k = i * 4;
    this.seg[k] = ax - this.ox; this.seg[k + 1] = ay - this.oy;
    this.seg[k + 2] = bx - this.ox; this.seg[k + 3] = by - this.oy;
    this.color[i] = this.ink(style.color, this.dim);
    this.weight[i] = style.weight;
    this.state[i] = 0;
  }

  fill(coords: number[], indices: number[], style: Style, faint: boolean): void {
    const c = this.ink(style.color, this.dim, true);
    const packed = faint ? ((c & 0xffffff) | (0x50 << 24)) >>> 0 : c;
    while (this.verts + indices.length > this.triColor.length) this.growTris();
    for (const j of indices) {
      const i = this.verts++;
      this.tri[i * 2] = coords[j * 2]! - this.ox;
      this.tri[i * 2 + 1] = coords[j * 2 + 1]! - this.oy;
      this.triColor[i] = packed;
      this.triState[i] = 0;
    }
  }

  private growLines(): void {
    const n = this.color.length * 2;
    this.seg = enlarge(this.seg, n * 4, Float32Array);
    this.color = enlarge(this.color, n, Uint32Array);
    this.weight = enlarge(this.weight, n, Float32Array);
    this.state = enlarge(this.state, n, Uint8Array);
  }

  private growTris(): void {
    const n = this.triColor.length * 2;
    this.tri = enlarge(this.tri, n * 2, Float32Array);
    this.triColor = enlarge(this.triColor, n, Uint32Array);
    this.triState = enlarge(this.triState, n, Uint8Array);
  }

  add(e: Entity, ctx: DisplayContext, box: BBox, dim: boolean, selected: boolean): void {
    const l0 = this.lines;
    const t0 = this.verts;
    const px = 1 / this.scale;
    this.dim = dim;
    this.owner = e.id;
    if (Math.max(box.maxX - box.minX, box.maxY - box.minY) < px * 0.7 && e.type !== 'point') {
      // Mniejsze niż piksel: wystarczy jedna kropka.
      const layer = ctx.layers.get(e.layer) ?? DEFAULT_LAYER;
      if (layer.visible) this.line(box.minX, box.minY, box.maxX, box.maxY, { color: e.color ?? layer.color, weight: 0, print: true });
      this.detail = true;
    } else if (display(e, ctx, { px }, this)) this.detail = true;
    const r = { l0, l1: this.lines, t0, t1: this.verts };
    this.ranges.set(e.id, r);
    if (selected) this.mark(r, 1);
  }

  mark(r: Range, state: number): void {
    this.state.fill(state, r.l0, r.l1);
    this.triState.fill(state, r.t0, r.t1);
  }

  /** Obrazy według obiektu, który je niesie: samego obrazu albo wstawienia bloku. */
  readonly images = new Map<EntityId, Placed[]>();
  private owner: EntityId = 0;
  image(e: Omit<Placed, 'dim'>): void {
    const list = this.images.get(this.owner);
    const placed = { ...e, dim: this.dim };
    if (list) list.push(placed); else this.images.set(this.owner, [placed]);
  }

  hide(id: EntityId): Range | null {
    this.images.delete(id);
    const r = this.ranges.get(id);
    if (!r) return null;
    this.weight.fill(-1, r.l0, r.l1);
    this.triColor.fill(0, r.t0, r.t1);
    this.wasted += r.l1 - r.l0 + r.t1 - r.t0;
    this.ranges.delete(id);
    return r;
  }
}

type Typed = Float32Array | Uint32Array | Uint8Array;
function enlarge<T extends Typed>(old: T, n: number, C: new (n: number) => T): T {
  const out = new C(n);
  out.set(old as never);
  return out;
}

/** Kamera: środek i skala w układzie rysowanej przestrzeni oraz widoczny prostokąt. */
export interface Camera { readonly center: Vec; readonly scale: number; box(): BBox }

/** Co i jak rysuje scena. Zmiana key oznacza, że bufory trzeba zbudować od nowa. */
interface Source { space: number; ctx: DisplayContext; key: string; extra: readonly Entity[] }

interface Job { batch: Batch; source: Iterator<Entity>; changed: Set<EntityId> }

const LINE_BUFFERS = ['seg', 'color', 'weight', 'state'] as const;
const FILL_BUFFERS = ['tri', 'triColor', 'triState'] as const;
type BufferName = (typeof LINE_BUFFERS)[number] | (typeof FILL_BUFFERS)[number];
const WIDTH: Record<BufferName, number> = { seg: 4, color: 1, weight: 1, state: 1, tri: 2, triColor: 1, triState: 1 };

/** Jedna przestrzeń w buforach GPU: aktywna zakładka albo model widziany przez rzut. */
class Scene {
  private batch: Batch | null = null;
  private job: Job | null = null;
  private stale = true;
  private capacity = { lines: 0, verts: 0 };
  private readonly buffers: Record<BufferName, WebGLBuffer>;
  private readonly vaoLine: WebGLVertexArrayObject;
  private readonly vaoFill: WebGLVertexArrayObject;
  private source: Source | null = null;
  selection: ReadonlySet<EntityId> = new Set();
  buildMs = 0;

  constructor(
    private readonly gl: WebGL2RenderingContext, corner: WebGLBuffer, private readonly doc: Drawing,
    private readonly ink: (c: string, dim: boolean, area?: boolean) => number,
    /** Zapas wokół widoku, jako część jego rozmiaru. */
    private readonly margin: number,
  ) {
    this.buffers = Object.fromEntries([...LINE_BUFFERS, ...FILL_BUFFERS].map((n) => [n, gl.createBuffer()])) as typeof this.buffers;
    const b = this.buffers;
    this.vaoLine = lineArray(gl, corner, b.seg, b.color, b.weight, b.state);
    this.vaoFill = gl.createVertexArray()!;
    gl.bindVertexArray(this.vaoFill);
    attribute(gl, b.tri, 0, 2, gl.FLOAT, false, 0);
    attribute(gl, b.triColor, 1, 4, gl.UNSIGNED_BYTE, true, 0);
    attribute(gl, b.triState, 2, 1, gl.UNSIGNED_BYTE, false, 0);
    gl.bindVertexArray(null);
  }

  dispose(): void {
    for (const b of Object.values(this.buffers)) this.gl.deleteBuffer(b);
    this.gl.deleteVertexArray(this.vaoLine);
    this.gl.deleteVertexArray(this.vaoFill);
  }

  invalidate(): void { this.stale = true; this.job = null; }
  /** Zapomina też stary obraz: po zmianie zakładki nie może mignąć poprzednia. */
  reset(): void { this.invalidate(); this.batch = null; }

  get segments(): number { return this.batch?.lines ?? 0; }
  get triangles(): number { return (this.batch?.verts ?? 0) / 3; }

  private put(b: Batch, e: Entity): void {
    const s = this.source!;
    const box = e.id > 0 ? this.doc.boxOf(e.id, s.space) : boundsOf(e, s.ctx);
    if (box) b.add(e, s.ctx, box, e.id > 0 && !this.doc.inScope(e), this.selection.has(e.id));
  }

  /** Podmiana pojedynczych obiektów bez budowania buforów od nowa. */
  patch(ids: ReadonlySet<EntityId>): void {
    if (this.job) for (const id of ids) this.job.changed.add(id);
    if (this.batch && !this.stale) this.apply(ids);
  }

  private apply(ids: ReadonlySet<EntityId>): void {
    const b = this.batch!;
    const l0 = b.lines;
    const t0 = b.verts;
    const touched: Range[] = [];
    const entities = this.doc.entitiesOf(this.source!.space);
    for (const id of ids) {
      const r = b.hide(id);
      if (r) touched.push(r);
      const e = entities.get(id);
      if (e) this.put(b, e);
    }
    touched.push({ l0, l1: b.lines, t0, t1: b.verts });
    if (b.wasted > 20000 && b.wasted > (b.lines + b.verts) * 0.4) this.stale = true;
    this.sync(touched, [...LINE_BUFFERS, ...FILL_BUFFERS]);
  }

  select(ids: ReadonlySet<EntityId>): void {
    const b = this.batch;
    if (b) {
      const touched: Range[] = [];
      const flip = (id: EntityId, s: number) => { const r = b.ranges.get(id); if (r) { b.mark(r, s); touched.push(r); } };
      for (const id of this.selection) if (!ids.has(id)) flip(id, 0);
      for (const id of ids) if (!this.selection.has(id)) flip(id, 1);
      this.sync(touched, ['state', 'triState']);
    }
    this.selection = new Set(ids);
  }

  private sync(ranges: readonly Range[], what: readonly BufferName[]): void {
    const b = this.batch!;
    if (ranges.length > 300 || b.lines > this.capacity.lines || b.verts > this.capacity.verts) { this.upload(); return; }
    const { gl } = this;
    for (const name of what) {
      const data = b[name];
      const k = WIDTH[name];
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers[name]);
      for (const r of ranges) {
        const [from, to] = name.startsWith('tri') ? [r.t0, r.t1] : [r.l0, r.l1];
        if (to > from) gl.bufferSubData(gl.ARRAY_BUFFER, from * k * data.BYTES_PER_ELEMENT, data, from * k, (to - from) * k);
      }
    }
  }

  private upload(): void {
    const { gl } = this;
    const b = this.batch!;
    for (const name of [...LINE_BUFFERS, ...FILL_BUFFERS]) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers[name]);
      gl.bufferData(gl.ARRAY_BUFFER, b[name], gl.DYNAMIC_DRAW);
    }
    this.capacity = { lines: b.color.length, verts: b.triColor.length };
  }

  /** Czy te bufory wystarczą dla tego widoku? */
  private fits(b: Batch, view: Camera): boolean {
    if (!b.complete && !containsBox(b.region, view.box())) return false;
    const ratio = view.scale / b.scale;
    if (b.detail && (ratio > 2.2 || ratio < 0.4)) return false;
    // Dokładność float: 2^-24 rozmiaru regionu nie może być widoczna.
    return (b.region.maxX - b.region.minX) * view.scale * 6e-8 < 0.2;
  }

  private start(view: Camera): void {
    const { space, extra } = this.source!;
    const box = view.box();
    const region = inflate(box, Math.max(box.maxX - box.minX, box.maxY - box.minY) * this.margin);
    const ext = this.doc.extents(space);
    const complete = !ext || containsBox(region, ext);
    const batch = new Batch(region, (box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2, view.scale, complete, this.ink);
    const own = complete ? this.doc.entitiesOf(space).values() : this.doc.search(region, space).values();
    this.job = { batch, source: chain(own, extra), changed: new Set() };
    this.buildMs = 0;
  }

  /**
   * Przygotowuje bufory porcjami, żeby duży rysunek nie zatrzymywał przesuwania widoku.
   * Zwraca true, gdy budowa jeszcze trwa.
   */
  prepare(source: Source, view: Camera, budget: number): boolean {
    if (this.source?.key !== source.key || this.source.space !== source.space) this.invalidate();
    this.source = source;
    if (this.job ? !this.fits(this.job.batch, view) : this.stale || !this.batch || !this.fits(this.batch, view)) this.start(view);
    const { job } = this;
    if (!job) return false;
    const t = performance.now();
    for (let n = 0; ; n++) {
      if ((n & 63) === 63 && performance.now() - t > budget) { this.buildMs += performance.now() - t; return true; }
      const next = job.source.next();
      if (next.done) break;
      this.put(job.batch, next.value);
    }
    this.batch = job.batch;
    this.job = null;
    this.stale = false;
    if (job.changed.size) this.apply(job.changed);
    this.upload();
    this.buildMs += performance.now() - t;
    return false;
  }

  /** uniforms ustawia wspólne parametry programu dla przesunięcia i skali tej sceny. */
  draw(view: Camera, w: number, h: number, dpr: number, uniforms: (kind: 'line' | 'fill', ox: number, oy: number, scale: number) => void, picture: (e: Placed, view: Camera) => void): void {
    const b = this.batch;
    if (!b) return;
    const { gl } = this;
    // Kolejność zależy od numeru obiektu, tak samo jak na wydruku.
    for (const id of [...b.images.keys()].sort((x, y) => x - y)) for (const e of b.images.get(id)!) picture(e, view);
    const s = view.scale * dpr;
    const ox = w / 2 + (b.ox - view.center.x) * s;
    const oy = h / 2 + (b.oy - view.center.y) * s;
    if (b.verts) {
      uniforms('fill', ox, oy, s);
      gl.bindVertexArray(this.vaoFill);
      gl.drawArrays(gl.TRIANGLES, 0, b.verts);
    }
    if (b.lines) {
      uniforms('line', ox, oy, s);
      gl.bindVertexArray(this.vaoLine);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, b.lines);
    }
    gl.bindVertexArray(null);
  }
}

function* chain<T>(a: Iterable<T>, b: Iterable<T>): Generator<T> { yield* a; yield* b; }

/** Kartka na ekranie: rozmiar w mm, ramka i rzuty. */
export interface SheetView { layout: Layout; frame: readonly Entity[]; viewports: readonly ViewportEnt[] }

/** Kamera modelu widzianego przez rzut; null, gdy okno jest poza ekranem. */
export function viewportCamera(view: Camera, vp: ViewportEnt, model: Settings): Camera | null {
  const k = viewportFactor(vp, model);
  const r = viewportRect(vp);
  const s = view.box();
  const seen = { minX: Math.max(r.minX, s.minX), minY: Math.max(r.minY, s.minY), maxX: Math.min(r.maxX, s.maxX), maxY: Math.min(r.maxY, s.maxY) };
  if (seen.minX >= seen.maxX || seen.minY >= seen.maxY) return null;
  const x = (n: number) => vp.center.x + (n - vp.p.x) / k;
  const y = (n: number) => vp.center.y + (n - vp.p.y) / k;
  const box = { minX: x(seen.minX), minY: y(seen.minY), maxX: x(seen.maxX), maxY: y(seen.maxY) };
  return { center: { x: x(view.center.x), y: y(view.center.y) }, scale: view.scale * k, box: () => box };
}

export class Renderer {
  private gl!: WebGL2RenderingContext;
  private lineProg!: Program;
  private fillProg!: Program;
  private imageProg!: Program;
  private imageArray!: WebGLVertexArrayObject;
  private textures!: Textures;
  private corner!: WebGLBuffer;
  private grid!: { seg: WebGLBuffer; color: WebGLBuffer; weight: WebGLBuffer; state: WebGLBuffer; vao: WebGLVertexArrayObject };
  private main!: Scene;
  private readonly windows = new Map<EntityId, Scene>();
  private palette = new Map<string, number>();
  private inks = [0, 1, 2, 3].map(() => new Map<string, number>());
  private theme!: Theme;
  /** Grubości linii w skali papieru; wyłączone = wszystkie włosowe. */
  showWeights = true;
  showGrid = true;
  /** Czy bufory są jeszcze w budowie. */
  building = false;

  constructor(private readonly canvas: HTMLCanvasElement, private readonly doc: Drawing, theme: Theme, private readonly requestFrame: () => void) {
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, preserveDrawingBuffer: false });
    if (!gl) throw new Error('webgl2');
    this.gl = gl;
    this.theme = theme;
    this.init();
    canvas.addEventListener('webglcontextlost', (e) => e.preventDefault());
    canvas.addEventListener('webglcontextrestored', () => { this.windows.clear(); this.init(); requestFrame(); });
    doc.onChange((e) => this.changed(e));
    doc.onActivate(() => { this.main.reset(); this.dropWindows(new Set()); });
  }

  get stats(): { segments: number; triangles: number; buildMs: number } {
    const all = [this.main, ...this.windows.values()];
    const sum = (f: (s: Scene) => number) => all.reduce((n, s) => n + f(s), 0);
    return { segments: sum((s) => s.segments), triangles: sum((s) => s.triangles), buildMs: sum((s) => s.buildMs) };
  }

  setTheme(theme: Theme): void {
    this.theme = theme;
    this.inks.forEach((m) => m.clear());
    this.main.invalidate();
    for (const s of this.windows.values()) s.invalidate();
  }

  /** Kolor obiektu dopasowany do tła; dim = wyblakły, poza edytowanym blokiem. */
  private ink = (c: string, dim: boolean, area = false): number => {
    const cache = this.inks[(dim ? 1 : 0) + (area ? 2 : 0)]!;
    let n = cache.get(c);
    if (n === undefined) {
      const shown = legible(c, this.theme.bg, this.theme.fg, area ? AREA_CONTRAST : undefined);
      cache.set(c, (n = this.rgba(dim ? faded(shown, this.theme.bg) : shown)));
    }
    return n;
  };

  private rgba = (c: string): number => {
    let n = this.palette.get(c);
    if (n === undefined) {
      const x = Number.parseInt(c.slice(1, 7), 16);
      n = ((255 << 24) | ((x & 255) << 16) | (x & 0xff00) | (x >> 16)) >>> 0;
      this.palette.set(c, n);
    }
    return n;
  };

  private init(): void {
    const { gl } = this;
    this.lineProg = program(gl, LINE_VS, LINE_FS);
    this.fillProg = program(gl, FILL_VS, FILL_FS);
    this.imageProg = program(gl, IMAGE_VS, IMAGE_FS);
    this.textures = new Textures(gl, this.requestFrame);
    this.corner = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corner);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    this.imageArray = gl.createVertexArray()!;
    gl.bindVertexArray(this.imageArray);
    attribute(gl, this.corner, 0, 2, gl.FLOAT, false, 0);
    gl.bindVertexArray(null);
    const [seg, color, weight, state] = [0, 1, 2, 3].map(() => gl.createBuffer()) as [WebGLBuffer, WebGLBuffer, WebGLBuffer, WebGLBuffer];
    this.grid = { seg, color, weight, state, vao: lineArray(gl, this.corner, seg, color, weight, state) };
    this.main = new Scene(gl, this.corner, this.doc, this.ink, 1);
  }

  private changed(e: ChangeEvent): void {
    if (!e.ids) this.main.invalidate();
    else if (e.space === this.doc.active) this.main.patch(e.ids);
    if (!e.ids || e.space === MODEL) for (const s of this.windows.values()) s.invalidate();
    this.requestFrame();
  }

  setSelection(ids: ReadonlySet<EntityId>): void { this.main.select(ids); this.requestFrame(); }

  private dropWindows(keep: ReadonlySet<EntityId>): void {
    for (const [id, s] of this.windows) if (!keep.has(id)) { s.dispose(); this.windows.delete(id); }
  }

  /** Rysuje klatkę. Zwraca true, gdy bufory są jeszcze w budowie i potrzebna jest następna. */
  draw(view: View, dpr: number, sheet: SheetView | null = null): boolean {
    const { gl, doc, theme } = this;
    const w = this.canvas.width;
    const h = this.canvas.height;
    this.perMm = sheet ? view.scale : 3.78;
    const key = sheet ? JSON.stringify(sheet.frame) : '';
    let pending = this.main.prepare({ space: doc.active, ctx: doc.contextOf(doc.active), key, extra: sheet?.frame ?? [] }, view, 14);

    gl.viewport(0, 0, w, h);
    gl.disable(gl.SCISSOR_TEST);
    this.clear(sheet ? theme.desk : theme.bg);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    if (sheet) {
      const page = { minX: 0, minY: 0, maxX: sheet.layout.width, maxY: sheet.layout.height };
      const shadow = 5 * dpr;
      if (this.scissor(page, view, dpr, shadow, -shadow)) this.clear(theme.shadow);
      if (this.scissor(page, view, dpr)) this.clear(theme.bg);
      if (this.showGrid) this.drawGrid(view, dpr);
      this.dropWindows(new Set(sheet.viewports.map((vp) => vp.id)));
      for (const vp of sheet.viewports) {
        const camera = viewportCamera(view, vp, doc.modelSettings);
        if (!camera || !this.scissor(viewportRect(vp), view, dpr)) continue;
        let scene = this.windows.get(vp.id);
        if (!scene) this.windows.set(vp.id, (scene = new Scene(gl, this.corner, doc, this.ink, 0.4)));
        if (scene.prepare({ space: MODEL, ctx: viewportContext(doc, vp), key: `${vp.scale}|${vp.hidden.join('|')}`, extra: [] }, camera, pending ? 2 : 8)) pending = true;
        scene.draw(camera, w, h, dpr, (kind, ox, oy, s) => this.uniforms(kind, ox, oy, s, dpr), (e, v) => this.picture(e, v, dpr));
      }
      gl.disable(gl.SCISSOR_TEST);
    } else if (this.showGrid) this.drawGrid(view, dpr);

    this.main.draw(view, w, h, dpr, (kind, ox, oy, s) => this.uniforms(kind, ox, oy, s, dpr), (e, v) => this.picture(e, v, dpr));
    this.textures.trim();
    this.building = pending;
    return pending;
  }

  private clear(color: string): void {
    const c = this.rgba(color);
    this.gl.clearColor((c & 255) / 255, ((c >> 8) & 255) / 255, ((c >> 16) & 255) / 255, 1);
    this.gl.clear(this.gl.COLOR_BUFFER_BIT);
  }

  /** Ogranicza rysowanie do prostokąta (w układzie widoku). Zwraca false, gdy nic z niego nie widać. */
  private scissor(r: BBox, view: View, dpr: number, dx = 0, dy = 0): boolean {
    const a = view.toScreen({ x: r.minX, y: r.minY });
    const b = view.toScreen({ x: r.maxX, y: r.maxY });
    const { width, height } = this.canvas;
    const x0 = Math.max(0, Math.round(a.x * dpr + dx));
    const x1 = Math.min(width, Math.round(b.x * dpr + dx));
    const y0 = Math.max(0, Math.round(height - a.y * dpr + dy));
    const y1 = Math.min(height, Math.round(height - b.y * dpr + dy));
    if (x1 <= x0 || y1 <= y0) return false;
    this.gl.enable(this.gl.SCISSOR_TEST);
    this.gl.scissor(x0, y0, x1 - x0, y1 - y0);
    return true;
  }

  /** Ile pikseli CSS ma milimetr grubości linii. Na arkuszu rośnie z powiększeniem, jak na prawdziwej kartce. */
  private perMm = 3.78;

  private uniforms(kind: 'line' | 'fill', ox: number, oy: number, scale: number, dpr: number): void {
    const { gl } = this;
    const p = kind === 'line' ? this.lineProg : this.fillProg;
    const select = this.rgba(this.theme.select);
    gl.useProgram(p.id);
    gl.uniform2f(p.at('offset'), ox, oy);
    gl.uniform2f(p.at('viewport'), this.canvas.width, this.canvas.height);
    gl.uniform1f(p.at('scale'), scale);
    gl.uniform4f(p.at('selectColor'), (select & 255) / 255, ((select >> 8) & 255) / 255, ((select >> 16) & 255) / 255, 1);
    if (kind === 'line') {
      gl.uniform1f(p.at('mm'), this.showWeights ? this.perMm * dpr : 0);
      gl.uniform1f(p.at('thin'), Math.max(1, dpr * 0.9));
    }
  }

  private picture(e: Placed, view: Camera, dpr: number): void {
    const { gl, imageProg: p } = this;
    const b = view.box();
    const q = imageCorners(e);
    if (Math.min(...q.map((c) => c.x)) > b.maxX || Math.max(...q.map((c) => c.x)) < b.minX || Math.min(...q.map((c) => c.y)) > b.maxY || Math.max(...q.map((c) => c.y)) < b.minY) return;
    const texture = this.textures.get(e.picture);
    if (!texture) return;
    const [w, h, s] = [this.canvas.width, this.canvas.height, view.scale * dpr];
    gl.useProgram(p.id);
    gl.uniform2f(p.at('viewport'), w, h);
    gl.uniform2f(p.at('origin'), w / 2 + (e.p.x - view.center.x) * s, h / 2 + (e.p.y - view.center.y) * s);
    gl.uniform2f(p.at('u'), e.u.x * s, e.u.y * s);
    gl.uniform2f(p.at('v'), e.v.x * s, e.v.y * s);
    gl.uniform1f(p.at('alpha'), (1 - (e.fade ?? 0)) * (e.dim ? 0.28 : 1));
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.bindVertexArray(this.imageArray);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
  }

  private drawGrid(view: View, dpr: number): void {
    const gl = this.gl;
    const step = view.gridStep();
    const box = view.box();
    const seg: number[] = [];
    const color: number[] = [];
    const minor = this.rgba(this.theme.grid);
    const major = this.rgba(this.theme.gridMajor);
    const axis = this.rgba(this.theme.axis);
    const pass = (want: number, col: number) => {
      const kind = (i: number) => (i === 0 ? 2 : i % 10 === 0 ? 1 : 0);
      for (let i = Math.ceil(box.minX / step); i * step <= box.maxX; i++)
        if (kind(i) === want) { const x = i * step - view.center.x; seg.push(x, box.minY - view.center.y, x, box.maxY - view.center.y); color.push(col); }
      for (let i = Math.ceil(box.minY / step); i * step <= box.maxY; i++)
        if (kind(i) === want) { const y = i * step - view.center.y; seg.push(box.minX - view.center.x, y, box.maxX - view.center.x, y); color.push(col); }
    };
    pass(0, minor); pass(1, major); pass(2, axis);
    const n = color.length;
    const put = (buf: WebGLBuffer, data: ArrayBufferView<ArrayBuffer>) => { gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STREAM_DRAW); };
    put(this.grid.seg, new Float32Array(seg));
    put(this.grid.color, new Uint32Array(color));
    put(this.grid.weight, new Float32Array(n));
    put(this.grid.state, new Uint8Array(n));
    const p = this.lineProg;
    gl.useProgram(p.id);
    gl.uniform2f(p.at('offset'), this.canvas.width / 2, this.canvas.height / 2);
    gl.uniform2f(p.at('viewport'), this.canvas.width, this.canvas.height);
    gl.uniform1f(p.at('scale'), view.scale * dpr);
    gl.uniform1f(p.at('mm'), 0);
    gl.uniform1f(p.at('thin'), 1);
    gl.uniform4f(p.at('selectColor'), 0, 0, 0, 0);
    gl.bindVertexArray(this.grid.vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
  }
}

function attribute(gl: WebGL2RenderingContext, buffer: WebGLBuffer, loc: number, size: number, type: number, normalized: boolean, divisor: number): void {
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, size, type, normalized, 0, 0);
  gl.vertexAttribDivisor(loc, divisor);
}

function lineArray(gl: WebGL2RenderingContext, corner: WebGLBuffer, seg: WebGLBuffer, color: WebGLBuffer, weight: WebGLBuffer, state: WebGLBuffer): WebGLVertexArrayObject {
  const vao = gl.createVertexArray()!;
  gl.bindVertexArray(vao);
  attribute(gl, corner, 0, 2, gl.FLOAT, false, 0);
  attribute(gl, seg, 1, 4, gl.FLOAT, false, 1);
  attribute(gl, color, 2, 4, gl.UNSIGNED_BYTE, true, 1);
  attribute(gl, weight, 3, 1, gl.FLOAT, false, 1);
  attribute(gl, state, 4, 1, gl.UNSIGNED_BYTE, false, 1);
  gl.bindVertexArray(null);
  return vao;
}

interface Program { id: WebGLProgram; at(name: string): WebGLUniformLocation | null }

function program(gl: WebGL2RenderingContext, vs: string, fs: string): Program {
  const id = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
    gl.attachShader(id, s);
  }
  gl.linkProgram(id);
  const locations = new Map<string, WebGLUniformLocation | null>();
  return {
    id,
    at: (name) => {
      if (!locations.has(name)) locations.set(name, gl.getUniformLocation(id, name));
      return locations.get(name)!;
    },
  };
}
