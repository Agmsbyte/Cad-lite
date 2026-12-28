import { withIds } from '../document/features';
import { cross3, dot3 } from '../document/looks';
import type { Cover, CoverBolts, Feature, Shape } from '../document/types';
import { I3, type Vec3 } from '../geometry/mat3d';
import { BoltedLids, placed, scaled } from './bolts';
import type { Holes } from './holes';
import { Lids } from './lids';
import { type Bolts, type FitNote, type Job, type JobResult, KernelError, type Lid, type Placed } from './protocol';
import type { Shells } from './shells';

type RefitJob = Extract<Job, { op: 'refit' }>;
const near = (a: number, b: number) => Math.abs(a - b) <= Math.abs(b) * 1e-4;
const offAxis = (a: Feature, b: Feature): number => { const d = { x: b.at.x - a.at.x, y: b.at.y - a.at.y, z: b.at.z - a.at.z }; const c = cross3(d, a.dir); return Math.hypot(c.x, c.y, c.z); };
const sizeOf = (p: Placed): number => Math.hypot(p.m[0], p.m[1], p.m[2]);

/**
 * Skorupa i pokrywy, które na niej leżą, zmieniane razem. Pokrywa ma ten sam układ co skorupa, więc wszystko liczy się w nim,
 * a to, że ktoś odsunął pokrywę na bok, niczego nie zmienia.
 */
export class Refits {
  private readonly lids: Lids;
  private readonly bolted: BoltedLids;
  constructor(private readonly h: Holes, private readonly shells: Shells) { this.lids = new Lids(h, shells); this.bolted = new BoltedLids(h, shells, this.lids); }

  refit(job: RefitJob): JobResult {
    const size = sizeOf(job.a);
    const local = (p: Placed): Placed => ({ ...p, m: I3 });
    const a = local(job.a);
    const lids = job.lids.map(local);
    const t = job.t === undefined ? undefined : job.t / size;
    const lid: Lid | undefined = job.lid && { plate: job.lid.plate / size, height: job.lid.height / size, width: job.lid.width / size, gap: job.lid.gap / size };
    const bolts = job.bolts ? scaled(job.bolts, 1 / size) : job.bolts;
    this.shells.thinnest = null;
    const done = (shell: Shape, tops: readonly Shape[], extra: Partial<JobResult> = {}): JobResult => {
      const least = this.shells.thinnest;
      return { shapes: [shell, ...tops], ...extra, ...(least !== null && { least: least * size }) };
    };
    const odd = job.lids.some((x) => !near(sizeOf(x), size)) ? 'Pokrywa jest w innej skali niż skorupa' : lids.some((x) => !x.cover) ? 'Ta bryła nie jest pokrywą' : null;
    if (odd && t === undefined) throw new KernelError(odd);
    const why: string[] = odd ? [odd] : [];
    // Najpierw wszystko razem. Przy nowej grubości, gdy to się nie uda, śruby zostają na miejscu, a w ostateczności zmienia się sama skorupa.
    if (!odd) {
      const first = this.attempt(() => this.all(a, lids, { t, lid, bolts }), why, t === undefined);
      if (first) return done(first.shell, first.tops, first.notes.length ? { notes: first.notes } : {});
    }
    const shell = this.shells.changed(a, t!);
    if (!odd && lids.some((x) => x.cover!.bolts)) {
      const second = this.attempt(() => this.all(placed(shell, I3), lids, { still: true }), [], false);
      if (second) return done(shell, second.tops, { notes: second.notes, failed: { what: 'bolts', why: why[0]! } });
    }
    return done(shell, lids.map((x) => this.whole(x)), { failed: { what: 'lid', why: why[0]! } });
  }

