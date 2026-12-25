import { type Frame, LOOKS, frameOf } from '../document/looks';
import { beneath } from '../document/profile';
import { FLAT, type ViewMap } from '../document/projection';
import { MODEL, type SolidEnt, UNIT_MM, type ViewEnt } from '../document/types';
import { describeHole, moveFeature, withIds } from '../document/features';
import { asFeature, pathOf, shapeOf } from '../document/pocket';
import { setOf } from '../document/holePattern';
import { viewUnder, viewsOf } from '../document/viewSet';
import { type BBox, boxOf, emptyBox, union } from '../geometry/bbox';
import { insideLoops } from '../geometry/clip';
import { type Path, curveBox, distanceTo, flattenPath, pathCurves } from '../geometry/curves';
import type { Vec3 } from '../geometry/mat3d';
import { type Vec, v } from '../geometry/vec';
import type { Answer, Ask, CommandContext, Script } from '../interaction/command';
import { type HoleSpec, type HoleSpot, type Loop, type Profile, isOval } from '../kernel/protocol';
import type { HoleTarget } from './holeEdit';
import { type Aim, aim } from './holes';
import { askProfiles, compute, placed, profilesOf } from './solids';

/** Głębokość w milimetrach albo null, gdy na wylot. again to kieszeń, która dostaje nowy obrys. */
export interface ShapePlan { readonly kind: 'shape'; readonly depth: number | null; readonly again?: HoleTarget }

/** Kieszeń gotowa do frezowania: bryła, miejsce i kształt w jej układzie. */
interface Cut { readonly aim: Aim; readonly u: Vec3; readonly spec: HoleSpec }

const across = (b: BBox): number => Math.max(b.maxX - b.minX, b.maxY - b.minY);

/**
 * Punkty wewnątrz obrysu, od najlepszego: środek gabarytu, jeśli leży wygodnie w środku kieszeni, a potem miejsca najdalej od brzegu.
 * W takim punkcie kieszeń ma swój początek, więc musi on trafić w bryłę.
 */
function seats(loops: readonly Path[]): Vec[] {
  const curves = loops.flatMap(pathCurves);
  const box = curves.reduce((b: BBox, c) => union(b, curveBox(c)), emptyBox());
  const polys = loops.map((l) => flattenPath(l, across(box) * 1e-4));
  const N = 15;
  const list = Array.from({ length: N * N }, (_, i) => v(box.minX + ((box.maxX - box.minX) * ((i % N) + 0.5)) / N, box.minY + ((box.maxY - box.minY) * (Math.floor(i / N) + 0.5)) / N))
    .filter((p) => insideLoops(p, polys)).map((p) => ({ p, room: Math.min(...curves.map((c) => distanceTo(c, p))) })).sort((a, b) => b.room - a.room);
  const mid = list.find((x) => Math.hypot(x.p.x - (box.minX + box.maxX) / 2, x.p.y - (box.minY + box.maxY) / 2) < across(box) * 1e-6);
  return [...(mid && mid.room > (list[0]?.room ?? 0) * 0.5 ? [mid.p] : []), ...list.map((x) => x.p)].slice(0, 60);
}

/** Obrys z rysunku jako kieszeń w bryle pod nim. Napis = dlaczego się nie da. */
function cutOf(ctx: CommandContext, profile: Profile, depth: number | null): Cut | string {
  const { doc } = ctx;
  const own = [profile.outer, ...profile.holes];
  const loops = own.map(pathOf);
  let [map, frame]: [ViewMap, Frame] = [FLAT, LOOKS.top];
  let points = seats(loops);
  if (!points.length) return 'Obrys jest za wąski albo się przecina';
  if (doc.layout) {
    const plain = (e: ViewEnt) => beneath(e) && !e.detail && !e.section && e.look !== 'iso';
    const view = points.map((p) => viewUnder(doc, [p], plain)).find(Boolean);
    if (!view) return 'Pod obrysem nie ma rzutu z przodu, z góry ani z boku';
    // Obrys może wystawać poza rzut; początek kieszeni musi leżeć na nim.
    points = points.filter((p) => viewUnder(doc, [p], plain) === view);
    [map, frame] = [doc.views.map(view), frameOf(view)];
  }
  const flat = loops.map((l) => ({ ...l, pts: l.pts.map((p) => ({ ...p, ...map.toPlane(p) })) }));
  const [a, b] = [boxOf(loops[0]!.pts), boxOf(flat[0]!.pts)];
  if (Math.abs(across(a) - across(b) * map.k) > across(a) * 1e-6) return 'Obrys przechodzi przez przerwanie rzutu. Narysuj go po jednej stronie albo w modelu';
  let why = '';
  for (const p of points) {
    const hit = aim(ctx, p);
    if (typeof hit === 'string') { why ||= hit; if (!/nie ma bryły/.test(hit)) break; continue; }
    // Długość biegnie w prawo rysunku, a szerokość wzdłuż dir × u, czyli w dół. Odbicie odwraca łuki.
    const o = map.toPlane(p);
    const put = (q: Vec): Vec => ({ x: q.x - o.x + 0, y: o.y - q.y + 0 });
    const local = own.map((l, i): Loop => {
      if (!isOval(l)) return { closed: true, pts: flat[i]!.pts.map((q) => ({ ...put(q), ...(q.bulge && { bulge: -q.bulge }) })) };
      // Półoś to kierunek, więc przeskalowuje się bez przesunięcia.
      return { c: put(map.toPlane(l.c)), major: { x: l.major.x / map.k, y: -l.major.y / map.k + 0 }, ratio: l.ratio };
    });
    const box = shapeOf(local).curves.reduce((s: BBox, c) => union(s, curveBox(c)), emptyBox());
    return { aim: hit, u: frame.right, spec: { d: box.maxY - box.minY, depth, slot: { length: box.maxX - box.minX, r: 0, loops: local } } };
  }
  return /nie ma bryły/.test(why) ? 'Pod obrysem nie ma bryły' : why;
}

