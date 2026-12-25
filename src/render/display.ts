import earcut from 'earcut';
import { insideLoops, scanline } from '../geometry/clip';
import { type Path, arcSteps, bulgeCurve, circle, flatten, flattenPath, pathCurves, pointAt, seg, tangentAt } from '../geometry/curves';
import { intersect } from '../geometry/intersect';
import { type Vec, dist, lerp, v } from '../geometry/vec';
import { dimShape } from '../document/dimension';
import { leaderShape } from '../document/leader';
import { tableShape } from '../document/holeTable';
import { type Context, arcCurve, ellipsePoints, insertMatrix, transform, viewportCorners, imageCorners } from '../document/entity';
import { topCurves } from '../document/solid';
import { textBox, textStrokes, textWidth } from '../document/strokeFont';
import { type Color, DEFAULT_LAYER, type Entity, type HatchEnt, type Layer, type Linetype, paperUnit, type ImageEnt, type TextEnt } from '../document/types';
import { HATCHES, LINETYPES } from './patterns';

export interface Style { color: Color; weight: number; print: boolean }

/** Odbiorca prymitywów: bufor GPU, płótno 2D albo strona PDF. */
export interface Sink {
  line(ax: number, ay: number, bx: number, by: number, style: Style): void;
  /** Trójkąty: x, y, x, y, … oraz indeksy. faint oznacza zastępcze wypełnienie gęstego kreskowania. */
  fill(coords: number[], indices: number[], style: Style, faint: boolean): void;
  /** Obraz rozpięty od rogu p na wektorach u i v; odbiorca bez obrazów widzi sam obrys. */
  image?(e: Pick<ImageEnt, 'picture' | 'p' | 'u' | 'v' | 'fade'>, style: Style): void;
}

export interface DisplayOptions {
  /** Ile jednostek rysunku ma piksel. Steruje gładkością łuków i poziomem szczegółów. */
  px: number;
  /** Bez uproszczeń dla małych obiektów (druk). */
  exact?: boolean;
  /** Bez brył, także tych w blokach: widok 3D rysuje je osobno, w przestrzeni. */
  flat?: boolean;
}

export interface DisplayContext extends Context {
  readonly layers: ReadonlyMap<string, Layer>;
  /** Typy linii z wczytanego pliku; mają pierwszeństwo przed wbudowanymi. */
  readonly linetypes?: ReadonlyMap<string, Linetype>;
}

interface Inherit { layer: string; color: Color | null; linetype: string | null; weight: number | null }

/** Dopuszczalna strzałka łuku w pikselach. Zapas na ekrany o dużej gęstości i dwukrotne przybliżenie bez przebudowy. */
const FLATNESS = 0.07;
const MAX_DASHES = 20000;
const MAX_HATCH_LINES = 6000;

