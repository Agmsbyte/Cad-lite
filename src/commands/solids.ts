import { containsPoint } from '../geometry/bbox';
import { insideLoops } from '../geometry/clip';
import { type Path, bulgeOf, flattenPath, pathCurves, signedArea } from '../geometry/curves';
import { I3, type Mat3D, mul3, shift3 } from '../geometry/mat3d';
import { allRegions } from '../geometry/region';
import { type Vec, DEG, TAU, normAngle, polar, v } from '../geometry/vec';
import { curvesOf, ellipsePoints } from '../document/entity';
import { canBound, outlineAt } from '../document/hatch';
import { solidSize } from '../document/solid';
import type { Draft, Entity, Shape, SolidEnt } from '../document/types';
import { formatNumber } from '../document/dimension';
import { type Answer, type Ask, type CommandContext, type CommandDef, type EdgeRef, type Script, askEntity, askNumber, askObjects, askPoint, needPoint } from '../interaction/command';
import { type Job, type JobResult, type Loop, type Placed, type Profile, isOval } from '../kernel/protocol';

// ── Obrysy z rysunku ────────────────────────────────────────────────────────

const ring = (c: Vec, r: number): Path => ({ closed: true, pts: [0, Math.PI].map((a) => ({ ...polar(c, a, r), bulge: bulgeOf(Math.PI) })) });
const points = (l: Loop): Vec[] => {
  if (isOval(l)) return ellipsePoints({ id: 0, layer: '', color: null, linetype: null, weight: null, type: 'ellipse', ...l, t0: 0, t1: TAU }, Math.hypot(l.major.x, l.major.y) * 1e-4);
  const [x, y] = [l.pts.map((p) => p.x), l.pts.map((p) => p.y)];
  return flattenPath({ ...l, closed: true }, Math.max(Math.max(...x) - Math.min(...x), Math.max(...y) - Math.min(...y), 1e-9) * 1e-4);
};
const areaOf = (pts: readonly Vec[]): number => Math.abs(signedArea(pathCurves({ pts, closed: true })));

/** Zamknięte obrysy ze wskazanych obiektów. Obrys leżący w innym staje się otworem, a leżący w otworze – znowu bryłą. */
export function profilesOf(list: readonly Entity[], ctx: Pick<CommandContext, 'doc'>): Profile[] {
  const loops: Loop[] = [];
  const out: Profile[] = [];
  const loose: Entity[] = [];
  for (const e of list) {
    if (e.type === 'polyline' && e.closed) loops.push({ pts: e.pts, closed: true });
    else if (e.type === 'circle') loops.push(ring(e.c, e.r));
    else if (e.type === 'ellipse' && normAngle(e.t1 - e.t0) < 1e-9 && e.ratio <= 1) loops.push({ c: e.c, major: e.major, ratio: e.ratio });
    else if (e.type === 'hatch' && e.loops[0]) out.push({ outer: e.loops[0], holes: e.loops.slice(1) });
    else if (canBound(e) && e.type !== 'solid' && e.type !== 'view') loose.push(e);
  }
  // Osobne linie i łuki łączą się w obszary, które wspólnie zamykają.
  if (loose.length) for (const r of allRegions(loose.flatMap((e) => curvesOf(e, ctx.doc, 1e-3)))) out.push({ outer: r.outer, holes: r.holes });

  const sized = loops.map((loop) => { const pts = points(loop); return { loop, pts, area: areaOf(pts) }; }).filter((x) => x.area > 0).sort((a, b) => b.area - a.area);
  const nest = sized.map((x, i) => sized.slice(0, i).filter((o) => insideLoops(x.pts[0]!, [o.pts]) && insideLoops(x.pts[Math.floor(x.pts.length / 2)]!, [o.pts])));
  sized.forEach((x, i) => {
    if (nest[i]!.length % 2) return;
    out.push({ outer: x.loop, holes: sized.filter((_, k) => nest[k]!.length === nest[i]!.length + 1 && nest[k]!.includes(x)).map((h) => h.loop) });
  });
  return out;
}

const outlines = (list: readonly Profile[]): Draft[] => list.flatMap((p) => [p.outer, ...p.holes]).map((l): Draft =>
  (isOval(l) ? { type: 'ellipse', ...l, t0: 0, t1: TAU } : { type: 'polyline', pts: l.pts, closed: true }));

