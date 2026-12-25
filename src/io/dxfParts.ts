import { type PVertex, curvesToPath, seg } from '../geometry/curves';
import { type Vec, DEG, add, angleOf, cross, dist, mul, norm, perp, sub } from '../geometry/vec';
import { wrapText } from '../document/strokeFont';
import { GEO, ringed } from '../document/gtol';
import type { Draft, FrameRow, GeoKind, HatchLine, Shape } from '../document/types';
import type { Vec3 } from '../geometry/mat3d';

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
/** Dane, z których da się złożyć odnośnik: groty, początek półki i jej kierunek. */
export interface LeaderParts { tips: Vec[]; at: Vec; side: number; arrow: number }

export function multileader(tags: readonly Tag[], plain: (raw: string) => string): { drafts: Draft[]; parts: LeaderParts | null } {
  const out: Draft[] = [];
  const groups: LeaderParts[] = [];
  let odd = false;
  const from = tags.findIndex((t) => t.code === 300 && t.value.startsWith('CONTEXT_DATA'));
  if (from < 0) return { drafts: out, parts: null };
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
        // Załamana linia, pochyła półka i grupa z obu stron tekstu nie mają odpowiednika w naszym odnośniku.
        if (leader.lines.some((l) => l.length !== 1) || !leader.lines.length || Math.abs(leader.dir.y) > 1e-6) odd = true;
        else groups.push({ tips: leader.lines.map((l) => l[0]!), at: leader.end, side: Math.sign(leader.dir.x), arrow: 0 });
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
  return { drafts: out, parts: !odd && groups.length === 1 ? { ...groups[0]!, arrow } : null };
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

/** Ściany siatki M × N, z numerami wierzchołków od 1. */
export function gridFaces(m: number, n: number, closedM: boolean, closedN: boolean): number[][] {
  const out: number[][] = [];
  if (m < 2 || n < 2 || m * n > 100000) return out;
  for (let i = 0; i < (closedM ? m : m - 1); i++) for (let j = 0; j < (closedN ? n : n - 1); j++) {
    const [p, q] = [(i + 1) % m, (j + 1) % n];
    out.push([i * n + j + 1, p * n + j + 1, p * n + q + 1, i * n + q + 1]);
  }
  return out;
}

/**
 * Siatka ze ścian, osobna dla każdej spójnej grupy. Ujemny numer oznacza niewidoczną krawędź, jak w faceEdges.
 * Grupa leżąca w całości na z = 0 to zwykły rysunek, a nie bryła; numery jej ścian wracają w floor.
 */
export function meshShapes(pts: readonly Vec3[], faces: readonly (readonly number[])[]): { shapes: Shape[]; floor: number[] } {
  const size = pts.reduce((m, p) => Math.max(m, Math.abs(p.x), Math.abs(p.y), Math.abs(p.z)), 1e-9);
  // Punkty o tych samych współrzędnych to jeden wierzchołek, inaczej ściany 3DFACE nigdy by się nie stykały.
  const ids = new Map<string, number>();
  const same = pts.map((p, i) => { const k = `${p.x},${p.y},${p.z}`; if (!ids.has(k)) ids.set(k, i); return ids.get(k)!; });
  const parent = pts.map((_, i) => i);
  const root = (i: number): number => { while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!; return i; };
  const good = faces.map((f, id) => ({ id, f: f.filter((k) => k !== 0 && pts[Math.abs(k) - 1]) })).filter((x) => x.f.length > 2);
  for (const { f } of good) for (const k of f) parent[root(same[Math.abs(k) - 1]!)] = root(same[Math.abs(f[0]!) - 1]!);
  const groups = new Map<number, { pos: number[]; idx: number[]; edges: number[][]; seen: Set<string>; ids: number[] }>();
  for (const { f, id } of good) {
    const loop = f.map((k) => ({ i: same[Math.abs(k) - 1]!, shown: k > 0 }));
    const g0 = root(loop[0]!.i);
    let g = groups.get(g0);
    if (!g) groups.set(g0, g = { pos: [], idx: [], edges: [], seen: new Set(), ids: [] });
    g.ids.push(id);
    const base = g.pos.length / 3;
    for (const { i } of loop) g.pos.push(pts[i]!.x, pts[i]!.y, pts[i]!.z);
    for (let k = 1; k < loop.length - 1; k++) if (new Set([loop[0]!.i, loop[k]!.i, loop[k + 1]!.i]).size === 3) g.idx.push(base, base + k, base + k + 1);
    loop.forEach(({ i, shown }, k) => {
      const j = loop[(k + 1) % loop.length]!.i;
      const key = i < j ? `${i}/${j}` : `${j}/${i}`;
      if (!shown || i === j || g!.seen.has(key)) return;
      g!.seen.add(key);
      g!.edges.push([pts[i]!.x, pts[i]!.y, pts[i]!.z, pts[j]!.x, pts[j]!.y, pts[j]!.z]);
    });
  }
  const flat = (g: { pos: number[]; idx: number[] }) => !g.idx.length || g.pos.every((x, i) => i % 3 !== 2 || Math.abs(x) <= size * 1e-9);
  const all = [...groups.values()];
  return { shapes: all.filter((g) => !flat(g)).map(({ pos, idx, edges }) => ({ pos, idx, edges })), floor: all.filter(flat).flatMap((g) => g.ids) };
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

/** Znaki czcionki gdt.shx, które nie są symbolami rodzaju tolerancji. */
const GDT_MARKS: Record<string, string> = { n: 'Ø', m: ringed('M'), l: ringed('L'), s: ringed('S'), p: ringed('P') };

/**
 * Treść obiektu TOLERANCE: wiersze rozdziela ^J, komórki %%v. Kolejno: symbol, dwie tolerancje i trzy bazy.
 * rest to wiersze, które ramką nie są, np. wysokość wystającego pola tolerancji.
 */
export function toleranceRows(text: string): { rows: FrameRow[]; rest: string[] } {
  const kinds = new Map((Object.keys(GEO) as GeoKind[]).map((k) => [GEO[k].gdt, k]));
  const clean = (s: string) => s.replace(/\\F[^;]*;/gi, '').replace(/[{}]/g, '').trim();
  const rows: FrameRow[] = [];
  const rest: string[] = [];
  for (const line of text.split(/\^J/i)) {
    const [first = '', ...cells] = line.split(/%%v/i);
    const kind = kinds.get((/\\Fgdt[^;]*;\s*([a-z])/i.exec(first)?.[1] ?? '').toLowerCase());
    const [value = '', ...refs] = cells.map((c) => clean(c.replace(/\\Fgdt[^;]*;\s*([a-z])/gi, (_, l: string) => GDT_MARKS[l.toLowerCase()] ?? '')));
    if (kind && (value || refs.some(Boolean))) rows.push({ kind, value, refs: refs.filter(Boolean) });
    else { const t = clean(line.replace(/%%v/gi, ' ')).replace(/\s+/g, ' '); if (t) rest.push(t); }
  }
  return { rows, rest };
}