  /** Cały kształt bryły, której nic nie zmieniło; do silnika trafia sama dokładna geometria, bez siatki. */
  private whole(p: Placed): Shape {
    return this.shells.kept(p, this.h.finish(this.h.k.load(p.brep), withIds(p.features ?? [])));
  }
  private attempt<T>(make: () => T, why: string[], strict: boolean): T | null {
    try { return make(); } catch (e) { if (strict || !(e instanceof KernelError)) throw e; why.push(e.message); return null; }
  }

  /** still: śruby zostają tam, gdzie są, a rant tylko je omija. */
  private all(a: Placed, lids: readonly Placed[], { t, lid, bolts, still }: { t?: number | undefined; lid?: Lid | undefined; bolts?: Bolts | null | undefined; still?: boolean }): { shell: Shape; tops: Shape[]; notes: FitNote[] } {
    const notes = new Set<FitNote>();
    let shell = a;
    let made: Shape | null = null;
    const now = (x: Shape) => { made = x; shell = placed(x, I3); };
    const next = lids.map((b): { b: Placed; bolts: Bolts | null } => {
      const own = b.cover!.bolts;
      if (!own || still) return { b, bolts: bolts ?? null };
      // Śruby poprawiane ręcznie zostają, chyba że właśnie chodzi o ich zmianę.
      if (bolts === undefined && !this.intact(shell, b, own)) { notes.add('hand'); return { b, bolts: null }; }
      const less = (p: Placed, ids: readonly number[], mine: (f: Feature) => boolean): Shape | null => {
        const drop = withIds(p.features ?? []).filter((f) => ids.includes(f.id!) && mine(f)).map((f) => f.id!);
        return drop.length ? this.shells.kept(p, this.h.drill(p, undefined, [], drop)) : null;
      };
      const bare = less(shell, own.posts, (f) => f.kind === 'boss' || !!f.thread);
      if (bare) now(bare);
      const top = less(b, own.holes, (f) => f.kind === 'hole');
      const { bolts: _, ...cover } = b.cover!;
      return { b: { ...(top ? placed(top, I3) : b), cover }, bolts: bolts === undefined ? own : bolts };
    });
    if (t !== undefined) now(this.shells.changed(shell, t));
    const tops = next.map(({ b, bolts: want }): Shape => {
      const { plate, height, width, gap } = b.cover!;
      const fit = this.lids.refit(shell, b, lid ?? { plate, height, width, gap });
      for (const n of fit.notes) notes.add(n);
      const kept: Cover = { ...fit.shape.cover!, ...(b.cover!.bolts && { bolts: b.cover!.bolts }) };
      const top: Shape = { ...fit.shape, cover: kept };
      if (!want) return top;
      const [s, l] = this.bolted.join(shell, placed(top, I3), want);
      now(s);
      return l;
    });
    return { shell: made ?? this.whole(a), tops, notes: [...notes] };
  }

  /** Czy śruby są takie, jak je zrobiono: wszystkie na miejscu, tych samych rozmiarów i w jednej osi z otworami? */
  private intact(a: Placed, b: Placed, own: CoverBolts): boolean {
    const [inShell, inLid] = [withIds(a.features ?? []).filter((f) => own.posts.includes(f.id!)), withIds(b.features ?? []).filter((f) => own.holes.includes(f.id!))];
    const [posts, taps] = [inShell.filter((f) => f.kind === 'boss'), inShell.filter((f) => f.thread)];
    const n = own.holes.length;
    const line = (f: Feature, l: readonly Feature[]) => l.some((g) => offAxis(f, g) < own.post * 1e-3 && Math.abs(Math.abs(dot3(f.dir as Vec3, g.dir)) - 1) < 1e-6);
    return n > 0 && posts.length === n && taps.length === n && inLid.length === n
      && posts.every((f) => near(f.d, own.post) && line(f, taps)) && taps.every((f) => f.thread!.name === own.tap.thread!.name && near(f.d, own.tap.d) && line(f, inLid))
      && inLid.every((f) => near(f.d, own.hole.d) && f.head?.kind === own.hole.head?.kind && (!f.head || near(f.head.d, own.hole.head!.d)));
  }
}
