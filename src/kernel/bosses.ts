import type { TopoDS_Shape } from 'replicad-opencascadejs';
import { localFeature, withIds } from '../document/features';
import { dot3 } from '../document/looks';
import { acrossOf, crosswise, girth, inSlot, insetAt, shapeAt, shapeOf, spanOf, toOutline } from '../document/pocket';
import type { Feature, Shape } from '../document/types';
import { pointAt, tangentAt } from '../geometry/curves';
import type { Vec3 } from '../geometry/mat3d';
import { type Vec, add, mul, norm, perp, v } from '../geometry/vec';
import { type Mesh, materialOf } from './cover';
import type { Holes, Side } from './holes';
import { Pockets } from './pockets';
import { Ribs, isRib } from './ribs';
import { type HoleSpec, type HoleSpot, KernelError, type Placed } from './protocol';

const walk = (p: Vec3, d: Vec3, t: number): Vec3 => ({ x: p.x + d.x * t, y: p.y + d.y * t, z: p.z + d.z * t });
const minus = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
export const isVoid = (f: Feature): boolean => f.kind === 'hole' || f.kind === 'pocket';

/**
 * Nadlewy: materiał, który rośnie od ściany bryły w kierunku dir na wysokość depth. Punkt at leży na tej ścianie.
 * Otwory należące do nadlewu idą z nim: zasypuje się je przed zmianą i wierci od nowa, gdy nadlew stoi już na miejscu.
 */
export class Bosses {
  private readonly ribs: Ribs;
  constructor(private readonly h: Holes) { this.ribs = new Ribs(h); }

