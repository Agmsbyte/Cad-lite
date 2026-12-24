import type { Drawing } from '../document/document';
import type { PlacedSolid } from '../document/space';
import type { Entity, EntityId, Shape } from '../document/types';
import type { Box3 } from '../document/solid';
import { type Mat3D, type Vec3, I3, apply3 } from '../geometry/mat3d';
import type { Camera } from '../interaction/camera';
import { legible } from './colors';
import { type Sink, display } from './display';
import type { Theme } from './renderer';

const MESH_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 pos;
layout(location=1) in vec3 normal;
uniform mat4 m;
uniform mat3 turn;
out vec3 n;
void main() { n = turn * normal; gl_Position = m * vec4(pos, 1.0); }`;
const MESH_FS = `#version 300 es
precision highp float;
in vec3 n; out vec4 o;
uniform vec3 color;
void main() {
  vec3 u = normalize(n);
  if (u.z < 0.0) u = -u;
  float light = 0.46 + 0.42 * max(dot(u, normalize(vec3(-0.45, 0.6, 0.66))), 0.0) + 0.16 * u.z;
  o = vec4(color * light, 1.0);
}`;
/** Odcinek jako prostokąt o stałej szerokości w pikselach, bo WebGL rysuje linie tylko na jeden piksel. */
const LINE_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 corner;
layout(location=1) in vec3 a;
layout(location=2) in vec3 b;
layout(location=3) in vec4 color;
uniform mat4 m;
uniform vec2 viewport;
uniform float width, lift;
uniform vec4 paint;
out vec4 c;
void main() {
  vec4 p = m * vec4(a, 1.0), q = m * vec4(b, 1.0);
  vec2 d = (q.xy - p.xy) * viewport;
  float l = length(d);
  vec2 u = l > 1e-6 ? d / l : vec2(1.0, 0.0);
  vec4 r = corner.x < 0.0 ? p : q;
  r.xy += (vec2(-u.y, u.x) * corner.y + u * corner.x * 0.5) * width / viewport;
  r.z -= lift;
  c = paint.a > 0.0 ? paint : color;
  gl_Position = r;
}`;
const FLAT_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 pos;
layout(location=1) in vec4 color;
uniform mat4 m;
out vec4 c;
void main() { c = color; gl_Position = m * vec4(pos, 0.0, 1.0); }`;
const PLAIN_FS = `#version 300 es
precision highp float;
in vec4 c; out vec4 o;
void main() { o = c; }`;

type Gl = WebGL2RenderingContext;
interface Model { center: Vec3; mesh: WebGLVertexArrayObject; count: number; edges: WebGLVertexArrayObject; segments: number; buffers: WebGLBuffer[] }
interface Flat { origin: Vec3; lines: WebGLVertexArrayObject; segments: number; fills: WebGLVertexArrayObject; verts: number; buffers: WebGLBuffer[] }

const rgb = (c: string): [number, number, number] => [1, 3, 5].map((i) => Number.parseInt(c.slice(i, i + 2), 16) / 255) as [number, number, number];
/** Więcej obiektów płaskich niż tyle przerysowywałoby się zauważalnie po każdej zmianie. */
export const MAX_FLAT = 200000;

/** Rysuje bryły z cieniowaniem i krawędziami oraz rysunek płaski na ich tle. */
export class Scene3D {
  private readonly gl: Gl;
  private readonly meshes: WebGLProgram;
  private readonly lines: WebGLProgram;
  private readonly flats: WebGLProgram;
  private readonly corners: WebGLBuffer;
  private readonly models = new Map<Shape, Model>();
  private flat: Flat | null = null;
  private grid: Flat | null = null;
  private gridKey = '';

  constructor(private readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false });
    if (!gl) throw new Error('Ta przeglądarka nie obsługuje WebGL2');
    this.gl = gl;
    this.meshes = this.program(MESH_VS, MESH_FS);
    this.lines = this.program(LINE_VS, PLAIN_FS);
    this.flats = this.program(FLAT_VS, PLAIN_FS);
    this.corners = this.buffer(new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]));
  }

  /** Rysunek płaski zamieniony na odcinki; wywoływać po zmianie rysunku albo motywu. */
  setFlat(doc: Drawing, size: number, theme: Theme, skip: ReadonlySet<EntityId>): void {
    this.drop(this.flat);
    this.flat = null;
    if (doc.entities.size > MAX_FLAT) return;
    const box = doc.extents();
    if (!box) return;
    const origin = { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2, z: 0 };
    const seg: number[] = [];
    const segColor: number[] = [];
    const tri: number[] = [];
    const triColor: number[] = [];
    const inks = new Map<string, number>();
    const ink = (c: string) => {
      let v = inks.get(c);
      if (v === undefined) { const [r, g, b] = rgb(legible(c, theme.bg, theme.fg)).map((x) => Math.round(x * 255)) as [number, number, number]; inks.set(c, v = (r | (g << 8) | (b << 16) | (255 << 24)) >>> 0); }
      return v;
    };
    const sink: Sink = {
      line: (ax, ay, bx, by, s) => { seg.push(ax - origin.x, ay - origin.y, 0, bx - origin.x, by - origin.y, 0); segColor.push(ink(s.color)); },
      fill: (xy, idx, s, faint) => { if (faint) return; for (const i of idx) { tri.push(xy[i * 2]! - origin.x, xy[i * 2 + 1]! - origin.y); triColor.push(ink(s.color)); } },
    };
    for (const e of doc.entities.values()) if (e.type !== 'solid' && !skip.has(e.id) && doc.isVisible(e)) display(e as Entity, doc, { px: size / 1500, flat: true }, sink);
    this.flat = this.upload(origin, seg, segColor, tri, triColor);
  }

  draw(cam: Camera, dpr: number, solids: readonly PlacedSolid[], box: Box3, theme: Theme, look: { grid: boolean; selected: ReadonlySet<EntityId>; hover: EntityId | null }): void {
    const { gl, canvas } = this;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(...rgb(theme.bg), 1);
    gl.clearDepth(1);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.BLEND);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const { back } = cam.axes();
    let range = 1e-6;
    for (const x of [box.minX, box.maxX]) for (const y of [box.minY, box.maxY]) for (const z of [box.minZ, box.maxZ]) range = Math.max(range, Math.abs((x - cam.target.x) * back.x + (y - cam.target.y) * back.y + (z - cam.target.z) * back.z));
    range *= 1.5;

    const size = Math.max(box.maxX - box.minX, box.maxY - box.minY, 1e-9);
    if (look.grid) this.useGrid(box, size, theme); else { this.drop(this.grid); this.grid = null; this.gridKey = ''; }
    gl.depthMask(false);
    if (this.grid) this.drawLines(this.grid.lines, this.grid.segments, view(cam, I3, this.grid.origin, range), dpr, 1, 0, null);
    gl.depthMask(true);

    this.sweep(solids);
    gl.useProgram(this.meshes);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(1, 1);
    for (const s of solids) {
      const model = this.model(s.solid.shape);
      const lit = look.selected.has(s.owner) ? theme.select : null;
      // Czarno-biały kolor warstwy na bryle byłby plamą, więc dostaje neutralną szarość.
      let c = rgb(lit ?? (s.color === 'fg' ? '#b4aea7' : legible(s.color, '#000000', '#b4aea7', 2.2)));
      if (s.owner === look.hover && !lit) c = c.map((x) => x + (1 - x) * 0.3) as [number, number, number];
      gl.uniformMatrix4fv(this.at(this.meshes, 'm'), false, view(cam, s.solid.m, model.center, range));
      gl.uniformMatrix3fv(this.at(this.meshes, 'turn'), false, normals(cam, s.solid.m));
      gl.uniform3f(this.at(this.meshes, 'color'), ...c);
      gl.bindVertexArray(model.mesh);
      gl.drawElements(gl.TRIANGLES, model.count, gl.UNSIGNED_INT, 0);
    }
    gl.disable(gl.POLYGON_OFFSET_FILL);

    if (this.flat) {
      const m = view(cam, I3, this.flat.origin, range);
      if (this.flat.verts) {
        gl.useProgram(this.flats);
        gl.uniformMatrix4fv(this.at(this.flats, 'm'), false, m);
        gl.bindVertexArray(this.flat.fills);
        gl.drawArrays(gl.TRIANGLES, 0, this.flat.verts);
      }
      this.drawLines(this.flat.lines, this.flat.segments, m, dpr, 1.3, 2e-5, null);
    }
    const edge = rgb(theme.fg);
    // Siatka z obcego pliku ma linię przy każdym trójkącie; w pełnej czerni zlałyby się w plamę.
    const soft = edge.map((x, i) => x * 0.35 + rgb('#8d877f')[i]! * 0.65) as [number, number, number];
    for (const s of solids) {
      const model = this.model(s.solid.shape);
      const lit = look.selected.has(s.owner) || s.owner === look.hover;
      this.drawLines(model.edges, model.segments, view(cam, s.solid.m, model.center, range), dpr, lit && s.solid.shape.brep ? 2 : s.solid.shape.brep ? 1.3 : 1, 4e-5, lit ? rgb(theme.select) : s.solid.shape.brep ? edge : soft);
    }
    gl.bindVertexArray(null);
  }

  private drawLines(vao: WebGLVertexArrayObject, count: number, m: Float32Array, dpr: number, width: number, lift: number, color: readonly [number, number, number] | null): void {
    if (!count) return;
    const { gl, lines } = this;
    gl.useProgram(lines);
    gl.uniformMatrix4fv(this.at(lines, 'm'), false, m);
    gl.uniform2f(this.at(lines, 'viewport'), this.canvas.width, this.canvas.height);
    gl.uniform1f(this.at(lines, 'width'), Math.max(1, width * dpr));
    gl.uniform1f(this.at(lines, 'lift'), lift);
    gl.uniform4f(this.at(lines, 'paint'), ...(color ?? [0, 0, 0] as const), color ? 1 : 0);
    gl.bindVertexArray(vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
  }

  // ── Bufory ────────────────────────────────────────────────────────────────

  /** Kopie bryły rysują się z jednego zestawu buforów. */
  private model(shape: Shape): Model {
    const known = this.models.get(shape);
    if (known) return known;
    const { gl } = this;
    const { pos, idx, edges } = shape;
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    pos.forEach((x, i) => { lo[i % 3] = Math.min(lo[i % 3]!, x); hi[i % 3] = Math.max(hi[i % 3]!, x); });
    const c = lo.map((x, i) => (x + hi[i]!) / 2) as [number, number, number];
    const data = new Float32Array(pos.length * 2);
    for (let i = 0; i < idx.length; i += 3) {
      const [p, q, r] = [idx[i]! * 3, idx[i + 1]! * 3, idx[i + 2]! * 3];
      const u = [0, 1, 2].map((k) => pos[q + k]! - pos[p + k]!) as [number, number, number];
      const w = [0, 1, 2].map((k) => pos[r + k]! - pos[p + k]!) as [number, number, number];
      const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
      const l = Math.hypot(...n) || 1;
      // Waga pierwiastkowa: długie, wąskie trójkąty walca nie przekrzywiają cieniowania.
      for (const v of [p, q, r]) for (let k = 0; k < 3; k++) data[v * 2 + 3 + k]! += n[k]! / Math.sqrt(l);
    }
    for (let i = 0; i < pos.length; i += 3) {
      for (let k = 0; k < 3; k++) data[i * 2 + k] = pos[i + k]! - c[k]!;
      const l = Math.hypot(data[i * 2 + 3]!, data[i * 2 + 4]!, data[i * 2 + 5]!) || 1;
      for (let k = 3; k < 6; k++) data[i * 2 + k]! /= l;
    }
    const mesh = gl.createVertexArray()!;
    gl.bindVertexArray(mesh);
    const vb = this.buffer(data);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    const ib = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(idx), gl.STATIC_DRAW);
    const seg: number[] = [];
    for (const e of edges) for (let i = 3; i < e.length; i += 3) seg.push(e[i - 3]! - c[0], e[i - 2]! - c[1], e[i - 1]! - c[2], e[i]! - c[0], e[i + 1]! - c[1], e[i + 2]! - c[2]);
    const { vao, buffers } = this.segments(new Float32Array(seg), null);
    const model: Model = { center: { x: c[0], y: c[1], z: c[2] }, mesh, count: idx.length, edges: vao, segments: seg.length / 6, buffers: [vb, ib, ...buffers] };
    this.models.set(shape, model);
    return model;
  }

  private sweep(solids: readonly PlacedSolid[]): void {
    if (!this.models.size) return;
    const used = new Set(solids.map((s) => s.solid.shape));
    for (const [shape, m] of this.models) if (!used.has(shape)) {
      this.gl.deleteVertexArray(m.mesh);
      this.gl.deleteVertexArray(m.edges);
      m.buffers.forEach((b) => this.gl.deleteBuffer(b));
      this.models.delete(shape);
    }
  }

  private useGrid(box: Box3, size: number, theme: Theme): void {
    const step = 10 ** Math.ceil(Math.log10(size / 40));
    const [x0, x1, y0, y1] = [Math.floor(box.minX / step) - 2, Math.ceil(box.maxX / step) + 2, Math.floor(box.minY / step) - 2, Math.ceil(box.maxY / step) + 2];
    const key = [step, x0, x1, y0, y1, theme.grid, theme.gridMajor, theme.axis].join();
    if (key === this.gridKey) return;
    this.gridKey = key;
    this.drop(this.grid);
    const origin = { x: ((x0 + x1) / 2) * step, y: ((y0 + y1) / 2) * step, z: 0 };
    const seg: number[] = [];
    const color: number[] = [];
    const paint = (i: number) => { const [r, g, b] = rgb(i === 0 ? theme.axis : i % 10 ? theme.grid : theme.gridMajor).map((v) => Math.round(v * 255)) as [number, number, number]; return (r | (g << 8) | (b << 16) | (255 << 24)) >>> 0; };
    for (let i = x0; i <= x1; i++) { seg.push(i * step - origin.x, y0 * step - origin.y, 0, i * step - origin.x, y1 * step - origin.y, 0); color.push(paint(i)); }
    for (let i = y0; i <= y1; i++) { seg.push(x0 * step - origin.x, i * step - origin.y, 0, x1 * step - origin.x, i * step - origin.y, 0); color.push(paint(i)); }
    this.grid = this.upload(origin, seg, color, [], []);
  }

  private upload(origin: Vec3, seg: number[], segColor: number[], tri: number[], triColor: number[]): Flat {
    const { gl } = this;
    const { vao, buffers } = this.segments(new Float32Array(seg), new Uint32Array(segColor));
    const fills = gl.createVertexArray()!;
    gl.bindVertexArray(fills);
    const p = this.buffer(new Float32Array(tri));
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const c = this.buffer(new Uint32Array(triColor));
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, 0, 0);
    return { origin, lines: vao, segments: segColor.length, fills, verts: triColor.length, buffers: [...buffers, p, c] };
  }

  private segments(data: Float32Array, color: Uint32Array | null): { vao: WebGLVertexArrayObject; buffers: WebGLBuffer[] } {
    const { gl } = this;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const s = this.buffer(data);
    for (const [at, offset] of [[1, 0], [2, 12]] as const) { gl.enableVertexAttribArray(at); gl.vertexAttribPointer(at, 3, gl.FLOAT, false, 24, offset); gl.vertexAttribDivisor(at, 1); }
    const buffers = [s];
    if (color) { buffers.push(this.buffer(color)); gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 4, gl.UNSIGNED_BYTE, true, 0, 0); gl.vertexAttribDivisor(3, 1); }
    return { vao, buffers };
  }

  private drop(f: Flat | null): void {
    if (!f) return;
    this.gl.deleteVertexArray(f.lines);
    this.gl.deleteVertexArray(f.fills);
    f.buffers.forEach((b) => this.gl.deleteBuffer(b));
  }

  private buffer(data: Float32Array | Uint32Array): WebGLBuffer {
    const b = this.gl.createBuffer()!;
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, b);
    this.gl.bufferData(this.gl.ARRAY_BUFFER, data, this.gl.STATIC_DRAW);
    return b;
  }

  private readonly places = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>();
  private at(p: WebGLProgram, name: string): WebGLUniformLocation | null {
    let m = this.places.get(p);
    if (!m) this.places.set(p, m = new Map());
    if (!m.has(name)) m.set(name, this.gl.getUniformLocation(p, name));
    return m.get(name)!;
  }

  private program(vs: string, fs: string): WebGLProgram {
    const { gl } = this;
    const p = gl.createProgram()!;
    for (const [type, source] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, source);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'Błąd shadera');
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'Błąd programu GPU');
    return p;
  }
}

/** Macierz od wierzchołków (liczonych od center) do ekranu. Odejmowanie dużych współrzędnych odbywa się tu, w podwójnej precyzji. */
function view(cam: Camera, m: Mat3D, center: Vec3, range: number): Float32Array {
  const { right, up, back } = cam.axes();
  const rows = [[right, (2 * cam.scale) / cam.width], [up, (2 * cam.scale) / cam.height], [back, -1 / range]] as const;
  const c = apply3(m, center.x, center.y, center.z);
  const cols = [[m[0], m[1], m[2]], [m[3], m[4], m[5]], [m[6], m[7], m[8]], [c.x - cam.target.x, c.y - cam.target.y, c.z - cam.target.z]] as const;
  return new Float32Array(cols.flatMap((p, i) => [...rows.map(([a, k]) => (p[0] * a.x + p[1] * a.y + p[2] * a.z) * k), i === 3 ? 1 : 0]));
}

/** Kierunki normalnych na ekranie: odwrotna transpozycja, żeby nierówna skala nie psuła cieniowania. */
function normals(cam: Camera, m: Mat3D): Float32Array {
  const { right, up, back } = cam.axes();
  const [x, y, z] = [[m[0], m[1], m[2]], [m[3], m[4], m[5]], [m[6], m[7], m[8]]] as const;
  const cross = (a: readonly number[], b: readonly number[]) => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!] as const;
  const l = Math.hypot(...x) ** 2 || 1;
  return new Float32Array([cross(y, z), cross(z, x), cross(x, y)].flatMap((p) => [right, up, back].map((a) => (p[0] * a.x + p[1] * a.y + p[2] * a.z) / l)));
}
