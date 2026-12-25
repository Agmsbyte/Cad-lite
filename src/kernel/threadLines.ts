import { along } from '../document/features';
import { type Frame, dot3, project } from '../document/looks';
import type { Feature } from '../document/types';
import { type Curve, arc, seg } from '../geometry/curves';
import type { Vec3 } from '../geometry/mat3d';

export interface ThreadLines { visible: Curve[]; hidden: Curve[]; /** Grube linie końca gwintu. */ ends: { visible: Curve[]; hidden: Curve[] } }

const push = (p: Vec3, d: Vec3, k: number): Vec3 => ({ x: p.x + d.x * k, y: p.y + d.y * k, z: p.z + d.z * k });

/** Dzieli odcinek 0–1 w miejscach, w których zmienia się widoczność. */
function split(seen: (t: number) => boolean, steps: number): { a: number; b: number; on: boolean }[] {
  const at = Array.from({ length: steps }, (_, i) => (i + 0.5) / steps);
  const states = at.map(seen);
  const out: { a: number; b: number; on: boolean }[] = [];
  let from = 0;
  for (let i = 1; i < steps; i++) {
    if (states[i] === states[i - 1]) continue;
    let [lo, hi] = [at[i - 1]!, at[i]!];
    for (let k = 0; k < 24; k++) { const m = (lo + hi) / 2; if (seen(m) === states[i - 1]) lo = m; else hi = m; }
    out.push({ a: from, b: hi, on: states[i - 1]! });
    from = hi;
  }
  out.push({ a: from, b: 1, on: states[steps - 1]! });
  return out;
}

/**
 * Gwinty rysowane umownie według ISO 6410: cienka linia na średnicy zewnętrznej otworu albo na rdzeniu wałka,
 * w widoku wzdłuż osi trzy czwarte okręgu. slack to dokładność siatki, o którą odsuwamy punkty od powierzchni.
 */
export function threadLines(features: readonly Feature[], frame: Frame, covered: (p: Vec3) => boolean, slack: number, cut?: Vec3): ThreadLines {
  const out: ThreadLines = { visible: [], hidden: [], ends: { visible: [], hidden: [] } };
  const { back } = frame;
  const level = cut ? dot3(cut, back) : Infinity;
  for (const f of features) {
    if (!f.thread) continue;
    const inner = f.kind === 'hole';
    const [R, thin] = [f.thread.d / 2, (inner ? f.thread.d : f.thread.core) / 2];
    // Zakres gwintu na osi, licząc od wejścia; otwór na wylot zna swoją długość z walca.
    const base = f.head?.kind === 'bore' ? f.head.depth : 0;
    const from = base || (f.lead ?? 0);
    const spans = [[from, f.reach ?? f.depth ?? 0] as const, ...(f.walls ?? [])];
    const whole = spans.at(-1)![1];
    const to = f.thread.length === null ? whole : Math.min(base + f.thread.length, whole);
    if (!(to > from)) continue;
    const facing = dot3(f.dir, back);
    const put = (seen: boolean, c: Curve, end = false) => (end ? out.ends : out)[seen ? 'visible' : 'hidden'].push(c);

    if (Math.abs(facing) > 1 - 1e-6) {
      const [h0, h1] = [dot3(along(f, from), back), dot3(along(f, to), back)];
      const [low, high] = [Math.min(h0, h1), Math.min(Math.max(h0, h1), level)];
      if (high <= low + slack) continue;
      const mid = push(along(f, from), back, high - h0 + slack * 3);
      const o = project(frame, f.at);
      const [a0, sweep] = [(100 * Math.PI) / 180, 1.5 * Math.PI];
      const on = (t: number): Vec3 => { const a = a0 + sweep * t; return push(push(mid, frame.right, thin * Math.cos(a)), frame.up, thin * Math.sin(a)); };
      for (const p of split((t) => !covered(on(t)), 48)) put(p.on, arc(o, thin, a0 + sweep * p.a, sweep * (p.b - p.a)));
      continue;
    }
    if (Math.abs(facing) > 1e-6) continue;
    const deep = dot3(f.at, back);
    // Oś w odciętej części: z gwintu zostałby najwyżej skrawek, którego norma nie każe rysować.
    if (deep > level + slack) continue;
    const { dir } = f;
    const side: Vec3 = { x: back.y * dir.z - back.z * dir.y, y: back.z * dir.x - back.x * dir.z, z: back.x * dir.y - back.y * dir.x };
    /** Punkt widać, gdy nic go nie zasłania; gwint na wałku ocenia się po powierzchni wałka tuż przed nim. */
    const seen = (p: Vec3, off: number) => !covered(push(p, back, slack * 3)) || (!inner && !covered(push(p, back, Math.sqrt(Math.max(0, R * R - off * off)) + slack * 3)));
    // Otwór przez kilka ścian: w przerwach między nimi gwintu nie ma.
    for (const [a, b] of spans) for (const s of [-1, 1]) {
      const last = Math.min(b, to);
      if (last <= a + 1e-9) continue;
      const p = (t: number) => push(along(f, a + (last - a) * t), side, s * thin);
      for (const part of split((t) => seen(p(t), thin), 48)) put(part.on, seg(project(frame, p(part.a)), project(frame, p(part.b))));
    }
    // Koniec gwintu rysuje się tylko tam, gdzie walec idzie dalej.
    if (spans.some(([a, b]) => to > a && to < b - slack)) {
      const p = (t: number) => push(along(f, to), side, R * (2 * t - 1));
      for (const part of split((t) => seen(p(t), R * (2 * t - 1)), 48)) put(part.on, seg(project(frame, p(part.a)), project(frame, p(part.b))), true);
    }
  }
  return out;
}
