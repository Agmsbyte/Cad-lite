import { box3 } from '../document/solid';
import { placedSolids } from '../document/space';
import { type Frame, dot3, frameOf, project, unproject } from '../document/looks';
import { moveFeature } from '../document/features';
import { firstHit } from '../document/pierce';
import { girth } from '../document/pocket';
import { centreOf, centred3, revolved, stood } from '../document/profile';
import type { Draft, Section, ViewEnt } from '../document/types';
import { sectionName, sideOf, viewUnder, viewsOf } from '../document/viewSet';
import { type Vec, add, dist, dot, mul, norm, perp, sub, v } from '../geometry/vec';
import { type Answer, type Ask, type CommandContext, type CommandDef, type Script, askPoint } from '../interaction/command';
import { type Barrel, barrels } from './pockets';

const plain = (e: ViewEnt): boolean => e.look !== 'iso' && !e.section && !e.detail;

/** Bryła pod wskazanym miejscem rzutu: ta najbliżej patrzącego. owner to jej obiekt w modelu, także gdy jest w bloku. */
function solidAt(ctx: CommandContext, on: ViewEnt, q: Vec) {
  const { doc } = ctx;
  const f = frameOf(on);
  const dir = { x: -f.back.x, y: -f.back.y, z: -f.back.z };
  const ids = on.sources && new Set(on.sources);
  const hits = placedSolids(doc, (e) => doc.isVisible(e)).filter((s) => s.solid.shape.brep && (!ids || ids.has(s.owner))).flatMap((s) => {
    const b = box3(s.solid);
    const far = Math.max(...[b.minX, b.maxX].flatMap((x) => [b.minY, b.maxY].flatMap((y) => [b.minZ, b.maxZ].map((z) => dot3({ x, y, z }, f.back))))) + 1;
    const o = unproject(f, q);
    const from = { x: o.x + f.back.x * far, y: o.y + f.back.y * far, z: o.z + f.back.z * far };
    const t = firstHit(s.solid, from, dir);
    return t === null ? [] : [{ ...s, deep: far - t }];
  });
  if (hits.length) return hits.sort((a, b) => b.deep - a.deep)[0]!;
  // Wskazany środek otworu na wylot: promień przechodzi przez bryłę bokiem, więc liczy się ta, w której obrysie leży punkt.
  const size = (b: ReturnType<typeof box3>) => (b.maxX - b.minX) * (b.maxY - b.minY) * (b.maxZ - b.minZ);
  return placedSolids(doc, (e) => doc.isVisible(e)).filter((s) => s.solid.shape.brep && (!ids || ids.has(s.owner)) && (s.solid.shape.features ?? []).some((x) => {
    const g = moveFeature(x, s.solid.m);
    const w = sub(q, project(f, g.at));
    return Math.abs(dot3(g.dir, f.back)) > 1 - 1e-6 && Math.hypot(w.x, w.y) < girth(g) / 2;
  })).sort((a, b) => size(box3(a.solid)) - size(box3(b.solid)))[0] ?? null;
}

/** Kierunek cięcia na płaszczyźnie rzutu: w poprzek wałka, a gdy go tu nie ma, w poprzek dłuższego boku bryły. */
function across(f: Frame, list: readonly Barrel[], solid: Parameters<typeof box3>[0], q: Vec): Vec {
  const shaft = list.filter((b) => !b.inner && Math.abs(dot3(b.d, f.back)) < 1e-6).flatMap((b) => {
    const u = project(f, b.d);
    const w = sub(q, project(f, b.a));
    return Math.abs(dot(w, perp(u))) <= b.r * 1.001 && dot(w, u) > -b.r * 1e-3 && dot(w, u) < b.long + b.r * 1e-3 ? [{ u, r: b.r }] : [];
  }).sort((a, b) => b.r - a.r)[0];
  if (shaft) return perp(norm(shaft.u));
  const b = box3(solid);
  const pts = [b.minX, b.maxX].flatMap((x) => [b.minY, b.maxY].flatMap((y) => [b.minZ, b.maxZ].map((z) => project(f, { x, y, z }))));
  const span = (k: 'x' | 'y') => Math.max(...pts.map((p) => p[k])) - Math.min(...pts.map((p) => p[k]));
  return span('x') >= span('y') ? v(0, 1) : v(1, 0);
}

