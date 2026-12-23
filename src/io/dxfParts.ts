import { type PVertex, curvesToPath, seg } from '../geometry/curves';
import { type Vec, DEG, add, angleOf, cross, dist, mul, norm, perp, sub } from '../geometry/vec';
import { textWidth } from '../document/strokeFont';
import type { Draft, HatchLine } from '../document/types';

/** Składanie obiektów, które w DXF są listą powtarzających się kodów, a w programie zwykłą geometrią. */

export interface Tag { code: number; value: string }

export function toNum(s: string, def: number): number {
  const n = Number(s.trim().replace(',', '.'));
  return Number.isFinite(n) ? n : def;
}

const line = (a: Vec, b: Vec): Draft => ({ type: 'line', a, b });
const polyline = (pts: readonly PVertex[], closed = false): Draft => ({ type: 'polyline', pts, closed });

/** Trójkątny grot na końcu tip, skierowany od punktu from. */
export function arrowhead(tip: Vec, from: Vec, size: number): Draft[] {
  if (!(size > 0) || dist(tip, from) < size * 0.5) return [];
  const u = norm(sub(from, tip));
  const back = add(tip, mul(u, size));
  const side = mul(perp(u), size / 6);
  return [{ type: 'hatch', pattern: 'SOLID', scale: 1, angle: 0, loops: [{ closed: true, pts: [tip, add(back, side), sub(back, side)] }] }];
}

/** Zawija akapity do szerokości width (w jednostkach rysunku); słowa dłuższe od wiersza zostają całe. */
export function wrapText(text: string, width: number, h: number, factor: number): string {
  if (!(width > 0)) return text;
  const max = (width / (h * factor)) * 1.001;
  return text.split('\n').flatMap((paragraph) => {
    const out: string[] = [];
    let row = '';
    for (const word of paragraph.split(' ')) {
      const next = row ? `${row} ${word}` : word;
      if (row && textWidth(next) > max) { out.push(row); row = word; } else row = next;
    }
    out.push(row);
    return out;
  }).join('\n');
}

/** Definicja wzoru zapisana w kreskowaniu, sprowadzona do skali 1 i kąta 0. */
export function hatchPattern(tags: readonly Tag[], scale: number, angle: number): HatchLine[] {
  let i = tags.findIndex((t) => t.code === 78);
  if (i < 0) return [];
  const count = Math.min(200, toNum(tags[i]!.value, 0));
  const out: HatchLine[] = [];
  const [c, s] = [Math.cos(-angle) / scale, Math.sin(-angle) / scale];
  for (i++; i < tags.length && out.length < count; ) {
    if (tags[i]!.code !== 53) { i++; continue; }
    const world = toNum(tags[i++]!.value, 0) * DEG;
    const get = (code: number): number => { while (i < tags.length && tags[i]!.code !== code && tags[i]!.code !== 53) i++; return i < tags.length && tags[i]!.code === code ? toNum(tags[i++]!.value, 0) : 0; };
    const base = { x: get(43), y: get(44) };
    const off = { x: get(45), y: get(46) };
    const n = Math.min(64, get(79));
    const dashes: number[] = [];
    for (let k = 0; k < n; k++) dashes.push(get(49) / scale);
    const u = { x: Math.cos(world), y: Math.sin(world) };
    let dx = (off.x * u.x + off.y * u.y) / scale;
    let dy = cross(u, off) / scale;
    if (dy < 0) { dx = -dx; dy = -dy; }
    if (dy > 1e-9) out.push({ angle: world - angle, x: base.x * c - base.y * s, y: base.x * s + base.y * c, dx, dy, dashes });
  }
  return out;
}

/** Multilinia: każdy element to polilinia odsunięta od osi wzdłuż dwusiecznych narożników. */
export function multiline(tags: readonly Tag[], closed: boolean): Draft[] {
  const pts: { p: { x: number; y: number }; m: { x: number; y: number }; offsets: number[] }[] = [];
  let want = false;
  for (const { code, value } of tags) {
    const n = toNum(value, 0);
    if (code === 11) pts.push({ p: { x: n, y: 0 }, m: { x: 0, y: 0 }, offsets: [] });
    const v = pts[pts.length - 1];
    if (!v) continue;
    if (code === 21) v.p.y = n;
    else if (code === 13) v.m.x = n;
    else if (code === 23) v.m.y = n;
    else if (code === 74) { want = n > 0; if (!want) v.offsets.push(0); }
    // Pierwszy parametr elementu to jego odległość od osi, dalsze opisują przerwy w kreskach.
    else if (code === 41 && want) { v.offsets.push(n); want = false; }
  }
  if (pts.length < 2) return [];
  return Array.from({ length: Math.min(32, pts[0]!.offsets.length) }, (_, k) => polyline(pts.map((v) => add(v.p, mul(v.m, v.offsets[k] ?? 0))), closed));
}