/** Pyta o obrysy: zaznaczone obiekty albo punkt wewnątrz obszaru. */
export function* askProfiles(ctx: CommandContext, what: string): Generator<Ask, Profile[] | null, Answer> {
  for (;;) {
    const a = yield { kind: 'select', prompt: `Wybierz zamknięte obrysy ${what} i naciśnij Enter`, keywords: [{ key: 'P', label: 'Punkt wewnątrz' }] };
    if (a.t === 'key') {
      const p = yield* askPoint('Punkt wewnątrz obszaru', { noSnap: true });
      if (!p || typeof p === 'string') return null;
      // W widoku 3D okno rysunku 2D bywa zupełnie gdzie indziej.
      const box = containsPoint(ctx.view.box(), p) ? ctx.view.box() : (ctx.doc.extents() ?? ctx.view.box());
      const near = ctx.doc.search(box).filter((e) => ctx.doc.isVisible(e) && canBound(e) && e.type !== 'solid');
      const found = near.length > 6000 ? null : outlineAt(near, ctx.doc, p);
      if (found) return [{ outer: found.loops[0]!, holes: found.loops.slice(1) }];
      ctx.print('Nie znaleziono zamkniętego obszaru wokół tego punktu');
      return null;
    }
    if (a.t !== 'enter') continue;
    const list = ctx.selection.entities;
    if (!list.length) return null;
    const profiles = profilesOf(list, ctx);
    if (!profiles.length) { ctx.print('Potrzebny jest zamknięty obrys: okrąg, zamknięta polilinia albo stykające się linie'); return null; }
    return profiles;
  }
}

// ── Praca z silnikiem ───────────────────────────────────────────────────────

export function* compute(ctx: CommandContext, prompt: string, job: Job, seen?: (result: JobResult) => void): Generator<Ask, Shape[] | null, Answer> {
  const a = yield { kind: 'wait', prompt, task: ctx.solve(job) };
  if (a.t === 'done') { seen?.(a.result); return a.result.shapes ?? []; }
  ctx.print(a.t === 'failed' ? a.message : 'Przerwano');
  return null;
}

function place(ctx: CommandContext, shapes: readonly Shape[], m: Mat3D = I3): void {
  const made = shapes.map((shape) => ctx.tx.add({ type: 'solid', shape, m }) as SolidEnt);
  const volume = made.reduce((s, e) => s + solidSize(e).volume, 0);
  ctx.print(`${made.length === 1 ? 'Utworzono bryłę' : `Utworzono bryły: ${made.length}`}, objętość ${formatNumber(volume, 3).replace('.', ',')} ${ctx.doc.settings.units}³`);
}

/** Bryły powstają w modelu; arkusz pokazuje je przez rzuty. */
export const inModel = (run: (ctx: CommandContext) => Script) => function* (ctx: CommandContext): Script {
  if (ctx.doc.layout) { ctx.print('Bryły tworzy się w zakładce Model'); return; }
  yield* run(ctx);
};

function* askHeight(ctx: CommandContext, at: Vec, outline: readonly Draft[], prompt = 'Wysokość'): Generator<Ask, number | null, Answer> {
  for (;;) {
    const n = yield* askNumber(prompt, { def: (ctx.vars['height'] as number) ?? 10, rise: { at, outline } });
    if (typeof n !== 'number') return null;
    if (n !== 0) { ctx.vars['height'] = n; return n; }
    ctx.print('Wysokość musi być różna od zera');
  }
}

function* extrude(ctx: CommandContext): Script {
  const profiles = yield* askProfiles(ctx, 'do wyciągnięcia');
  if (!profiles) return;
  const height = yield* askHeight(ctx, points(profiles[0]!.outer)[0]!, outlines(profiles), 'Wysokość (ujemna = w dół)');
  if (height === null) return;
  const shapes = yield* compute(ctx, 'Wyciągam bryłę', { op: 'extrude', profiles, height });
  if (shapes) place(ctx, shapes);
}