  /** Stawia, zmienia i zdejmuje nadlewy. Miejsce z numerem zastępuje nadlew, który już jest. */
  raise(a: Placed, spec: HoleSpec | undefined, spots: readonly HoleSpot[], drop: readonly number[]): Shape {
    const { h } = this;
    const { k } = h;
    const shape = k.uncrooked(k.load(a.brep));
    const known = withIds(a.features ?? []);
    const old = (id: number): Feature => { const f = known.find((x) => x.id === id && x.kind === 'boss'); if (!f) throw new KernelError('Tego nadlewu nie ma już w bryle. Wskaż go jeszcze raz'); return f; };
    const next = spots.map(({ p, dir, id, u, tie, near }) => ({ near, f: localFeature({ d: spec!.d, depth: spec!.depth, kind: 'boss', at: p, dir, slot: { ...spec!.slot!, u: u! }, ...tie } as Feature, a.m), was: id === undefined ? null : old(id) }));
    for (const { f } of next) Ribs.check(f);
    if (spec && !(spec.depth !== null && spec.depth > 1e-9 && spec.slot?.loops?.length)) throw new KernelError('Nadlew potrzebuje obrysu i wysokości większej od zera');
    for (const { f } of next) Pockets.angle(f);
    const gone = [...drop.map(old), ...next.flatMap((n) => (n.was ? [n.was] : []))];
    const voids = known.filter(isVoid);
    const tol = Math.max(k.detail(shape).size * 1e-6, 1e-7) * 10;

    // Otwór wywiercony w czole nadlewu należy do niego. Otwór pod nowym nadlewem ma przejść przez niego dalej.
    const carried = next.flatMap(({ f, was }) => (was ? voids.filter((g) => this.on(was, g, tol)).map((g) => ({ g, f, was })) : []));
    const under = next.flatMap(({ f }) => (isRib(f) ? [] : voids).filter((g) => !carried.some((c) => c.g === g) && this.below(f, g)).map((g) => ({ g, f })));
    // Po zdjęciu nadlewu zostaje z otworu tylko to, co było pod nim.
    const cutoff = drop.map(old).flatMap((f) => voids.filter((g) => this.on(f, g, tol)).map((g) => ({ g, f })));
    let body = shape;
    let again: Feature[] = [];
    let closed = [...new Set([...carried, ...under, ...cutoff].map((x) => x.g))];
    if (closed.length) {
      try { ({ body, again } = h.fill(shape, closed, known.filter((f) => !closed.includes(f)), () => false)); } catch (e) {
        // Zdejmowany nadlew da się odciąć także razem z otworem.
        if (!next.length) closed = [];
        else if (carried.length) throw e;
        else throw new KernelError('Pod nadlewem jest otwór, którego nie da się przez niego przeprowadzić. Narysuj w obrysie okrąg nad otworem, żeby został odkryty');
      }
    }
    gone.forEach((f, i) => { body = this.strip(body, f, known.filter((x) => isVoid(x) && !closed.includes(x)), known.filter((x) => x.kind === 'boss' && !gone.slice(0, i + 1).includes(x)), a.hollow); });

    const seats = next.map(({ f, was, near }): { f: Feature; deep: number; merged: boolean } => (isRib(f) ? { ...this.ribs.seat(body, f, was ?? (near ? f : null), tol, known.filter((x) => !gone.includes(x))), merged: false } : this.seat(body, f, was ?? (near ? f : null), tol)));
    for (const { f } of seats) {
      const shut = isRib(f) && known.find((g) => isVoid(g) && !closed.includes(g) && this.ribs.blocks(f, g, tol));
      if (shut) throw new KernelError('Żebro zakryłoby otwór, który jest na jego drodze. Skróć je albo przesuń');
    }
    let out = body;
    if (seats.length) {
      const open = known.filter((g) => isVoid(g) && !closed.includes(g));
      const fused = h.cut(body, seats.flatMap(({ f, deep }) => (isRib(f) ? this.ribs.carved(f, deep, open) : [h.pocketTool(f, deep, f.depth!)])), 'BRepAlgoAPI_Fuse');
      const merged = k.unified(fused);
      out = k.isValid(merged) ? merged : fused;
      if (seats.some((x) => isRib(x.f))) out = k.roundedUp(out);
      if (!k.isValid(out) || h.solids(out).length > h.solids(body).length) throw new KernelError(seats.some((x) => isRib(x.f)) ? 'Żebra nie da się połączyć z bryłą w tym miejscu. Przesuń je odrobinę albo zmień wymiary' : 'Nadlew nie łączy się z bryłą. Sprawdź, czy obrys leży na jej ścianie');
      if (!(k.volume(out) > k.volume(body))) throw new KernelError('W tym miejscu jest już materiał, więc nadlew niczego by nie zmienił');
    }

    // Otwory z powrotem: niesione w nowym miejscu, a przykryte od czoła nadlewu.
    const [, far] = h.middle(body);
    const holes = new Map<Feature, { f: Feature; up: number; end: number | null }>();
    for (const g of again) holes.set(g, { f: g, up: g.d * 0.5, end: null });
    for (const { g, was, f } of carried) {
      const seat = seats[next.findIndex((n) => n.f === f)]!.f;
      const q = inSlot(was, g.at);
      const turn = (d: Vec3): Vec3 => { const [x, y, t] = [dot3(d, was.slot!.u), dot3(d, acrossOf(was)), dot3(d, was.dir)]; return walk(walk(walk({ x: 0, y: 0, z: 0 }, seat.slot!.u, x), acrossOf(seat), y), seat.dir, t); };
      const at = walk(walk(walk(seat.at, seat.slot!.u, q.x), acrossOf(seat), q.y), seat.dir, seat.depth!);
      holes.set(g, { f: { ...g, at, dir: turn(g.dir), ...(g.slot && { slot: { ...g.slot, u: turn(g.slot.u) } }) }, up: far, end: null });
    }
    for (const { g, f } of under) {
      const seat = seats[next.findIndex((n) => n.f === f)]!;
      const t = inSlot(seat.f, g.at).t;
      const facing = dot3(g.dir, seat.f.dir) < 0;
      // Wejście otworu na ścianie, na której stanął nadlew, przechodzi na jego czoło, a dno zostaje tam, gdzie było.
      if (facing && t <= tol && t >= -seat.deep - tol) holes.set(g, { f: { ...g, at: walk(g.at, seat.f.dir, seat.f.depth! - t), depth: g.depth === null ? null : g.depth + seat.f.depth! - t }, up: far, end: null });
      else holes.set(g, { f: g, up: g.d * 0.5, end: null });
    }
    const lost = new Set<Feature>();
    for (const { g, f } of cutoff) {
      if (!closed.includes(g)) continue;
      const left = this.lowered(out, g, f, far);
      if (left) holes.set(g, { f: left, up: g.d * 0.5, end: null }); else lost.add(g);
    }
    if (holes.size) out = this.redrill(out, [...holes.values()], far);

    const order = new Map(known.map((f, i) => [f.id, i]));
    const place = (f: Feature) => order.get(f.id) ?? Infinity;
    const fresh = (f: Feature): Feature => { const { reach: _, walls: _w, lead: _l, ...rest } = f; return rest; };
    const list = [
      ...known.filter((f) => !gone.includes(f) && !lost.has(f)).map((f) => (holes.has(f) ? fresh(holes.get(f)!.f) : f)),
      ...seats.map(({ f, merged }, i) => ({ ...f, ...(next[i]!.was && { id: next[i]!.was!.id! }), ...(merged && { merged: true as const }) })),
    ];
    const done = h.finish(out, list.sort((x, y) => (place(x) === place(y) ? 0 : place(x) - place(y))));
    const ribs = (l: readonly Feature[] = []) => l.filter(isRib).length;
    if (seats.some((x) => isRib(x.f)) && ribs(done.features) < ribs(list)) throw new KernelError('Żebro zlewa się w tym miejscu z inną ścianą albo z drugim żebrem. Przesuń je albo zmień kierunek');
    return done;
  }