/** Odnośnik wielokrotny: linie z grotem, półka i tekst z zapisanego kontekstu. */
export function multileader(tags: readonly Tag[], plain: (raw: string) => string): Draft[] {
  const out: Draft[] = [];
  const from = tags.findIndex((t) => t.code === 300 && t.value.startsWith('CONTEXT_DATA'));
  if (from < 0) return out;
  let arrow = 0;
  const label = { text: '', x: 0, y: 0, dx: 1, dy: 0, h: 0, width: 0, align: 1 };
  let leader: { end: Vec; dir: Vec; reach: number; lines: Vec[][] } | null = null;
  let inLine = false;
  for (let i = from + 1; i < tags.length; i++) {
    const { code, value } = tags[i]!;
    const n = toNum(value, 0);
    const y = () => (tags[i + 1]?.code === code + 10 ? toNum(tags[i + 1]!.value, 0) : 0);
    if (code === 301) break;
    if (code === 302) { leader = { end: { x: 0, y: 0 }, dir: { x: 1, y: 0 }, reach: 0, lines: [] }; continue; }
    if (leader) {
      if (code === 304) { inLine = true; leader.lines.push([]); }
      else if (code === 305) inLine = false;
      else if (code === 10) { if (inLine) leader.lines[leader.lines.length - 1]!.push({ x: n, y: y() }); else leader.end = { x: n, y: y() }; }
      else if (code === 11 && !inLine) leader.dir = { x: n, y: y() };
      else if (code === 40 && !inLine) leader.reach = n;
      else if (code === 303) {
        const shelf = add(leader.end, mul(leader.dir, leader.reach));
        for (const pts of leader.lines) {
          if (!pts.length) continue;
          const path = [...pts, leader.end, ...(leader.reach > 0 ? [shelf] : [])].filter((p, k, all) => k === 0 || dist(p, all[k - 1]!) > 1e-9);
          if (path.length > 1) out.push(polyline(path), ...arrowhead(path[0]!, path[1]!, arrow));
        }
        leader = null;
      }
      continue;
    }
    if (code === 140) arrow = n;
    else if (code === 41) label.h = n;
    else if (code === 304) label.text = plain(value);
    else if (code === 12) { label.x = n; label.y = y(); }
    else if (code === 13) { label.dx = n; label.dy = y(); }
    else if (code === 43) label.width = n;
    else if (code === 171) label.align = n;
  }
  if (label.text.trim() && label.h > 0) {
    out.push({
      type: 'text', p: { x: label.x, y: label.y }, h: label.h, rot: angleOf({ x: label.dx, y: label.dy }), va: 'top',
      ha: label.align === 2 ? 'center' : label.align === 3 ? 'right' : 'left', text: wrapText(label.text, label.width, label.h, 1),
    });
  }
  return out;
}

/** Siatka M × N punktów jako linie wzdłuż obu kierunków. */
export function meshGrid(pts: readonly Vec[], m: number, n: number, closedM: boolean, closedN: boolean): Draft[] {
  if (m < 2 || n < 2 || pts.length < m * n || m * n > 100000) return [];
  const at = (i: number, j: number): Vec => pts[i * n + j]!;
  return [
    ...Array.from({ length: m }, (_, i) => polyline(Array.from({ length: n }, (_, j) => at(i, j)), closedN)),
    ...Array.from({ length: n }, (_, j) => polyline(Array.from({ length: m }, (_, i) => at(i, j)), closedM)),
  ];
}

/** Ściany wskazujące wierzchołki od 1; ujemny numer oznacza niewidoczną krawędź. Wspólne krawędzie rysują się raz. */
export function faceEdges(pts: readonly Vec[], faces: readonly (readonly number[])[]): Draft[] {
  const seen = new Set<string>();
  const out: Draft[] = [];
  for (const f of faces) {
    const loop = f.filter((k) => k !== 0);
    loop.forEach((k, i) => {
      if (k < 0) return;
      const j = Math.abs(loop[(i + 1) % loop.length]!);
      const [a, b] = [pts[k - 1], pts[j - 1]];
      const key = k < j ? `${k}/${j}` : `${j}/${k}`;
      if (!a || !b || seen.has(key) || dist(a, b) === 0) return;
      seen.add(key);
      out.push(line(a, b));
    });
  }
  return out;
}

/** Łamana z punktów rzutu; używana, gdy płaszczyzna obiektu jest widziana z boku. */
export const flatDraft = (pts: readonly Vec[]): Draft | null => {
  const path = curvesToPath(pts.slice(1).map((p, i) => seg(pts[i]!, p)).filter((s) => dist(s.a, s.b) > 0), false);
  return path.pts.length > 1 ? { type: 'polyline', ...path } : null;
};

/** Osie układu obiektu (OCS) dla normalnej n według reguły „dowolnej osi” z opisu DXF. */
export function objectAxes(n: { x: number; y: number; z: number }): { ax: Vec; ay: Vec; n: Vec } {
  const l = Math.hypot(n.x, n.y, n.z) || 1;
  const [x, y, z] = [n.x / l, n.y / l, n.z / l];
  const raw = Math.abs(x) < 1 / 64 && Math.abs(y) < 1 / 64 ? [z, 0, -x] : [-y, x, 0];
  const k = Math.hypot(raw[0]!, raw[1]!, raw[2]!) || 1;
  const [ax, ay, az] = raw.map((c) => c / k) as [number, number, number];
  return { ax: { x: ax, y: ay }, ay: { x: y * az - z * ay, y: z * ax - x * az }, n: { x, y } };
}