/** Zamienia obiekt na odcinki i trójkąty. Zwraca true, gdy wynik zależał od powiększenia. */
export function display(e: Entity, ctx: DisplayContext, opt: DisplayOptions, sink: Sink, parent?: Inherit, depth = 0): boolean {
  // Warstwa 0 wewnątrz bloku przejmuje warstwę wstawienia.
  const layerName = parent && e.layer === '0' ? parent.layer : e.layer;
  const layer = ctx.layers.get(layerName) ?? DEFAULT_LAYER;
  if (!layer.visible) return false;
  const style: Style = {
    color: e.color ?? parent?.color ?? layer.color,
    weight: e.weight ?? parent?.weight ?? layer.weight,
    print: layer.print,
  };
  const linetype = e.linetype ?? parent?.linetype ?? layer.linetype;
  const tol = opt.px * FLATNESS;
  const u = paperUnit(ctx.settings);

  const stroke = (pts: readonly Vec[]): boolean => {
    const custom = ctx.linetypes?.get(linetype);
    const dashes = custom?.dashes ?? LINETYPES[linetype]?.dashes;
    const unit = (custom ? (ctx.settings.ltScale ?? 1) : u) * (e.ltScale ?? 1);
    if (dashes?.length) return dashLine(pts, dashes, unit, opt.px * 2, sink, style);
    for (let i = 1; i < pts.length; i++) sink.line(pts[i - 1]!.x, pts[i - 1]!.y, pts[i]!.x, pts[i]!.y, style);
    return false;
  };
  const plain = (pts: readonly Vec[]): void => {
    for (let i = 1; i < pts.length; i++) sink.line(pts[i - 1]!.x, pts[i - 1]!.y, pts[i]!.x, pts[i]!.y, style);
  };

  switch (e.type) {
    case 'line': return stroke([e.a, e.b]);
    case 'circle': stroke(flatten(circle(e.c, e.r), tol)); return true;
    case 'arc': stroke(flatten(arcCurve(e), tol)); return true;
    case 'ellipse': stroke(ellipsePoints(e, tol)); return true;
    case 'polyline': {
      const curved = e.pts.some((p) => p.bulge);
      const dashed = !!(ctx.linetypes?.get(linetype)?.dashes ?? LINETYPES[linetype]?.dashes)?.length;
      if (!dashed && e.pts.some((p) => p.wide)) { fillWide(e, tol, sink, style); return true; }
      return stroke(flattenPath(e, tol)) || curved;
    }
    case 'point': {
      const s = opt.exact ? u * 0.8 : opt.px * 4;
      sink.line(e.p.x - s, e.p.y, e.p.x + s, e.p.y, style);
      sink.line(e.p.x, e.p.y - s, e.p.x, e.p.y + s, style);
      return true;
    }
    case 'text':
      drawText(e, opt, plain);
      return true;
    case 'dim': {
      const s = dimShape(e, ctx.settings);
      for (const c of s.curves) plain(flatten(c, tol));
      for (const a of s.arrows) sink.fill(a.flatMap((p) => [p.x, p.y]), [0, 1, 2], style, false);
      for (const t of s.texts) drawText(t, opt, plain);
      return true;
    }
    case 'parts': case 'holes': {
      const s = tableShape(e, ctx.settings);
      for (const l of s.lines) sink.line(l.a.x, l.a.y, l.b.x, l.b.y, { ...style, weight: l.weight });
      const thin = { ...style, weight: 0.25 };
      const write = (pts: readonly Vec[]) => { for (let i = 1; i < pts.length; i++) sink.line(pts[i - 1]!.x, pts[i - 1]!.y, pts[i]!.x, pts[i]!.y, thin); };
      for (const t of s.texts) drawText(t, opt, write);
      return true;
    }
    case 'leader': {
      const s = leaderShape(e, ctx.settings);
      for (const c of s.curves) plain(flatten(c, tol));
      // Groty i kropki są wypukłe, więc wystarczy wachlarz trójkątów.
      for (const f of s.fills) sink.fill(f.flatMap((p) => [p.x, p.y]), f.slice(2).flatMap((_, i) => [0, i + 1, i + 2]), style, false);
      if (s.text) drawText(s.text, opt, plain);
      for (const t of s.extra ?? []) drawText(t, opt, plain);
      return true;
    }
    case 'viewport': {
      // Obrys okna; zawartość rzutu rysuje się osobno. Niedrukowany obrys widać tylko na ekranie.
      if (opt.exact && !e.border) return false;
      const q = viewportCorners(e);
      const look = e.border ? style : { ...style, color: '#a29b95', weight: 0 };
      q.forEach((p, i) => { const n = q[(i + 1) % 4]!; sink.line(p.x, p.y, n.x, n.y, look); });
      return false;
    }
    case 'image': {
      if (e.picture.data) sink.image?.(e, style);
      // Obrys pokazuje granice i daje się wskazać, ale nie trafia na wydruk (print: false).
      const q = imageCorners(e);
      const look = { color: '#a29b95', weight: 0, print: false };
      q.forEach((p, i) => { const n = q[(i + 1) % 4]!; sink.line(p.x, p.y, n.x, n.y, look); });
      if (!e.picture.data) {
        // Brakujący plik: przekreślone pole z jego nazwą.
        for (const [a, b] of [[q[0], q[2]], [q[1], q[3]]] as const) sink.line(a.x, a.y, b.x, b.y, look);
        const h = Math.min(dist(q[0], q[3]) / 8, dist(q[0], q[1]) / Math.max(textWidth(e.picture.name), 1));
        if (h > 0) for (const s of textStrokes({ type: 'text', p: lerp(q[0], q[2], 0.5), text: e.picture.name, h, rot: 0, ha: 'center', va: 'middle' } as TextEnt)) for (let i = 1; i < s.length; i++) sink.line(s[i - 1]!.x, s[i - 1]!.y, s[i]!.x, s[i]!.y, look);
      }
      return false;
    }
    case 'view': {
      const inherit: Inherit = { layer: layerName, color: style.color, linetype: e.linetype, weight: e.weight ?? layer.weight };
      for (const d of ctx.views?.drafts(e) ?? []) display({ layer: layerName, color: null, linetype: null, weight: null, ...d, id: e.id } as Entity, ctx, opt, sink, inherit, depth + 1);
      return true;
    }
    case 'solid': if (!opt.flat) for (const c of topCurves(e)) stroke(flatten(c, tol)); return true;
    case 'hatch': drawHatch(e, opt, sink, style, plain); return true;
    case 'insert': {
      const def = ctx.blocks.get(e.block);
      if (!def || depth > 12) return false;
      const m = insertMatrix(e, def.base);
      const inherit: Inherit = { layer: layerName, color: style.color, linetype: e.linetype, weight: e.weight };
      let detail = false;
      for (const c of def.entities) {
        // Kolor wstawienia działa tylko na obiekty „jak warstwa” z warstwy 0.
        const own: Inherit = c.layer === '0' ? inherit : { layer: layerName, color: null, linetype: null, weight: null };
        if (display(transform(c, m), ctx, opt, sink, own, depth + 1)) detail = true;
      }
      return detail;
    }
  }
}