  without(shape: TopoDS_Shape, known: readonly Feature[], gone: readonly Feature[]): TopoDS_Shape {
    return gone.reduce((body, f, i) => this.strip(body, f, known.filter(isVoid), known.filter((x) => x.kind === 'boss' && !gone.slice(0, i + 1).includes(x))), shape);
  }

  /** Otwór po zdjęciu nadlewu: zaczyna się na ścianie pod nim, a dno zostaje tam, gdzie było. null, gdy cały mieścił się w nadlewie. */
  private lowered(body: TopoDS_Shape, g: Feature, f: Feature, far: number): Feature | null {
    const line = { p: g.at, q: walk(g.at, g.dir, far * 2) };
    const less = this.h.inside(body, [line])[0]?.[0]?.[0];
    const tol = f.d * 1e-6;
    if (less === undefined || (g.depth !== null && g.depth - less <= tol)) return null;
    const { head, thread, ...rest } = g;
    const long = thread && (thread.length === null ? null : thread.length + (head?.kind === 'bore' ? head.depth : 0) - less);
    // Pogłębienie, które całe było w nadlewie, znika razem z nim; stożkowe zwęża się o tyle, o ile zostało ścięte.
    const seat = head && head.depth - less > tol ? { ...head, depth: head.depth - less, ...(head.kind === 'sink' && { d: head.d - 2 * less }) } : null;
    return { ...rest, at: walk(g.at, g.dir, less), depth: g.depth === null ? null : g.depth - less, ...(seat && { head: seat }), ...(thread && long !== undefined && (long === null || long > tol) && { thread: { ...thread, length: long === null ? null : long - (seat?.kind === 'bore' ? seat.depth : 0) } }) };
  }

  /** Otwór z wejściem na czole nadlewu, w całości w jego obrysie. */
  private on(f: Feature, g: Feature, tol: number): boolean {
    const q = inSlot(f, g.at);
    return dot3(g.dir, f.dir) < -1 + 1e-6 && Math.abs(q.t - f.depth!) < tol * 10 && toOutline(f, q.x, q.y) < -girth(g) * 0.499 - insetAt(f, f.depth!);
  }
  /** Otwór, który nadlew by zakrył: wchodzi od jego strony albo wychodzi w niej na wylot, w całości w jego obrysie. */
  private below(f: Feature, g: Feature): boolean {
    const q = inSlot(f, g.at);
    const way = dot3(g.dir, f.dir);
    return Math.abs(way) > 1 - 1e-6 && (way < 0 || g.depth === null) && toOutline(f, q.x, q.y) < -girth(g) * 0.499;
  }