function* revolve(ctx: CommandContext): Script {
  const profiles = yield* askProfiles(ctx, 'do obrócenia');
  if (!profiles) return;
  const a = yield* needPoint('Pierwszy punkt osi obrotu');
  const b = yield* needPoint('Drugi punkt osi obrotu', { base: a, preview: (q) => [{ type: 'line', a, b: q }] });
  const angle = yield* askNumber('Kąt obrotu w stopniach', { angle: true, def: TAU });
  if (typeof angle !== 'number') return;
  const shapes = yield* compute(ctx, 'Obracam obrys', { op: 'revolve', profiles, axis: [a, b], angle });
  if (shapes) place(ctx, shapes);
}

const rect = (a: Vec, b: Vec): Draft => ({ type: 'polyline', closed: true, pts: [a, v(b.x, a.y), b, v(a.x, b.y)] });

function* box(ctx: CommandContext): Script {
  const a = yield* needPoint('Pierwszy narożnik podstawy');
  const b = yield* needPoint('Przeciwległy narożnik', { base: a, box: a, preview: (q) => [rect(a, q)] });
  const h = yield* askHeight(ctx, a, [rect(a, b)]);
  if (h === null) return;
  const shapes = yield* compute(ctx, 'Tworzę prostopadłościan', { op: 'box', w: Math.abs(b.x - a.x), d: Math.abs(b.y - a.y), h: Math.abs(h) });
  if (shapes) place(ctx, shapes, shift3(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.min(h, 0)));
}

function* cylinder(ctx: CommandContext): Script {
  const c = yield* needPoint('Środek podstawy');
  const r = yield* askNumber('Promień', { base: c, positive: true, def: (ctx.vars['radius'] as number) ?? 10, preview: (n) => [{ type: 'circle', c, r: n }] });
  if (typeof r !== 'number') return;
  const h = yield* askHeight(ctx, c, [{ type: 'circle', c, r }]);
  if (h === null) return;
  const shapes = yield* compute(ctx, 'Tworzę walec', { op: 'cylinder', r, h: Math.abs(h) });
  if (shapes) place(ctx, shapes, shift3(c.x, c.y, Math.min(h, 0)));
}

function* sphere(ctx: CommandContext): Script {
  const c = yield* needPoint('Środek kuli');
  const r = yield* askNumber('Promień', { base: c, positive: true, def: (ctx.vars['radius'] as number) ?? 10, preview: (n) => [{ type: 'circle', c, r: n }] });
  if (typeof r !== 'number') return;
  const shapes = yield* compute(ctx, 'Tworzę kulę', { op: 'sphere', r });
  if (shapes) place(ctx, shapes, shift3(c.x, c.y, 0));
}

// ── Składanie ───────────────────────────────────────────────────────────────

function solidsFrom(ctx: CommandContext, list: readonly Entity[]): SolidEnt[] | null {
  const solids = list.filter((e): e is SolidEnt => e.type === 'solid');
  if (solids.some((e) => !e.shape.brep)) { ctx.print('Bryła z obcego pliku jest samą siatką i nie da się jej składać. Wczytaj ją jako STEP'); return null; }
  return solids;
}
export const placed = (e: SolidEnt): Placed => ({ brep: e.shape.brep!, m: e.m, ...(e.shape.features && { features: e.shape.features }), ...(e.shape.hollow && { hollow: e.shape.hollow }), ...(e.shape.cover && { cover: e.shape.cover }), ...(e.shape.screw && { screw: true as const }) });

const combine = (op: 'union' | 'intersect' | 'subtract', doing: string) => function* (ctx: CommandContext): Script {
  const first = solidsFrom(ctx, yield* askObjects(ctx, op === 'subtract' ? 'Bryły, od których odejmujesz' : 'Wybierz co najmniej dwie bryły'));
  if (!first?.length) { if (first) ctx.print('Nie wybrano brył'); return; }
  let second: SolidEnt[] = [];
  if (op === 'subtract') {
    ctx.selection.clear();
    const list = solidsFrom(ctx, (yield* askObjects(ctx, 'Bryły do odjęcia')).filter((e) => !first.some((f) => f.id === e.id)));
    if (!list) return;
    second = list;
  }
  if (first.length + second.length < 2) { ctx.print(op === 'subtract' ? 'Nie wybrano brył do odjęcia' : 'Potrzebne są co najmniej dwie bryły'); return; }
  const shapes = yield* compute(ctx, doing, { op, a: first.map(placed), b: second.map(placed) });
  if (!shapes?.[0]) return;
  // Wynik przejmuje warstwę i kolor pierwszej bryły.
  const [keep, ...rest] = [...first, ...second];
  ctx.tx.replace({ ...keep!, shape: shapes[0], m: I3 });
  for (const e of rest) ctx.tx.erase(e.id);
  ctx.selection.clear();
  ctx.print(`Wynik: objętość ${formatNumber(shapes[0].volume ?? 0, 3).replace('.', ',')} ${ctx.doc.settings.units}³`);
};