/** Polilinia z szerokością: pasek wzdłuż każdego boku; krawędzie prostych boków spotykają się w narożniku. */
function fillWide(path: Path, tol: number, sink: Sink, style: Style): void {
  const { pts, closed } = path;
  const n = pts.length;
  const strips: { l: Vec[]; r: Vec[]; corner: Vec; straight: boolean; half: number }[] = [];
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b] = [pts[i]!, pts[(i + 1) % n]!];
    if (dist(a, b) === 0) continue;
    const c = bulgeCurve({ x: a.x, y: a.y }, { x: b.x, y: b.y }, a.bulge);
    const [w0, w1] = a.wide ?? [0, 0];
    const steps = c.t === 'seg' ? 1 : arcSteps(c.r + Math.max(w0, w1), c.sweep, tol);
    const strip = { l: [] as Vec[], r: [] as Vec[], corner: v(b.x, b.y), straight: c.t === 'seg', half: Math.max(w0, w1) / 2 };
    for (let k = 0; k <= steps; k++) {
      const p = pointAt(c, k / steps);
      const u = tangentAt(c, k / steps);
      const h = (w0 + ((w1 - w0) * k) / steps) / 2;
      strip.l.push(v(p.x - u.y * h, p.y + u.x * h));
      strip.r.push(v(p.x + u.y * h, p.y - u.x * h));
    }
    strips.push(strip);
    // Bok bez szerokości nadal jest widoczny jako zwykła linia.
    if (!strip.half) { const line = flatten(c, tol); for (let k = 1; k < line.length; k++) sink.line(line[k - 1]!.x, line[k - 1]!.y, line[k]!.x, line[k]!.y, style); }
  }

  const coords: number[] = [];
  const indices: number[] = [];
  const put = (p: Vec): number => coords.push(p.x, p.y) / 2 - 1;
  strips.forEach((p, i) => {
    const q = strips[i + 1] ?? (closed ? strips[0] : undefined);
    if (!q || q === p) return;
    for (const side of ['l', 'r'] as const) {
      const [e, f] = [p[side], q[side]];
      const end = e[e.length - 1]!;
      const meet = p.straight && q.straight && dist(end, f[0]!) > 1e-12 ? intersect(seg(e[0]!, end), seg(f[0]!, f[1]!), { first: true, second: true }).find((h) => !h.overlap)?.p : undefined;
      // Bardzo ostry narożnik miałby nieskończenie długi szpic, więc zostaje ścięty.
      if (meet && dist(meet, p.corner) <= 4 * Math.max(p.half, q.half)) { e[e.length - 1] = meet; f[0] = meet; }
      else indices.push(put(p.corner), put(end), put(f[0]!));
    }
  });
  for (const { l, r } of strips) {
    for (let k = 1; k < l.length; k++) {
      const [a, b, c, d] = [put(l[k - 1]!), put(r[k - 1]!), put(r[k]!), put(l[k]!)];
      indices.push(a, b, c, a, c, d);
    }
  }
  if (indices.length) sink.fill(coords, indices, style, false);
}