/** Kład: miejsce cięcia na rzucie, a potem miejsce na arkuszu. Wskazany na samym rzucie staje na nim, a obok staje obok. */
function* profileView(ctx: CommandContext): Script {
  const { doc } = ctx;
  if (!doc.layout || !viewsOf(doc, doc.active).some(plain)) { ctx.print('Kład robi się z rzutu brył na arkuszu. Otwórz arkusz albo wstaw rzuty komendą RZUTY'); return; }
  ctx.selection.clear();
  let on: ViewEnt; let c: Vec; let q: Vec; let hit: NonNullable<ReturnType<typeof solidAt>>;
  let line: Vec | null = null;
  for (;;) {
    const p: Vec | string | null = yield* askPoint('Miejsce cięcia na rzucie', { keywords: [{ key: 'L', label: 'Linia przez dwa punkty' }] });
    if (p === null) return;
    let at = p;
    if (typeof at === 'string') {
      const a: Vec | string | null = yield* askPoint('Pierwszy punkt linii cięcia');
      if (!a || typeof a === 'string') return;
      const b: Vec | string | null = yield* askPoint('Drugi punkt linii cięcia', { base: a, preview: (z) => [{ type: 'line', a, b: z }] });
      if (!b || typeof b === 'string') return;
      if (dist(a, b) < 1e-9) continue;
      line = norm(sub(b, a));
      at = mul(add(a, b), 0.5);
    }
    const view = viewUnder(doc, [at], plain);
    if (!view) { line = null; ctx.print(viewUnder(doc, [at]) ? 'Kład robi się ze zwykłego rzutu: z przodu, z góry albo z boku' : 'W tym miejscu nie ma rzutu brył'); continue; }
    const plane = doc.views.map(view).toPlane(at);
    const found = solidAt(ctx, view, plane);
    if (!found) { line = null; ctx.print('W tym miejscu rzutu nie ma bryły'); continue; }
    [on, c, q, hit] = [view, at, plane, found];
    break;
  }
  const f = frameOf(on);
  const list = line || hit.solid.id !== hit.owner ? [] : yield* barrels(ctx, hit.owner);
  if (!list) return;
  const d = line ?? across(f, list, hit.solid, q);
  const through = unproject(f, q);
  const name = sectionName(doc);
  const base = (n: Vec): ViewEnt => ({ type: 'view', look: 'front', p: c, o: through, scale: on.scale, sources: [hit.owner], hidden: false, axes: true, section: { ...revolved(f, d, n), name, through, parent: on.id, profile: 'on' } }) as unknown as ViewEnt;
  /** Kład oglądany w kierunku n, już ze środkiem w środku obrysu; silnik liczy go od razu, więc widać go w podglądzie. */
  const made = new Map<string, ViewEnt | null>();
  function* make(n: Vec): Generator<Ask, ViewEnt | null, Answer> {
    const key = `${n.x.toFixed(9)},${n.y.toFixed(9)}`;
    if (made.has(key)) return made.get(key)!;
    const e = base(n);
    const holes = doc.views.features(e);
    const r = yield { kind: 'wait', prompt: 'Liczę kład', task: ctx.solve({ op: 'project', a: doc.views.sources(e), frame: e.section!, cut: through, only: true }) };
    if (r.t !== 'done') { if (r.t === 'failed') ctx.print(r.message); return null; }
    const lines = r.result.projection!;
    const mid = centreOf(lines);
    if (!mid) { made.set(key, null); return null; }
    const s: Section = { ...e.section!, through: centred3(e.section!, mid) };
    const next = { ...e, o: s.through, section: s };
    doc.views.set(doc.views.key(next), holes.length ? { ...lines, holes } : lines);
    made.set(key, next);
    return next;
  }
  // Na przedłużeniu linii cięcia patrzymy w prawo albo w górę, a obok niej od strony, z której kład stoi.
  const right = Math.abs(d.y) >= Math.abs(d.x) ? (d.y > 0 ? v(d.y, -d.x) : v(-d.y, d.x)) : (d.x > 0 ? v(-d.y, d.x) : v(d.y, -d.x));
  const [one, two] = [yield* make(right), yield* make(mul(right, -1))];
  if (!one || !two) { ctx.print('Płaszczyzna w tym miejscu tylko dotyka bryły. Przesuń cięcie odrobinę dalej'); return; }
  const { body } = doc.views.lines(on);
  let turned = false;
  const at = (p: Vec): ViewEnt => {
    const inside = p.x > body.minX && p.x < body.maxX && p.y > body.minY && p.y < body.maxY;
    const pick = (e: ViewEnt) => stood(doc, { ...e, section: { ...e.section!, profile: inside ? 'on' : 'beside' } }, p);
    const near = pick(turned ? two : one);
    if (doc.views.tie(near) !== 'letters') return near;
    const n = sideOf(c, add(c, d), p);
    return pick((dot(n, right) > 0) !== turned ? one : two);
  };
  const heavy = doc.views.lines({ ...one, id: -1 }).visible.length > 1500;
  for (;;) {
    const p: Vec | string | null = yield* askPoint('Położenie kładu, obok rzutu albo na nim', { noSnap: true, keywords: [{ key: 'O', label: 'Odwróć kierunek' }], preview: (z) => preview(ctx, on, at(z), heavy) });
    if (p === null) return;
    if (p === 'O') { turned = !turned; continue; }
    if (typeof p === 'string') continue;
    const { id: _, ...e } = at(p);
    ctx.tx.add(e as Draft);
    return;
  }
}

/** Kład razem z osią, która połączy go z rzutem. */
function preview(ctx: CommandContext, on: ViewEnt, e: ViewEnt, heavy: boolean): Draft[] {
  const { doc } = ctx;
  const spot = doc.views.map(on).toPaper(project(frameOf(on), e.o));
  return [...(heavy ? [{ type: 'circle', c: e.p, r: 5 } as Draft] : [e as Draft]), ...(doc.views.tie(e) === 'line' ? [{ type: 'line', a: spot, b: e.p, linetype: 'CENTER', weight: 0.18 } as Draft] : [])];
}

export const PROFILE: readonly CommandDef[] = [
  { name: 'PROFILEVIEW', label: 'Kład', aliases: ['KLAD', 'KŁAD'], run: profileView },
];