  /** Wycina otwory od nowa. Otwór na wylot, który przechodził przez jedną ścianę, nie rusza następnych. */
  private redrill(body: TopoDS_Shape, list: readonly { f: Feature; up: number }[], far: number): TopoDS_Shape {
    const { h } = this;
    const walls = h.inside(body, list.map(({ f }) => ({ p: walk(f.at, f.dir, -f.d * 1e-3), q: walk(f.at, f.dir, far * 2) })));
    const tools = list.map(({ f, up }, i) => {
      // Kawałki, które się stykają, to jedna ściana.
      const joined = walls[i]!.reduce<[number, number][]>((l, w) => { const last = l.at(-1); if (last && w[0] - last[1] < f.d * 1e-3) last[1] = Math.max(last[1], w[1]); else l.push([w[0], w[1]]); return l; }, []);
      const [first, second] = joined;
      const end = f.depth ?? (f.walls || !first ? far * 2 : first[1] + (second ? (second[0] - first[1]) / 2 : far));
      return h.cutter(f, up, end);
    });
    return h.cut(body, tools);
  }

  /** Miejsce nadlewu na bryle: punkt na ścianie, zejście do krzywej powierzchni i to, czy nadlew wchodzi w gotowy materiał. */
  private seat(body: TopoDS_Shape, f: Feature, was: Feature | null, tol: number): { f: Feature; deep: number; merged: boolean } {
    const { h } = this;
    const [mid, far] = h.middle(body);
    const top = walk(f.at, f.dir, dot3(minus(mid, f.at), f.dir) + far + f.depth!);
    const here = dot3(minus(top, f.at), f.dir);
    const inward = walk({ x: 0, y: 0, z: 0 }, f.dir, -1);
    const s = shapeOf(f.slot!.loops!);
    const eps = Math.max(s.far * 1e-3, tol * 3);
    // Próbki tuż przy obrysie i w środku: mówią, jak daleko w dół jest powierzchnia i czy w ogóle tam jest.
    const rim = s.curves.flatMap((c) => [0.02, 0.35, 0.65, 0.98].map((t): Vec => { const [p, n] = [pointAt(c, t), mul(perp(norm(tangentAt(c, t))), eps)]; const q = add(p, n); return toOutline(f, q.x, q.y) < 0 ? q : add(p, mul(n, -1)); }));
    const [[x0, x1], [y0, y1]] = [spanOf(f, 1, 0), spanOf(f, 0, 1)];
    const grid = Array.from({ length: 25 }, (_, i) => v(x0 + ((x1 - x0) * ((i % 5) + 0.5)) / 5, y0 + ((y1 - y0) * (Math.floor(i / 5) + 0.5)) / 5)).filter((p) => toOutline(f, p.x, p.y) < 0 && Math.hypot(p.x, p.y) > eps);
    const across = acrossOf(f);
    // Każda linia musi być inna, bo silnik skleja powtórzone.
    const lines = [v(0, 0), ...rim.slice(0, 200), ...grid].map((p) => { const o = walk(walk(top, f.slot!.u, p.x), across, p.y); return { p: o, q: walk(o, inward, far * 3 + f.depth!) }; });
    const [axis, ...rest] = h.inside(body, lines);
    if (!axis?.length) throw new KernelError('W tym miejscu nie ma ściany, na której nadlew mógłby stanąć');
    // Nowy nadlew stoi na pierwszej ścianie od zewnątrz, a zmieniany na tej, na której stał.
    const level = (was ? axis.reduce((best, w) => (Math.abs(w[0] - here) < Math.abs(best[0] - here) - tol ? w : best)) : axis[0]!)[0];
    const hits = rest.map((l) => l.find((w) => w[1] - level > tol));
    const drops = hits.flatMap((w) => (w ? [Math.max(0, w[0] - level)] : []));
    let deep = Math.max(0, ...drops);
    if (deep <= tol * 10) deep = 0;
    else {
      if (hits.some((w) => !w)) throw new KernelError('Nadlew na krzywej ścianie musi się na niej zmieścić w całości. Zmniejsz obrys albo go przesuń');
      const least = Math.min(...hits.map((w) => w![1] - level));
      if (least <= deep + tol) throw new KernelError('Ściana pod nadlewem jest za cienka i zbyt krzywa, żeby nadlew się z nią połączył');
      deep += Math.min((least - deep) / 2, f.d * 0.05);
    }
    return { f: { ...f, at: walk(top, inward, level) }, deep, merged: hits.some((w) => w && w[0] - level < -tol * 10) };
  }