function drawText(t: Parameters<typeof textStrokes>[0], opt: DisplayOptions, plain: (pts: readonly Vec[]) => void): void {
  // Tekst niższy niż 3 piksele i tak jest nieczytelny, wystarczy kreska w jego miejscu.
  if (!opt.exact && t.h < opt.px * 3) {
    const [a, b, c, d] = textBox(t);
    plain([v((a.x + d.x) / 2, (a.y + d.y) / 2), v((b.x + c.x) / 2, (b.y + c.y) / 2)]);
    return;
  }
  for (const s of textStrokes(t)) plain(s);
}

/** Rysuje łamaną wzorem linii, utrzymując fazę przez narożniki. */
function dashLine(pts: readonly Vec[], dashes: readonly number[], unit: number, minPeriod: number, sink: Sink, style: Style): boolean {
  const period = dashes.reduce((s, d) => s + Math.abs(d), 0) * unit;
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += dist(pts[i - 1]!, pts[i]!);
  if (period < minPeriod || total / period > MAX_DASHES || total < period * 0.5) {
    for (let i = 1; i < pts.length; i++) sink.line(pts[i - 1]!.x, pts[i - 1]!.y, pts[i]!.x, pts[i]!.y, style);
    return true;
  }
  let k = 0;
  // Pierwsza kreska zaczyna się w połowie, żeby linia miała kreskę na obu końcach.
  let left = (Math.abs(dashes[0]!) * unit) / 2;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const l = dist(a, b);
    if (l === 0) continue;
    const ux = (b.x - a.x) / l;
    const uy = (b.y - a.y) / l;
    let at = 0;
    while (at < l) {
      const step = Math.min(left, l - at);
      if (dashes[k]! >= 0) sink.line(a.x + ux * at, a.y + uy * at, a.x + ux * (at + step), a.y + uy * (at + step), style);
      at += step;
      left -= step;
      if (left <= l * 1e-12) { k = (k + 1) % dashes.length; left = Math.abs(dashes[k]!) * unit; if (left === 0) { sink.line(a.x + ux * at, a.y + uy * at, a.x + ux * at, a.y + uy * at, style); k = (k + 1) % dashes.length; left = Math.abs(dashes[k]!) * unit; } }
    }
  }
  return true;
}