// ── Krawędzie ───────────────────────────────────────────────────────────────

const soften = (op: 'fillet' | 'chamfer') => function* (ctx: CommandContext): Script {
  const { doc } = ctx;
  const usable = (e: Entity): e is SolidEnt => e.type === 'solid' && !!e.shape.brep && doc.isEditable(e);
  const solids = [...doc.entities.values()].filter(usable);
  if (!solids.length) { ctx.print('Model nie ma brył z dokładnym kształtem. Utwórz bryłę albo wczytaj ją ze STEP'); return; }
  ctx.ui('space-open');
  const [word, key, label] = op === 'fillet' ? ['promień', 'R', 'Promień'] : ['faza', 'D', 'Długość fazy'];
  const memory = `edge-${op}`;
  let size = (ctx.vars[memory] as number) ?? 2;
  let chosen: EdgeRef[] = [];
  const shown = () => formatNumber(size, 4).replace('.', ',');
  for (;;) {
    const a = yield { kind: 'edge', prompt: `Wskaż krawędzie w widoku 3D (${word} ${shown()}${chosen.length ? `, wybrano ${chosen.length}` : ''})`, chosen, keywords: [{ key, label }, { key: 'W', label: 'Wszystkie' }] };
    if (a.t === 'enter') break;
    if (a.t === 'number') size = a.n;
    else if (a.t === 'edge') {
      const known = chosen.some((c) => c.id === a.e.id && c.i === a.i);
      chosen = known ? chosen.filter((c) => c.id !== a.e.id || c.i !== a.i) : [...chosen, { id: a.e.id, i: a.i }];
    } else if (a.t === 'key' && a.key === key) {
      const n = yield* askNumber(label, { def: size, positive: true });
      if (typeof n === 'number') size = n;
    } else if (a.t === 'key') {
      const hit = solids.length === 1 ? { e: solids[0]! } : yield* askEntity('Bryła, której wszystkie krawędzie obrobić', { accept: usable });
      if (hit && typeof hit !== 'string' && hit.e.type === 'solid') {
        const { id, shape } = hit.e;
        chosen = [...chosen.filter((c) => c.id !== id), ...shape.edges.map((_, i) => ({ id, i }))];
      }
    }
    ctx.vars[memory] = size;
  }
  // Wyniki trafiają do rysunku dopiero, gdy udały się wszystkie.
  const ready: SolidEnt[] = [];
  for (const id of new Set(chosen.map((c) => c.id))) {
    const e = doc.entities.get(id) as SolidEnt;
    const edges = chosen.filter((c) => c.id === id).map((c) => e.shape.edges[c.i]!);
    const shapes = yield* compute(ctx, op === 'fillet' ? 'Zaokrąglam krawędzie' : 'Fazuję krawędzie', { op, a: placed(e), edges, size });
    if (!shapes?.[0]) return;
    ready.push({ ...e, shape: shapes[0] });
  }
  for (const e of ready) ctx.tx.replace(e);
  if (ready.length) ctx.print(`${op === 'fillet' ? 'Zaokrąglono' : 'Sfazowano'} krawędzie: ${chosen.length}, ${word} ${shown()}`);
};

// ── Położenie w przestrzeni ─────────────────────────────────────────────────

function* onlySolids(ctx: CommandContext): Generator<Ask, SolidEnt[], Answer> {
  const list = yield* askObjects(ctx, 'Wybierz bryły i naciśnij Enter');
  const solids = list.filter((e): e is SolidEnt => e.type === 'solid');
  if (list.length > solids.length) ctx.print('Rysunek płaski zostaje na swojej płaszczyźnie; zmieniają się tylko bryły');
  return solids;
}

