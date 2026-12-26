import { formatNumber } from '../document/dimension';
import { localFeature, moveFeature, sameBore, withIds } from '../document/features';
import { loose, places, setOf, stepOf } from '../document/holePattern';
import { type Frame, LOOKS, dot3, frameOf, project, unproject } from '../document/looks';
import { firstHit } from '../document/pierce';
import { girth, pocketLoops } from '../document/pocket';
import { FLAT } from '../document/projection';
import { box3 } from '../document/solid';
import { type Draft, type Feature, type HolePattern, MODEL, type SolidEnt } from '../document/types';
import { viewUnder } from '../document/viewSet';
import { insideLoops } from '../geometry/clip';
import { distanceTo, seg } from '../geometry/curves';
import type { Vec3 } from '../geometry/mat3d';
import { type Vec, DEG, TAU, add, angleOf, mul, cross, dist, perp, polar, sub, v } from '../geometry/vec';
import { type Answer, type Ask, type CommandContext, type CommandDef, type Script, askNumber, askPoint } from '../interaction/command';
import { say, pick, ready, rebuild, takeChosen, times } from './holeEdit';
import { specOfFeature } from './holes';

/** Ustawienia szyku tak, jak widać je na rysunku: odstępy w prawo i w górę, kąty przeciwnie do wskazówek zegara. */
interface State { readonly kind: 'grid' | 'ring'; readonly nu: number; readonly nv: number; readonly dx: number; readonly dy: number; readonly turn: number; readonly c: Vec; readonly n: number; readonly sweep: number }
const MOST = 500;
const wide = girth;
/** Obrys otworu na rzucie: okrąg albo wielokąt kieszeni. */
interface Foot { readonly c: Vec; readonly r: number; readonly poly: readonly Vec[] | null }
const footOf = (f: Feature, frame: Frame, p: Vec3 = f.at, u: Vec3 | undefined = f.slot?.u): Foot => {
  const g = f.slot && u ? { ...f, at: p, slot: { ...f.slot, u } } : f;
  return { c: project(frame, p), r: wide(f) / 2, poly: g.slot ? pocketLoops(g, frame)[0]! : null };
};
const ring32 = (f: Foot): readonly Vec[] => f.poly ?? Array.from({ length: 32 }, (_, i) => polar(f.c, (i / 32) * TAU, f.r));
const turnAt = (a: Vec, b: Vec, c: Vec): number => (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
const convex = (p: readonly Vec[]): boolean => { const t = p.map((q, i) => turnAt(q, p[(i + 1) % p.length]!, p[(i + 2) % p.length]!)); const big = Math.max(...t.map(Math.abs)) * 1e-9; return t.every((x) => x > -big) || t.every((x) => x < big); };
/** Czy dowolne wielokąty nachodzą na siebie? Samo zetknięcie się boków to jeszcze nie kolizja. */
function tangled(p: readonly Vec[], q: readonly Vec[], tol: number): boolean {
  const sides = (l: readonly Vec[]) => l.map((a, i) => [a, l[(i + 1) % l.length]!] as const).filter(([a, b]) => dist(a, b) > tol);
  const off = (a: Vec, b: Vec, c: Vec) => turnAt(a, b, c) / dist(a, b);
  const other = sides(q);
  if (sides(p).some(([a, b]) => other.some(([c, d]) => { const [s, t, u, w] = [off(a, b, c), off(a, b, d), off(c, d, a), off(c, d, b)]; return Math.min(s, t) < -tol && Math.max(s, t) > tol && Math.min(u, w) < -tol && Math.max(u, w) > tol; }))) return true;
  const deep = (l: readonly Vec[], o: readonly Vec[]) => { const e = sides(o); return [...l, ...sides(l).map(([a, b]) => mul(add(a, b), 0.5))].some((x) => insideLoops(x, [o]) && e.every(([a, b]) => distanceTo(seg(a, b), x) > tol * 10)); };
  return deep(p, q) || deep(q, p);
}
/** Czy dwa obrysy na siebie nachodzą? Wypukłe wielokąty rozdziela kierunek prostopadły do któregoś z boków. */
function clash(a: Foot, b: Foot): boolean {
  if (dist(a.c, b.c) > a.r + b.r) return false;
  if (!a.poly && !b.poly) return dist(a.c, b.c) < a.r + b.r - 1e-9;
  if (![a, b].every((x) => !x.poly || convex(x.poly))) return tangled(ring32(a), ring32(b), 1e-6 * (a.r + b.r));
  const [p, q] = [ring32(a), ring32(b)];
  const tol = 1e-6 * (a.r + b.r);
  return [p, q].every((side) => side.every((s, i) => {
    const n = perp(sub(side[(i + 1) % side.length]!, s));
    const l = Math.hypot(n.x, n.y);
    if (l < 1e-12) return true;
    const reach = (list: readonly Vec[]) => { const d = list.map((x) => (x.x * n.x + x.y * n.y) / l); return [Math.min(...d), Math.max(...d)] as const; };
    const [m, k] = [reach(p), reach(q)];
    return m[1] > k[0] + tol && k[1] > m[0] + tol;
  }));
}

function* pattern(ctx: CommandContext): Script {
  const { doc } = ctx;
  const { units } = doc.modelSettings;
  const n2 = (x: number) => formatNumber(x, 2).replace('.', ',');
  const chosen = takeChosen();
  let id: number;
  let owner: number;
  let where: Vec | null = null;
  if (chosen) [owner, id] = [chosen.solid, chosen.ids[0]!];
  else {
    if (!ready(ctx)) return;
    const p = yield* pick(ctx, 'Otwór do powielenia albo otwór z szyku');
    if (!p) return;
    [owner, id, where] = [p.seen.owner, p.seen.f.id!, p.at];
  }
  const e = doc.entitiesOf(MODEL).get(owner) as SolidEnt;
  const all = withIds(e.shape.features ?? []).map((f) => moveFeature(f, e.m));
  const picked = all.find((f) => f.id === id);
  if (!picked) return;
  if (picked.kind === 'stud') { ctx.print('Szyk robi się z otworów, a to jest gwint na wałku'); return; }
  const view = doc.layout && where ? viewUnder(doc, [where]) : null;
  const [m, frame] = view ? [doc.views.map(view), frameOf(view)] : [FLAT, LOOKS.top];
  if (Math.abs(dot3(picked.dir, frame.back)) < 1 - 1e-6) { ctx.print('Ten otwór widać z boku. Wskaż go na rzucie, na którym jest okrągły'); return; }

  const set = setOf(all, id);
  const source = set?.source ?? picked;
  const members = set?.members ?? [source];
  const base = project(frame, source.at);
  const size = wide(source);
  const level = dot3(source.at, frame.back);

  const patternOf = (s: State): HolePattern | null => {
    if (s.kind === 'grid') return s.nu * s.nv < 2 ? null : { kind: 'grid', u: unproject(frame, polar(v(0, 0), s.turn, s.dx)), v: unproject(frame, polar(v(0, 0), s.turn + Math.PI / 2, s.dy)), nu: s.nu, nv: s.nv };
    if (s.n < 2) return null;
    const c = unproject(frame, s.c);
    return { kind: 'ring', c: { x: c.x + frame.back.x * level, y: c.y + frame.back.y * level, z: c.z + frame.back.z * level }, t: unproject(frame, perp(sub(base, s.c))), n: s.n, sweep: s.sweep };
  };
  const stateOf = (s: HolePattern): State => {
    const none = { nu: 1, nv: 1, dx: 0, dy: 0, turn: 0, c: base, n: 6, sweep: TAU };
    if (s.kind === 'ring') {
      const c = project(frame, s.c);
      return { ...none, kind: 'ring', c, n: s.n, sweep: s.sweep * (cross(sub(base, c), project(frame, s.t)) < 0 ? -1 : 1) };
    }
    const [u, w] = [project(frame, s.u), project(frame, s.v)];
    // Rząd opisuje się kątem od -90° do 90°, a kierunek w lewo ujemnym odstępem.
    const raw = angleOf(u);
    const back = raw > Math.PI / 2 + 1e-9 || raw <= -Math.PI / 2 + 1e-9;
    const turn = back ? raw - Math.sign(raw || 1) * Math.PI : raw;
    const up = polar(v(0, 0), turn + Math.PI / 2, 1);
    return { ...none, kind: 'grid', nu: s.nu, nv: s.nv, dx: Math.hypot(u.x, u.y) * (back ? -1 : 1), dy: w.x * up.x + w.y * up.y, turn: Math.abs(turn) < 1e-12 ? 0 : turn };
  };
  /** Otwór źródłowy z nowym szykiem. Puste miejsca zostają puste, dopóki znaczą to samo co przedtem. */
  const goalOf = (s: State): Feature => {
    const next = patternOf(s);
    const was = source.pattern;
    const kept = was?.skip && next && was.kind === next.kind && (next.kind === 'grid' || (was.kind === 'ring' && was.n === next.n)) ? was.skip : undefined;
    return { ...loose(source), ...(next && { pattern: { ...next, ...(kept && { skip: kept }) } }) };
  };

  // Otwory i nadlewy sobie nie przeszkadzają: otwór wierci się w nadlewie, a nadlew przepuszcza otwór, na którym staje.
  const others = all.filter((f) => f.kind !== 'stud' && (f.kind === 'boss') === (source.kind === 'boss') && !members.includes(f) && Math.abs(dot3(f.dir, source.dir)) > 1 - 1e-6);
  const box = box3(e);
  const far = Math.hypot(box.maxX - box.minX, box.maxY - box.minY, box.maxZ - box.minZ) * 2 + dist(base, v(0, 0));
  /** Czy w tym miejscu da się wywiercić otwór. Tam, gdzie stoi otwór tego szyku, materiał zaraz wróci. */
  const check = (p: Vec3, u?: Vec3): 'ok' | 'off' | 'taken' => {
    const mine = footOf(source, frame, p, u);
    if (others.some((f) => clash(mine, footOf(f, frame)))) return 'taken';
    const speck: Foot = { c: mine.c, r: 1e-9, poly: null };
    if (members.some((f) => (f.slot ? clash(speck, footOf(f, frame)) : dist(mine.c, project(frame, f.at)) < wide(f) / 2 + 1e-9))) return 'ok';
    // Nadlew rośnie na zewnątrz, więc powierzchni szuka się w przeciwną stronę; w jego środku może być otwór, dlatego próbujemy też obok.
    const k = source.kind === 'boss' ? -1 : 1;
    const dir = { x: source.dir.x * k, y: source.dir.y * k, z: source.dir.z * k };
    const near = source.kind === 'boss' && mine.poly ? mine.poly.filter((_, i, l) => i % Math.max(1, Math.floor(l.length / 8)) === 0).map((q) => { const w = unproject(frame, mul(sub(q, mine.c), 0.95)); return { x: p.x + w.x, y: p.y + w.y, z: p.z + w.z }; }) : [];
    return [p, ...near].every((q) => firstHit(e, { x: q.x - dir.x * far, y: q.y - dir.y * far, z: q.z - dir.z * far }, dir) === null) ? 'off' : 'ok';
  };
  const spotsOf = (s: State) => places(goalOf(s)).map((q) => ({ ...q, state: q.i || q.j ? check(q.p, q.u) : 'ok' as const }));
  const ghost = (s: State): Draft[] => spotsOf(s).flatMap(({ p, u, state }): Draft[] => {
    const [c, r] = [m.toPaper(project(frame, p)), (source.slot ? source.d / 2 : size / 2) * m.k];
    if (state === 'ok' && source.slot) return pocketLoops({ ...source, at: p, slot: { ...source.slot, u: u! } }, frame).map((l) => ({ type: 'polyline', closed: true, pts: l.map((q) => m.toPaper(q)) }));
    // Przekreślone miejsca zostaną pominięte.
    return state === 'ok' ? [{ type: 'circle', c, r }] : [45, 135].map((a) => ({ type: 'line', a: polar(c, a * DEG, r), b: polar(c, a * DEG, -r) }));
  });
  const problem = (s: State): string | null => {
    if ((s.kind === 'grid' ? s.nu * s.nv : s.n) > MOST) return `Szyk może mieć najwyżej ${MOST} otworów`;
    if (s.kind === 'ring' && (source.slot ? clash({ c: s.c, r: 1e-9, poly: null }, footOf(source, frame)) : dist(s.c, base) < size / 2)) return 'Środek okręgu musi leżeć poza otworem';
    const feet = places(goalOf(s), true).map((q) => footOf(source, frame, q.p, q.u));
    return feet.some((a, i) => feet.some((b, j) => j > i && clash(a, b))) ? `Jeden otwór nachodzi wtedy na drugi, bo mają ${source.slot ? `${n2(source.d)}×${n2(source.slot.length)}` : `Ø${n2(size)}`} ${units}. Podaj większy odstęp` : null;
  };
  const label = (s: State): string => (s.kind === 'grid' ? `${s.nu} × ${s.nv}${s.nu * s.nv > 1 ? ` co ${[...(s.nu > 1 ? [s.dx] : []), ...(s.nv > 1 ? [s.dy] : [])].map(n2).join(' × ')} ${units}` : ''}`
    : `${s.n} po okręgu Ø${n2(dist(s.c, base) * 2)}${s.n > 1 ? `, co ${n2(Math.abs(stepOf({ kind: 'ring', n: s.n, sweep: s.sweep } as Extract<HolePattern, { kind: 'ring' }>)) / DEG)}°` : ''}`);

  /** Jedno ustawienie; pyta do skutku, aż szyk da się wywiercić. */
  function* change(prompt: string, s: State, def: number, make: (n: number) => State, opt: { positive?: boolean; angle?: boolean } = {}): Generator<Ask, State, Answer> {
    for (;;) {
      const n = yield* askNumber(prompt, { ...opt, def, show: ghost(s) });
      if (typeof n !== 'number') return s;
      const next = make(n);
      const why = problem(next);
      if (!why) return next;
      ctx.print(why);
    }
  }
  const whole = (n: number) => Math.max(1, Math.round(n));
  function* counts(s: State): Generator<Ask, State, Answer> {
    s = yield* change('Otwory w rzędzie', s, s.nu, (n) => ({ ...s, nu: whole(n) }), { positive: true });
    return yield* change('Liczba rzędów', s, s.nv, (n) => ({ ...s, nv: whole(n) }), { positive: true });
  }
  function* row(s: State): Generator<Ask, State, Answer> { return s.nu > 1 ? yield* change(`Odstęp w rzędzie [${units}], ujemny = w lewo`, s, s.dx, (dx) => ({ ...s, dx })) : s; }
  function* column(s: State): Generator<Ask, State, Answer> { return s.nv > 1 ? yield* change(`Odstęp rzędów [${units}], ujemny = w dół`, s, s.dy, (dy) => ({ ...s, dy })) : s; }
  function* ring(s: State): Generator<Ask, State | null, Answer> {
    for (;;) {
      const p = yield* askPoint('Środek okręgu', { base: m.toPaper(base), show: ghost({ ...s, kind: 'grid', nu: 1, nv: 1 }), preview: (q) => [{ type: 'circle', c: q, r: dist(q, m.toPaper(base)) }] });
      if (!p || typeof p === 'string') return null;
      const next: State = { ...s, kind: 'ring', c: m.toPlane(p), n: 2, sweep: TAU };
      const why = problem(next);
      if (why) { ctx.print(why); continue; }
      return yield* change('Liczba otworów na okręgu', { ...next, n: problem({ ...next, n: 6 }) ? 2 : 6 }, 6, (n) => ({ ...next, n: whole(n) }), { positive: true });
    }
  }

  // Domyślny odstęp: okrągła liczba, przy której między otworami zostaje więcej materiału niż ich średnica.
  const start = Math.max(5, Math.ceil((size * 2.2) / 5) * 5);
  let state: State = source.pattern ? stateOf(source.pattern) : { kind: 'grid', nu: 1, nv: 1, dx: start, dy: start, turn: 0, c: base, n: 6, sweep: TAU };
  if (!source.pattern) {
    const a = yield { kind: 'text', prompt: 'Rodzaj szyku', def: 'P', keywords: [{ key: 'P', label: 'Prostokątny' }, { key: 'K', label: 'Kołowy' }] };
    if (a.t === 'key' && a.key === 'K') { const s = yield* ring(state); if (!s) return; state = s; } else {
      state = yield* change('Otwory w rzędzie', state, 4, (n) => ({ ...state, nu: whole(n) }), { positive: true });
      state = yield* row(state);
      state = yield* change('Liczba rzędów', state, 1, (n) => ({ ...state, nv: whole(n) }), { positive: true });
      state = yield* column(state);
    }
  }
  for (;;) {
    const grid = state.kind === 'grid';
    const a = yield {
      kind: 'text', prompt: label(state), def: 'OK', show: ghost(state),
      keywords: [{ key: 'L', label: 'Liczba' }, ...(grid ? [{ key: 'O', label: 'Odstępy' }] : []), { key: 'A', label: 'Kąt' }, grid ? { key: 'K', label: 'Kołowy' } : { key: 'P', label: 'Prostokątny' }, ...(set ? [{ key: 'R', label: 'Rozłącz' }] : [])],
    };
    if (a.t === 'enter') break;
    if (a.t !== 'key') continue;
    if (a.key === 'R') {
      const ids = new Set(members.map((f) => f.id));
      write(ctx, e, withIds(e.shape.features ?? []).map((f) => (ids.has(f.id) ? loose(f) : f)));
      ctx.print('Szyk rozłączony. Otwory zostają na swoich miejscach i zmieniają się osobno');
      return;
    }
    if (a.key === 'L') state = grid ? yield* counts(state) : yield* change('Liczba otworów na okręgu', state, state.n, (n) => ({ ...state, n: whole(n) }), { positive: true });
    if (a.key === 'O') state = yield* column(yield* row(state));
    if (a.key === 'A') state = grid ? yield* change('Kąt rzędu w stopniach', state, state.turn, (turn) => ({ ...state, turn }), { angle: true }) : yield* change('Kąt od pierwszego do ostatniego otworu, 360 = cały okrąg', state, state.sweep, (sweep) => ({ ...state, sweep }), { angle: true });
    if (a.key === 'K') state = (yield* ring(state)) ?? state;
    if (a.key === 'P') state = yield* column(yield* row(yield* counts({ ...state, kind: 'grid', nu: 4, nv: 1, dx: start, dy: start, turn: 0 })));
  }

  const goal = goalOf(state);
  const list = spotsOf(state);
  const same = source.pattern?.kind === goal.pattern?.kind;
  const old = new Map(members.slice(1).map((f) => [`${f.copy!.i},${f.copy!.j}`, f]));
  const spec = specOfFeature(source);
  const stay = new Set<number>();
  const spots = list.filter((q) => q.state === 'ok' && (q.i || q.j)).flatMap(({ i, j, p, u }) => {
    const was = same ? old.get(`${i},${j}`) : undefined;
    if (was) stay.add(was.id!);
    if (was && dist(project(frame, was.at), project(frame, p)) < 1e-7 * Math.max(1, far) && sameBore(was, spec) && JSON.stringify(was.thread) === JSON.stringify(spec.thread) && (!u || Math.abs(dot3(u, was.slot!.u)) > 1 - 1e-9)) return [];
    return [{ ...(was && { id: was.id! }), p, dir: source.dir, ...(u && { u }), tie: { copy: { of: source.id!, i, j } } }];
  });
  const drop = members.slice(1).map((f) => f.id!).filter((x) => !stay.has(x));
  const keep = all.map((f) => localFeature(f === source ? goal : f, e.m));
  if (!spots.length && !drop.length) write(ctx, e, keep); else if (!(yield* rebuild(ctx, e, spots.length ? spec : undefined, spots, drop, keep))) return;
  const count = list.filter((q) => q.state === 'ok').length;
  const [off, taken] = (['off', 'taken'] as const).map((k) => list.filter((q) => q.state === k).length);
  const left = [...(off ? [`poza bryłą: ${off}`] : []), ...(taken ? [`zajęte przez inny otwór: ${taken}`] : [])];
  ctx.print(goal.pattern ? `Szyk ${label(state)}: ${times(count, say(doc, source))}${left.length ? `. Pominięte miejsca ${left.join(', ')}` : ''}` : `Został sam otwór ${say(doc, source)}`);
}

/** Zmienia same opisy otworów, bez ruszania kształtu. */
function write(ctx: CommandContext, e: SolidEnt, features: readonly Feature[]): void { ctx.tx.replace({ ...e, shape: { ...e.shape, features } }); }

export const HOLE_PATTERN: readonly CommandDef[] = [
  { name: 'HOLEPATTERN', label: 'Szyk otworów', aliases: ['SZYKOTWOROW', 'SZYKOTWORÓW'], run: pattern },
];