/** Dzieli pętle na obszary: każdy zewnętrzny kontur z bezpośrednio w nim leżącymi otworami. */
export function groupLoops(loops: readonly Vec[][]): Vec[][][] {
  const depth = loops.map((l, i) => loops.filter((m, j) => j !== i && l[0] && insideLoops(l[0], [m])).length);
  return loops.flatMap((l, i) => {
    if (depth[i]! % 2) return [];
    const holes = loops.filter((m, j) => depth[j] === depth[i]! + 1 && m[0] && insideLoops(m[0], [l]));
    return [[l, ...holes]];
  });
}

export function triangulate(group: readonly Vec[][]): { coords: number[]; indices: number[] } {
  const o = group[0]![0]!;
  const coords: number[] = [];
  const holes: number[] = [];
  group.forEach((loop, i) => {
    if (i) holes.push(coords.length / 2);
    for (const p of loop) coords.push(p.x - o.x, p.y - o.y);
  });
  const indices = Array.from(earcut(coords, holes));
  for (let i = 0; i < coords.length; i += 2) { coords[i]! += o.x; coords[i + 1]! += o.y; }
  return { coords, indices };
}

const flatLoop = (l: Path, tol: number): Vec[] => {
  const pts = flattenPath({ pts: l.pts, closed: true }, tol);
  if (pts.length > 1) pts.pop();
  return pts;
};

function drawHatch(e: HatchEnt, opt: DisplayOptions, sink: Sink, style: Style, plain: (pts: readonly Vec[]) => void): void {
  const loops = e.loops.filter((l) => pathCurves(l).length).map((l) => flatLoop(l, opt.px * FLATNESS));
  const families = e.lines ?? (HATCHES[e.pattern] ?? HATCHES['ANSI31']!).lines;
  const tightest = Math.min(...families.map((l) => l.dy)) * e.scale;
  const solid = !families.length;
  if (solid || (!opt.exact && tightest < opt.px * 2.5)) {
    for (const g of groupLoops(loops)) {
      const { coords, indices } = triangulate(g);
      sink.fill(coords, indices, style, !solid);
    }
    return;
  }
  for (const f of families) {
    const a = f.angle + e.angle;
    const c = Math.cos(a);
    const s = Math.sin(a);
    // Układ wzoru: x wzdłuż linii, y w poprzek.
    const local = loops.map((l) => l.map((p) => v(p.x * c + p.y * s, -p.x * s + p.y * c)));
    const spacing = f.dy * e.scale;
    const bx = Math.cos(e.angle) * f.x * e.scale - Math.sin(e.angle) * f.y * e.scale;
    const by = Math.sin(e.angle) * f.x * e.scale + Math.cos(e.angle) * f.y * e.scale;
    const ox = bx * c + by * s;
    const oy = -bx * s + by * c;
    let lo = Infinity;
    let hi = -Infinity;
    for (const l of local) for (const p of l) { lo = Math.min(lo, p.y); hi = Math.max(hi, p.y); }
    const first = Math.ceil((lo - oy) / spacing);
    const last = Math.floor((hi - oy) / spacing);
    if (last - first > MAX_HATCH_LINES) continue;
    for (let i = first; i <= last; i++) {
      const y = oy + i * spacing;
      for (const [x0, x1] of scanline(y, local)) {
        const out = (p: number, q: number) => plain([v(p * c - y * s, p * s + y * c), v(q * c - y * s, q * s + y * c)]);
        if (!f.dashes.length) { out(x0, x1); continue; }
        const period = f.dashes.reduce((t, d) => t + Math.abs(d), 0) * e.scale;
        if ((x1 - x0) / period > MAX_DASHES) { out(x0, x1); continue; }
        let x = ox + i * f.dx * e.scale;
        x += Math.floor((x0 - x) / period) * period;
        while (x < x1) {
          for (const d of f.dashes) {
            const n = x + Math.abs(d) * e.scale;
            if (d > 0 && n > x0 && x < x1) out(Math.max(x, x0), Math.min(n, x1));
            x = n;
          }
        }
      }
    }
  }
}