function* moveZ(ctx: CommandContext): Script {
  const solids = yield* onlySolids(ctx);
  if (!solids.length) return;
  const n = yield* askNumber('O ile w górę (ujemna = w dół)', { rise: { at: v(solids[0]!.m[9], solids[0]!.m[10]), outline: [] } });
  if (typeof n !== 'number' || n === 0) return;
  for (const e of solids) ctx.tx.replace({ ...e, m: mul3(shift3(0, 0, n), e.m) });
}

function* rotate3(ctx: CommandContext): Script {
  const solids = yield* onlySolids(ctx);
  if (!solids.length) return;
  const a = yield { kind: 'text', prompt: 'Wokół osi równoległej do', def: 'X', keywords: ['X', 'Y', 'Z'].map((key) => ({ key, label: key })) };
  const axis = (a.t === 'key' ? a.key : a.t === 'text' ? a.s : 'X').trim().toUpperCase();
  if (!['X', 'Y', 'Z'].includes(axis)) { ctx.print('Podaj X, Y albo Z'); return; }
  const p = yield* needPoint('Punkt, przez który przechodzi oś');
  const angle = yield* askNumber('Kąt w stopniach', { angle: true, def: 90 * DEG });
  if (typeof angle !== 'number') return;
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  const turn: Mat3D = axis === 'X' ? [1, 0, 0, 0, c, s, 0, -s, c, 0, 0, 0] : axis === 'Y' ? [c, 0, -s, 0, 1, 0, s, 0, c, 0, 0, 0] : [c, s, 0, -s, c, 0, 0, 0, 1, 0, 0, 0];
  const m = mul3(shift3(p.x, p.y, 0), mul3(turn, shift3(-p.x, -p.y, 0)));
  for (const e of solids) ctx.tx.replace({ ...e, m: mul3(m, e.m) });
}

const action = (name: string) => function* (ctx: CommandContext): Script { ctx.ui(name); };

export const SOLIDS: readonly CommandDef[] = [
  { name: 'EXTRUDE', label: 'Wyciągnij obrys', aliases: ['EXT', 'WYCIAGNIJ'], run: inModel(extrude) },
  { name: 'REVOLVE', label: 'Obróć obrys wokół osi', aliases: ['REV', 'OBROC'], run: inModel(revolve) },
  { name: 'BOX', label: 'Prostopadłościan', aliases: ['PROSTOPADLOSCIAN'], run: inModel(box) },
  { name: 'CYLINDER', label: 'Walec', aliases: ['CYL', 'WALEC'], run: inModel(cylinder) },
  { name: 'SPHERE', label: 'Kula', aliases: ['KULA'], run: inModel(sphere) },
  { name: 'UNION', label: 'Suma brył', aliases: ['UNI', 'SUMA'], run: inModel(combine('union', 'Łączę bryły')) },
  { name: 'SUBTRACT', label: 'Różnica brył', aliases: ['SU', 'ROZNICA'], run: inModel(combine('subtract', 'Odejmuję bryły')) },
  { name: 'INTERSECT', label: 'Część wspólna brył', aliases: ['IN', 'ILOCZYN'], run: inModel(combine('intersect', 'Szukam części wspólnej')) },
  { name: 'FILLETEDGE', label: 'Zaokrąglij krawędzie', aliases: ['FE', 'ZAOKR3D'], run: inModel(soften('fillet')) },
  { name: 'CHAMFEREDGE', label: 'Fazuj krawędzie', aliases: ['CE', 'FAZA3D'], run: inModel(soften('chamfer')) },
  { name: 'MOVEZ', label: 'Przesuń bryłę w pionie', aliases: ['MZ', 'PRZESUNZ'], run: inModel(moveZ) },
  { name: 'ROTATE3D', label: 'Obróć bryłę w przestrzeni', aliases: ['R3', '3DROTATE'], run: inModel(rotate3) },
];
export const SPACE: readonly CommandDef[] = [
  { name: '3D', label: 'Widok 3D i powrót do 2D', aliases: ['WIDOK3D', '3DORBIT'], bare: true, run: action('space') },
  { name: 'STEPOUT', label: 'Zapisz bryły jako STEP', aliases: ['STEP'], bare: true, run: action('step') },
  { name: 'STLOUT', label: 'Zapisz bryły jako STL', aliases: ['STL'], bare: true, run: action('stl') },
];
