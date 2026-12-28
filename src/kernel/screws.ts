import type { TopoDS_Shape } from 'replicad-opencascadejs';
import { type Frame, cross3, dot3 } from '../document/looks';
import { moveFeature } from '../document/features';
import { THREADS, coreOf, headOf, threadedPart } from '../document/screws';
import type { Feature, ScrewMark, Shape } from '../document/types';
import type { Vec3 } from '../geometry/mat3d';
import { TAU, type Vec, polar, v } from '../geometry/vec';
import type { Holes } from './holes';
import { KernelError, type Placed } from './protocol';

/** Śruby z norm: trzon z fazą na końcu, łeb i gniazdo. Gwint nie jest wycięty, tylko zapisany, tak jak na każdym czopie. */
export class ScrewMaker {
  constructor(private readonly h: Holes) {}

  make(mark: ScrewMark, k: number): Shape {
    const thread = THREADS.find((t) => t.name === mark.size);
    const head = headOf(mark.norm, mark.size);
    if (!thread || !head) throw new KernelError(`Norma ${mark.norm} nie ma śruby ${mark.size}`);
    const sunk = mark.norm === 'ISO 10642';
    const [r, core, l] = [thread.d / 2, coreOf(thread), mark.length];
    const shank = sunk ? l - head.h : l;
    if (!(shank > r)) throw new KernelError('Śruba jest za krótka na swój łeb');
    const slope = (thread.d - core) / 2;
    const pts: Vec[] = [v(0, -l), v(r - slope, -l), v(r, -l + slope), v(r, sunk ? -head.h : 0)];
    if (sunk) pts.push(v(head.d / 2, 0), v(0, 0));
    else if (head.socket) pts.push(v(head.d / 2, 0), v(head.d / 2, head.h), v(0, head.h));
    else pts.push(v(0, 0));
    let body = this.turned(pts, k);
    const top = sunk ? 0 : head.h;
    if (head.socket) body = this.h.cut(body, [this.hexagon(head.socket.s, top - head.socket.t, top + 1, k)]);
    else {
      // Łeb sześciokątny ma naroża ścięte stożkiem 30°.
      const [flat, corner] = [head.d * 0.475, head.d / Math.sqrt(3) + 0.1];
      const cone = this.turned([v(0, -1), v(corner, -1), v(corner, head.h - (corner - flat) * Math.tan(Math.PI / 6)), v(flat, head.h), v(0, head.h)], k);
      body = this.h.cut(body, [this.h.cut(this.hexagon(head.d, 0, head.h, k), [cone], 'BRepAlgoAPI_Common')], 'BRepAlgoAPI_Fuse');
    }
    const b = mark.norm === 'ISO 4017' ? Infinity : threadedPart(thread.d);
    const f: Feature = { kind: 'stud', at: { x: 0, y: 0, z: -l * k }, dir: { x: 0, y: 0, z: 1 }, d: thread.d * k, depth: shank * k, thread: { name: thread.name, d: thread.d * k, core: core * k, length: shank > b + thread.pitch ? b * k : null } };
    const out = this.h.finish(body, [f]);
    return { ...out, screw: { norm: mark.norm, size: mark.size, length: mark.length } };
  }

  /** Bryła obrotowa o osi z; x to promień, y wysokość. */
  private turned(pts: readonly Vec[], k: number): TopoDS_Shape {
    const { oc, s } = this.h.k;
    const face = this.h.k.face({ outer: { closed: true, pts: pts.map((p) => v(p.x * k, p.y * k)) }, holes: [] });
    const axis = s.use(new oc.gp_Ax1(this.h.k.point(0, 0, 0), s.use(new oc.gp_Dir(0, 1, 0))));
    return this.h.k.moved(s.use(s.use(new oc.BRepPrimAPI_MakeRevol(face, axis, TAU, false)).Shape()), [1, 0, 0, 0, 0, 1, 0, -1, 0, 0, 0, 0]);
  }
  private hexagon(s: number, z0: number, z1: number, k: number): TopoDS_Shape {
    const { k: r } = this.h;
    const face = r.face({ outer: { closed: true, pts: Array.from({ length: 6 }, (_, i) => polar(v(0, 0), (i * TAU) / 6, (s / Math.sqrt(3)) * k)) }, holes: [] });
    return r.moved(r.s.use(r.s.use(new r.oc.BRepPrimAPI_MakePrism(face, r.s.use(new r.oc.gp_Vec(0, 0, (z1 - z0) * k)))).Shape()), [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, z0 * k]);
  }
}

const shankOf = (p: Placed): Feature | null => { const f = p.screw && p.features?.find((x) => x.kind === 'stud'); return f ? moveFeature(f, p.m) : null; };
/**
 * Jak pokazać śrubę na przekroju: wzdłuż osi stoi cała (ISO 128), a gdy jej oś jest przed płaszczyzną, znika razem z odciętą częścią.
 * null: tnie się ją jak każdą inną bryłę.
 */
export function throughAxis(p: Placed, frame: Frame, cut: Vec3): 'whole' | 'gone' | null {
  const f = shankOf(p);
  if (!f || Math.abs(dot3(f.dir, frame.back)) > 1e-3) return null;
  const front = dot3(f.at, frame.back) - dot3(cut, frame.back);
  return front > f.d * 0.25 ? 'gone' : 'whole';
}
/** Gwint otworu bez części, w której siedzi śruba: tam rysuje się tylko ją (ISO 6410). null, gdy śruba zajmuje cały. */
export function belowScrew(f: Feature, screws: readonly Feature[]): Feature | null {
  if (f.kind !== 'hole' || !f.thread) return f;
  const base = f.head?.kind === 'bore' ? f.head.depth : 0;
  const whole = f.reach ?? f.depth ?? 0;
  const end = f.thread.length === null ? whole : Math.min(base + f.thread.length, whole);
  let from = base || (f.lead ?? 0);
  for (const s of screws) {
    const d = { x: s.at.x - f.at.x, y: s.at.y - f.at.y, z: s.at.z - f.at.z };
    const off = cross3(d, f.dir);
    // Czop śruby zaczyna się na jej końcu i biegnie w stronę łba, czyli na zewnątrz otworu.
    if (Math.abs(s.d - f.thread.d) > f.thread.d * 1e-3 || dot3(s.dir, f.dir) > -1 + 1e-6 || Math.hypot(off.x, off.y, off.z) > f.d * 0.05) continue;
    from = Math.max(from, dot3(d, f.dir));
  }
  if (from <= (base || (f.lead ?? 0))) return f;
  if (from >= end - f.thread.d * 1e-3) return null;
  const { head: _, ...rest } = f;
  return { ...rest, lead: from, thread: { ...f.thread, length: f.thread.length === null ? null : end } };
}