  /**
   * Bryła bez nadlewu. Najpierw dokładnie, przez zdjęcie jego ścian, a przy brzegu ściany przez odcięcie tego, co wystaje.
   * Słupek wtopiony w ścianki skorupy znika z jej wnętrza, które skorupa pamięta.
   */
  private strip(body: TopoDS_Shape, f: Feature, voids: readonly Feature[], others: readonly Feature[], hollow?: Placed['hollow']): TopoDS_Shape {
    const { h } = this;
    const { k } = h;
    if (isRib(f)) {
      const out = this.ribs.strip(body, f, others, voids);
      if (!out) throw new KernelError('Tego żebra nie da się zdjąć, bo jego krawędzie zlały się z inną ścianą, na przykład zaokrągleniem. Odetnij je bryłą i komendą ROZNICA');
      return out;
    }
    const sides = h.sides(body);
    const tol = Math.max(k.detail(body).size * 1e-6, 1e-7) * 10;
    const mine = h.pocketFaces(sides, f, tol);
    const [, far] = h.middle(body);
    const t = mine.flatMap((x) => x.edges.flatMap((e) => e.pts.map((p) => inSlot(f, p).t)));
    const low = Math.min(0, ...t);
    const most = () => k.volume(h.pocketTool(f, -low + tol, f.depth!)) * (1 + 1e-6) + tol ** 3;
    const fine = (out: TopoDS_Shape | null): out is TopoDS_Shape => {
      if (!out || !k.isValid(out) || h.solids(out).length > h.solids(body).length) return false;
      const less = k.volume(body) - k.volume(out);
      return less > 0 && less <= most() && !h.pocketFaces(h.sides(out), f, tol).length;
    };
    if (mine.length) {
      // Wnętrze zapamiętane przez skorupę mówi dokładnie, co było puste, więc ma pierwszeństwo przed odtwarzaniem ścian.
      if (f.merged && hollow && !hollow.fixed) {
        const own = h.solids(h.cut(h.pocketTool(f, -low + tol * 10, f.depth!), h.solids(k.load(hollow.core)), 'BRepAlgoAPI_Common'));
        const beside = others.filter((x) => !isRib(x)).map((x) => h.pocketTool(x, 0, x.depth!));
        const cut = own.length ? h.cut(body, beside.length ? own.flatMap((x) => h.solids(h.cut(x, beside))) : own) : null;
        const out = cut && k.unified(cut);
        if (fine(out)) return out;
      }
      const clean = h.unwrap(body, mine, { patch: true });
      if (fine(clean)) return clean;
      // W nadlewie zlanym z sąsiednim materiałem nie wiadomo, co do kogo należy.
      if (!f.merged) {
        const flat = low > -tol * 10;
        const tool = h.pocketTool(f, flat ? 0 : -low + tol * 10, f.depth!);
        const inner = flat ? [] : this.inner(body, tool, sides, f, mine, voids, far);
        const cut = inner && h.cut(body, h.solids(inner.length ? h.cut(tool, inner) : tool));
        const out = cut && k.unified(cut);
        if (fine(out)) return out;
      }
    }
    throw new KernelError('Tego nadlewu nie da się zdjąć, bo zlał się z sąsiednim materiałem. Odetnij go bryłą i komendą ROZNICA');
  }

