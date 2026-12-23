import { type BBox, containsBox, inflate } from '../geometry/bbox';
import { clipSegment } from '../geometry/clip';
import type { ChangeEvent, Drawing } from '../document/document';
import type { Entity, EntityId } from '../document/types';
import type { View } from '../interaction/view';
import { faded, legible } from './colors';
import { type Sink, type Style, display } from './display';

export interface Theme { bg: string; fg: string; grid: string; gridMajor: string; axis: string; select: string }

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
    private readonly ink: (c: string, dim: boolean) => number,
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
    const c = this.ink(style.color, this.dim);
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

  add(e: Entity, doc: Drawing, selected: boolean): void {
    const l0 = this.lines;
    const t0 = this.verts;
    const px = 1 / this.scale;
    this.dim = !doc.inScope(e);
    const box = doc.boxOf(e.id)!;
    if (Math.max(box.maxX - box.minX, box.maxY - box.minY) < px * 0.7 && e.type !== 'point') {
      // Mniejsze niż piksel: wystarczy jedna kropka.
      const layer = doc.layerOf(e);
      if (layer.visible) this.line(box.minX, box.minY, box.maxX, box.maxY, { color: e.color ?? layer.color, weight: 0, print: true });
      this.detail = true;
    } else if (display(e, doc, { px }, this)) this.detail = true;
    const r = { l0, l1: this.lines, t0, t1: this.verts };
    this.ranges.set(e.id, r);
    if (selected) this.mark(r, 1);
  }

  mark(r: Range, state: number): void {
    this.state.fill(state, r.l0, r.l1);
    this.triState.fill(state, r.t0, r.t1);
  }

  hide(id: EntityId): Range | null {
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

interface Job { batch: Batch; source: Iterator<Entity>; changed: Set<EntityId> }

export class Renderer {
  private gl!: WebGL2RenderingContext;
  private lineProg!: Program;
  private fillProg!: Program;
  private buffers!: Record<'corner' | 'seg' | 'color' | 'weight' | 'state' | 'tri' | 'triColor' | 'triState' | 'gridSeg' | 'gridColor' | 'gridWeight' | 'gridState', WebGLBuffer>;
  private vaoLine!: WebGLVertexArrayObject;
  private vaoFill!: WebGLVertexArrayObject;
  private vaoGrid!: WebGLVertexArrayObject;
  private batch: Batch | null = null;
  private job: Job | null = null;
  private stale = true;
  private capacity = { lines: 0, verts: 0 };
  private palette = new Map<string, number>();
  private inks = [new Map<string, number>(), new Map<string, number>()] as const;
  private selection: ReadonlySet<EntityId> = new Set();
  private theme!: Theme;
  /** Grubości linii w skali papieru; wyłączone = wszystkie włosowe. */
  showWeights = true;
  showGrid = true;
  stats = { segments: 0, triangles: 0, buildMs: 0 };

  constructor(private readonly canvas: HTMLCanvasElement, private readonly doc: Drawing, theme: Theme, private readonly requestFrame: () => void) {
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, preserveDrawingBuffer: false });
    if (!gl) throw new Error('webgl2');
    this.gl = gl;
    this.setTheme(theme);
    this.init();
    canvas.addEventListener('webglcontextlost', (e) => e.preventDefault());
    canvas.addEventListener('webglcontextrestored', () => { this.init(); this.batch = null; this.stale = true; requestFrame(); });
    doc.onChange((e) => this.changed(e));
  }

  setTheme(theme: Theme): void {
    this.theme = theme;
    this.inks.forEach((m) => m.clear());
    this.stale = true;
  }

  /** Kolor obiektu dopasowany do tła; dim = wyblakły, poza edytowanym blokiem. */
  private ink = (c: string, dim: boolean): number => {
    const cache = this.inks[dim ? 1 : 0];
    let n = cache.get(c);
    if (n === undefined) {
      const shown = legible(c, this.theme.bg, this.theme.fg);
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
    const gl = this.gl;
    this.lineProg = program(gl, LINE_VS, LINE_FS);
    this.fillProg = program(gl, FILL_VS, FILL_FS);
    const names = ['corner', 'seg', 'color', 'weight', 'state', 'tri', 'triColor', 'triState', 'gridSeg', 'gridColor', 'gridWeight', 'gridState'] as const;
    this.buffers = Object.fromEntries(names.map((n) => [n, gl.createBuffer()])) as typeof this.buffers;
    const b = this.buffers;
    gl.bindBuffer(gl.ARRAY_BUFFER, b.corner);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const attr = (buf: WebGLBuffer, loc: number, size: number, type: number, normalized: boolean, divisor: number) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, type, normalized, 0, 0);
      gl.vertexAttribDivisor(loc, divisor);
    };
    const lineVao = (s: WebGLBuffer, c: WebGLBuffer, w: WebGLBuffer, st: WebGLBuffer) => {
      const vao = gl.createVertexArray()!;
      gl.bindVertexArray(vao);
      attr(b.corner, 0, 2, gl.FLOAT, false, 0);
      attr(s, 1, 4, gl.FLOAT, false, 1);
      attr(c, 2, 4, gl.UNSIGNED_BYTE, true, 1);
      attr(w, 3, 1, gl.FLOAT, false, 1);
      attr(st, 4, 1, gl.UNSIGNED_BYTE, false, 1);
      return vao;
    };
    this.vaoLine = lineVao(b.seg, b.color, b.weight, b.state);
    this.vaoGrid = lineVao(b.gridSeg, b.gridColor, b.gridWeight, b.gridState);
    this.vaoFill = gl.createVertexArray()!;
    gl.bindVertexArray(this.vaoFill);
    attr(b.tri, 0, 2, gl.FLOAT, false, 0);
    attr(b.triColor, 1, 4, gl.UNSIGNED_BYTE, true, 0);
    attr(b.triState, 2, 1, gl.UNSIGNED_BYTE, false, 0);
    gl.bindVertexArray(null);
    this.capacity = { lines: 0, verts: 0 };
  }

  private changed(e: ChangeEvent): void {
    if (!e.ids) { this.stale = true; this.job = null; }
    else {
      if (this.job) for (const id of e.ids) this.job.changed.add(id);
      if (this.batch && !this.stale) this.patch(e.ids);
    }
    this.requestFrame();
  }

  setSelection(ids: ReadonlySet<EntityId>): void {
    const b = this.batch;
    if (b) {
      const flip = (id: EntityId, s: number) => { const r = b.ranges.get(id); if (r) b.mark(r, s); return r; };
      const touched: Range[] = [];
      for (const id of this.selection) if (!ids.has(id)) { const r = flip(id, 0); if (r) touched.push(r); }
      for (const id of ids) if (!this.selection.has(id)) { const r = flip(id, 1); if (r) touched.push(r); }
      this.sync(touched, ['state', 'triState']);
    }
    this.selection = new Set(ids);
    this.requestFrame();
  }

  /** Podmiana pojedynczych obiektów bez budowania buforów od nowa. */
  private patch(ids: ReadonlySet<EntityId>): void {
    const b = this.batch!;
    const l0 = b.lines;
    const t0 = b.verts;
    const touched: Range[] = [];
    for (const id of ids) {
      const r = b.hide(id);
      if (r) touched.push(r);
      const e = this.doc.entities.get(id);
      if (e) b.add(e, this.doc, this.selection.has(id));
    }
    touched.push({ l0, l1: b.lines, t0, t1: b.verts });
    if (b.wasted > 20000 && b.wasted > (b.lines + b.verts) * 0.4) this.stale = true;
    this.sync(touched, ['seg', 'color', 'weight', 'state', 'tri', 'triColor', 'triState']);
  }

  private sync(ranges: readonly Range[], what: readonly ('seg' | 'color' | 'weight' | 'state' | 'tri' | 'triColor' | 'triState')[]): void {
    const b = this.batch!;
    if (ranges.length > 300 || b.lines > this.capacity.lines || b.verts > this.capacity.verts) { this.upload(); return; }
    const gl = this.gl;
    const width = { seg: 4, color: 1, weight: 1, state: 1, tri: 2, triColor: 1, triState: 1 };
    for (const name of what) {
      const data = b[name];
      const k = width[name];
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers[name]);
      for (const r of ranges) {
        const [from, to] = name.startsWith('tri') ? [r.t0, r.t1] : [r.l0, r.l1];
        if (to > from) gl.bufferSubData(gl.ARRAY_BUFFER, from * k * data.BYTES_PER_ELEMENT, data, from * k, (to - from) * k);
      }
    }
  }

  private upload(): void {
    const gl = this.gl;
    const b = this.batch!;
    for (const name of ['seg', 'color', 'weight', 'state', 'tri', 'triColor', 'triState'] as const) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers[name]);
      gl.bufferData(gl.ARRAY_BUFFER, b[name], gl.DYNAMIC_DRAW);
    }
    this.capacity = { lines: b.color.length, verts: b.triColor.length };
  }

  /** Czy bieżące bufory wystarczą dla tego widoku? */
  private fits(b: Batch, view: View): boolean {
    if (!b.complete && !containsBox(b.region, view.box())) return false;
    const ratio = view.scale / b.scale;
    if (b.detail && (ratio > 2.2 || ratio < 0.4)) return false;
    // Dokładność float: 2^-24 rozmiaru regionu nie może być widoczna.
    return (b.region.maxX - b.region.minX) * view.scale * 6e-8 < 0.2;
  }

  private start(view: View): void {
    const box = view.box();
    const region = inflate(box, Math.max(box.maxX - box.minX, box.maxY - box.minY));
    const ext = this.doc.extents();
    const complete = !ext || containsBox(region, ext);
    const batch = new Batch(region, (box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2, view.scale, complete, this.ink);
    const source = complete ? this.doc.entities.values() : this.doc.search(region).values();
    this.job = { batch, source, changed: new Set() };
    this.stats.buildMs = 0;
  }

  /** Buduje bufory porcjami, żeby duży rysunek nie zatrzymywał przesuwania widoku. */
  private work(budget: number): void {
    const job = this.job!;
    const t = performance.now();
    for (let n = 0; ; n++) {
      if ((n & 63) === 63 && performance.now() - t > budget) { this.stats.buildMs += performance.now() - t; return; }
      const next = job.source.next();
      if (next.done) break;
      job.batch.add(next.value, this.doc, this.selection.has(next.value.id));
    }
    this.batch = job.batch;
    this.job = null;
    this.stale = false;
    if (job.changed.size) this.patch(job.changed);
    this.upload();
    this.stats.buildMs += performance.now() - t;
  }

  /** Rysuje klatkę. Zwraca true, gdy bufory są jeszcze w budowie i potrzebna jest następna. */
  draw(view: View, dpr: number): boolean {
    const gl = this.gl;
    if (!this.job && (this.stale || !this.batch || !this.fits(this.batch, view))) this.start(view);
    // Region nieaktualny względem widoku: budowa od nowa zamiast kończenia niepotrzebnej.
    else if (this.job && !this.fits(this.job.batch, view)) this.start(view);
    if (this.job) this.work(this.batch ? 10 : 24);

    const w = this.canvas.width;
    const h = this.canvas.height;
    gl.viewport(0, 0, w, h);
    const bg = this.rgba(this.theme.bg);
    gl.clearColor((bg & 255) / 255, ((bg >> 8) & 255) / 255, ((bg >> 16) & 255) / 255, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    if (this.showGrid) this.drawGrid(view, dpr);
    const b = this.batch;
    if (b) {
      const s = view.scale * dpr;
      const ox = w / 2 + (b.ox - view.center.x) * s;
      const oy = h / 2 + (b.oy - view.center.y) * s;
      const select = this.rgba(this.theme.select);
      const common = (p: Program) => {
        gl.useProgram(p.id);
        gl.uniform2f(p.at('offset'), ox, oy);
        gl.uniform2f(p.at('viewport'), w, h);
        gl.uniform1f(p.at('scale'), s);
        gl.uniform4f(p.at('selectColor'), (select & 255) / 255, ((select >> 8) & 255) / 255, ((select >> 16) & 255) / 255, 1);
      };
      if (b.verts) {
        common(this.fillProg);
        gl.bindVertexArray(this.vaoFill);
        gl.drawArrays(gl.TRIANGLES, 0, b.verts);
      }
      if (b.lines) {
        common(this.lineProg);
        gl.uniform1f(this.lineProg.at('mm'), this.showWeights ? 3.78 * dpr : 0);
        gl.uniform1f(this.lineProg.at('thin'), Math.max(1, dpr * 0.9));
        gl.bindVertexArray(this.vaoLine);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, b.lines);
      }
      this.stats.segments = b.lines;
      this.stats.triangles = b.verts / 3;
    }
    gl.bindVertexArray(null);
    return this.job !== null;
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
    put(this.buffers.gridSeg, new Float32Array(seg));
    put(this.buffers.gridColor, new Uint32Array(color));
    put(this.buffers.gridWeight, new Float32Array(n));
    put(this.buffers.gridState, new Uint8Array(n));
    const p = this.lineProg;
    gl.useProgram(p.id);
    gl.uniform2f(p.at('offset'), this.canvas.width / 2, this.canvas.height / 2);
    gl.uniform2f(p.at('viewport'), this.canvas.width, this.canvas.height);
    gl.uniform1f(p.at('scale'), view.scale * dpr);
    gl.uniform1f(p.at('mm'), 0);
    gl.uniform1f(p.at('thin'), 1);
    gl.uniform4f(p.at('selectColor'), 0, 0, 0, 0);
    gl.bindVertexArray(this.vaoGrid);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
  }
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