/** Kieszenie z zamkniętych obrysów rysunku. Obrys leżący w innym zostaje wyspą, a sam rysunek się nie zmienia. */
export function* millShape(ctx: CommandContext, plan: ShapePlan): Script {
  const { doc } = ctx;
  const mm = UNIT_MM[doc.modelSettings.units];
  if (doc.layout) { if (!viewsOf(doc, doc.active).length) { ctx.print('Na tym arkuszu nie ma rzutów brył. Narysuj obrys w modelu albo wstaw rzuty'); return; } } else ctx.ui('flat');
  const picked = profilesOf(ctx.selection.entities, ctx);
  const profiles = picked.length ? picked : yield* askProfiles(ctx, 'kieszeni');
  if (!profiles) return;
  if (plan.again && profiles.length > 1) { ctx.print('Kieszeń może dostać tylko jeden obrys. Wskaż jeden, najwyżej z wyspami w środku'); return; }
  const cuts: Cut[] = [];
  for (const p of profiles) { const c = cutOf(ctx, p, plan.depth === null ? null : plan.depth / mm); if (typeof c === 'string') { ctx.print(c); return; } cuts.push(c); }
  ctx.selection.clear();
  const say = (s: HoleSpec) => describeHole(asFeature(s), mm, doc.modelSettings.comma ? ',' : '.');
  if (plan.again) { yield* replace(ctx, plan.again, cuts[0]!, say); return; }
  const ready = new Map<number, SolidEnt>();
  for (const { aim: { solid, p, dir }, u, spec } of cuts) {
    const e = ready.get(solid.id) ?? solid;
    const shapes = yield* compute(ctx, 'Frezuję', { op: 'hole', a: placed(e), spec, spots: [{ p, dir, u }] });
    if (!shapes?.[0]) return;
    ready.set(solid.id, { ...e, shape: shapes[0] });
  }
  for (const e of ready.values()) ctx.tx.replace(e);
  const names = new Map<string, number>();
  for (const { spec } of cuts) names.set(say(spec), (names.get(say(spec)) ?? 0) + 1);
  ctx.print(`Wyfrezowano: ${[...names].map(([t, n]) => (n > 1 ? `${n}× ${t}` : t)).join('; ')}. Obrys zostaje na rysunku`);
}

/** Nowy obrys zamiast starego; numer zostaje, więc opisy i wymiary trzymają się tej samej kieszeni. */
function* replace(ctx: CommandContext, t: HoleTarget, { aim: { solid, p, dir }, u, spec }: Cut, say: (s: HoleSpec) => string): Generator<Ask, void, Answer> {
  const e = ctx.doc.entitiesOf(MODEL).get(t.solid);
  const list = e?.type === 'solid' ? withIds(e.shape.features ?? []).map((f) => moveFeature(f, e.m)) : [];
  const f = list.find((x) => x.id === t.ids[0]);
  if (!f || e?.type !== 'solid') { ctx.print('Tej kieszeni nie ma już w bryle'); return; }
  if (solid.id !== e.id) { ctx.print('Nowy obrys leży na innej bryle. Narysuj go na tej, w której jest kieszeń'); return; }
  if (setOf(list, f.id!)) { ctx.print('Ta kieszeń należy do szyku. Rozłącz szyk komendą SZYKOTWOROW i wtedy zmień obrys'); return; }
  const spot: HoleSpot = { id: f.id!, p, dir, u, tie: {} };
  const shapes = yield* compute(ctx, 'Zmieniam obrys', { op: 'hole', a: placed(e), spec, spots: [spot] });
  if (!shapes?.[0]) return;
  ctx.tx.replace({ ...e, shape: shapes[0] });
  ctx.print(`Zmieniono obrys: ${say(spec)}`);
}