  /** Część graniastosłupa, która leży w materiale pod nadlewem; null, gdy nadlew stoi na powierzchni, której nie umiemy przedłużyć. */
  private inner(body: TopoDS_Shape, tool: TopoDS_Shape, sides: readonly Side[], f: Feature, mine: readonly Side[], voids: readonly Feature[], size: number): TopoDS_Shape[] | null {
    const { h } = this;
    const foreign = h.facesOf(body, sides, voids);
    const seen = new Set<string>();
    let cells: TopoDS_Shape[] = [tool];
    for (const x of sides) {
      if (mine.includes(x) || foreign.includes(x) || !mine.some((y) => h.touching(x, y))) continue;
      const wall = h.beyond(x.face, f, size, true);
      if (!wall) return null;
      if (seen.has(wall.key)) continue;
      seen.add(wall.key);
      cells = cells.flatMap((c) => h.solids(h.cut(c, [wall.body], h.holds(x.face) ? 'BRepAlgoAPI_Common' : 'BRepAlgoAPI_Cut')));
    }
    return cells;
  }

  faces(sides: readonly Side[], f: Feature, tol: number): Side[] { return isRib(f) ? this.ribs.faces(sides, f, tol) : this.h.pocketFaces(sides, f, tol); }

  /** Nadlew po innej operacji: null, gdy go już nie ma. Ścięty albo z podniesioną podstawą jest niższy. */
  kept(sides: readonly Side[], f: Feature, mesh: Mesh, tol: number): Feature | null {
    if (isRib(f)) return this.ribs.kept(sides, f, mesh, tol);
    const loose = Math.max(tol, f.d * 1e-3);
    const walls = this.h.pocketFaces(sides, f, tol).map((x) => x.edges.map((e) => e.pts.map((p) => inSlot(f, p)))).filter((x) => { const t = x.flat().map((q) => q.t); return Math.max(...t) - Math.min(...t) > loose; });
    if (!walls.length) return null;
    const lines = walls.flat();
    const all = lines.flat().map((q) => q.t);
    const [low, top] = [Math.min(...all), Math.max(...all)];
    const wide = lines.filter((l) => crosswise(f, l, tol));
    const level = (at: number) => wide.filter((l) => l.every((q) => Math.abs(q.t - at) < tol * 3));
    const [caps, feet] = [level(top), level(low)];
    const height = caps.length ? top : f.depth!;
    // Podstawa podnosi się tylko wtedy, gdy wszystkie dolne krawędzie leżą na jednym nowym poziomie.
    const rest = wide.filter((l) => !caps.includes(l));
    const base = low > tol * 3 && rest.length > 0 && rest.length === feet.length ? low : 0;
    if (!(height - base > tol)) return null;
    const full = materialOf(mesh);
    const [[x0, x1], [y0, y1]] = [spanOf(f, 1, 0), spanOf(f, 0, 1)];
    const inside = [0.1, 0.3, 0.5, 0.7, 0.9].flatMap((i) => [0.1, 0.3, 0.5, 0.7, 0.9].map((j) => v(x0 + (x1 - x0) * i, y0 + (y1 - y0) * j))).filter((p) => toOutline(f, p.x, p.y) < -loose);
    const across = acrossOf(f);
    if (inside.length && !inside.some((p) => full(walk(walk(walk(f.at, f.slot!.u, p.x), across, p.y), f.dir, (height + base) / 2)))) return null;
    if (Math.abs(height - f.depth!) < tol * 3 && !base) return f;
    // Pochylony nadlew na podniesionej podstawie ma mniejszy obrys.
    return { ...f, ...(base && shapeAt(f, base)), at: walk(f.at, f.dir, base), depth: height - base };
  }
}
