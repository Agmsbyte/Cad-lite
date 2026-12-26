import { describeHole, moveFeature } from '../document/features';
import { type HoleSeen, holeUnder } from '../document/holeNotes';
import { type Frame, LOOKS, dot3, frameOf, unproject } from '../document/looks';
import { firstHit } from '../document/pierce';
import { FLAT, type ViewMap } from '../document/projection';
import { type ThreadSize, SCREWS, coreOf, threadsFor } from '../document/screws';
import { asFeature } from '../document/pocket';
import { beneath } from '../document/profile';
import { box3 } from '../document/solid';
import { placedSolids } from '../document/space';
import { type Draft, type Entity, type Feature, MODEL, type Slot, type SolidEnt, UNIT_MM } from '../document/types';
import { viewUnder, viewsOf } from '../document/viewSet';
import { type Vec3, scale3 } from '../geometry/mat3d';
import { type Vec, add, dist, v } from '../geometry/vec';
import { type Answer, type Ask, type CommandContext, type CommandDef, type Script, askNumber, askPoint, askText, needPoint } from '../interaction/command';
import type { Cylinder, HoleSpec } from '../kernel/protocol';
import { type Note, place as placeNote } from './leaders';
import { compute, placed } from './solids';

/** Otwór ustalony w oknie, w milimetrach, który czeka na wskazanie miejsc. */
let held: HoleSpec | null = null;
export const holdHole = (s: HoleSpec | null): void => { held = s; };

export const inUnits = (s: HoleSpec, k: number): HoleSpec => specOfFeature(moveFeature(asFeature(s), scale3(k)));
/** Same wymiary otworu, bez miejsca. */
export const specOfFeature = (f: Feature): HoleSpec => ({ ...(f.kind === 'boss' && { boss: true as const }), d: f.d, depth: f.depth, ...(f.flat && f.depth !== null && { flat: true as const }), ...(f.thread && { thread: f.thread }), ...(f.head && { head: f.head }), ...(f.slot && { slot: slotOf(f.slot) }) });
export const slotOf = ({ u: _, ...rest }: Slot): Omit<Slot, 'u'> => rest;

/** Otwór w miejscu p. Gdy na widoku leży kład, który nie pokazuje tu otworu, liczy się widok pod nim. */
export function holeSeen(ctx: CommandContext, p: Vec): HoleSeen | null {
  const { doc } = ctx;
  if (!doc.layout) return holeUnder(doc, p, null, 6 / ctx.view.scale);
  const [top, under] = [viewUnder(doc, [p]), viewUnder(doc, [p], beneath)];
  return (top && holeUnder(doc, p, top, 1)) ?? (under && under !== top ? holeUnder(doc, p, under, 1) : null);
}

export interface Aim { solid: SolidEnt; p: Vec3; dir: Vec3 }
/** Bryła pod wskazanym punktem i kierunek wiercenia: w modelu z góry, na rzucie w głąb od patrzącego. Napis = dlaczego się nie da. */
export function aim(ctx: CommandContext, at: Vec): Aim | string {
  const { doc } = ctx;
  let frame: Frame = LOOKS.top;
  let flat = at;
  let sources: readonly number[] | null = null;
  if (doc.layout) {
    const view = viewUnder(doc, [at], beneath);
    if (!view || view.detail || view.section || view.look === 'iso') return 'Otwór wskazuje się na zwykłym rzucie: z przodu, z góry albo z boku';
    if (doc.views.opened(view, doc.views.map(view).toPlane(at))) return 'W tym miejscu rzut pokazuje przekrój. Wskaż miejsce, w którym widać powierzchnię';
    [frame, flat, sources] = [frameOf(view), doc.views.map(view).toPlane(at), view.sources];
  }
  const { back } = frame;
  const base = unproject(frame, flat);
  const dir = { x: 0 - back.x, y: 0 - back.y, z: 0 - back.z };
  let best: { e: SolidEnt; owner: number; t: number; o: Vec3 } | null = null;
  for (const { solid: e, owner } of placedSolids(doc, (x) => doc.isVisible(x) && (!sources || sources.includes(x.id)))) {
    const b = box3(e);
    const top = Math.max(...[b.minX, b.maxX].flatMap((x) => [b.minY, b.maxY].flatMap((y) => [b.minZ, b.maxZ].map((z) => dot3({ x, y, z }, back))))) + 1;
    const o = { x: base.x + back.x * top, y: base.y + back.y * top, z: base.z + back.z * top };
    const t = firstHit(e, o, dir);
    // Bliżej patrzącego jest ta bryła, której powierzchnia leży wyżej wzdłuż kierunku patrzenia.
    if (t !== null && (!best || top - t > best.t)) best = { e, owner, t: top - t, o };
  }
  if (!best) return 'W tym miejscu nie ma bryły';
  const own = doc.entitiesOf(MODEL).get(best.owner);
  if (own?.type === 'insert') return `Ta bryła jest w bloku „${own.block}”. Otwórz go komendą BEDIT i wywierć otwór tam`;
  if (!best.e.shape.brep) return 'Ta bryła jest samą siatką i nie da się w niej wiercić. Wczytaj ją jako STEP';
  if (!doc.isEditable(best.e)) return 'Tej bryły nie można teraz zmienić: jej warstwa jest zablokowana albo leży poza edytowanym blokiem';
  return { solid: best.e, p: best.o, dir };
}

/** „15,10”, „15; 10,5” albo „15 10,5”. */
function pairOf(s: string): Vec | null {
  const m = /^\s*(-?\d+(?:[.,]\d+)?)\s*(?:;|\s)\s*(-?\d+(?:[.,]\d+)?)\s*$/.exec(s) ?? /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(s);
  return m && v(Number(m[1]!.replace(',', '.')), Number(m[2]!.replace(',', '.')));
}

/** Punkt podany odległością od innego; map to przejście między modelem a zakładką w tym miejscu. */
export function* offsetFrom(ctx: CommandContext, map: (p: Vec) => ViewMap): Generator<Ask, Vec | null, Answer> {
  const from = yield* needPoint('Punkt, od którego mierzysz');
  const d = pairOf((yield* askText('Odległość w prawo i w górę, np. 15,10')) ?? '');
  if (!d) { ctx.print('Podaj dwie liczby, np. 15,10 albo 12,5; 8'); return null; }
  const m = map(from);
  return m.toPaper(add(m.toPlane(from), d));
}

function* holes(ctx: CommandContext): Script {
  const { doc } = ctx;
  if (!held) { ctx.ui('hole'); return; }
  const mm = UNIT_MM[doc.modelSettings.units];
  const spec = inUnits(held, 1 / mm);
  held = null;
  if (doc.layout) { if (!viewsOf(doc, doc.active).length) { ctx.print('Na tym arkuszu nie ma rzutów brył. Wierć w modelu albo wstaw rzuty'); return; } } else ctx.ui('flat');
  const label = describeHole(asFeature(spec), mm, doc.modelSettings.comma ? ',' : '.');
  /** Przejście między modelem a bieżącą zakładką w tym miejscu. */
  const map = (p: Vec): ViewMap => { const view = doc.layout ? viewUnder(doc, [p], beneath) : null; return view ? doc.views.map(view) : FLAT; };
  const wide = Math.max(spec.d, spec.thread?.d ?? 0, spec.head?.d ?? 0) / 2;
  const ring = (p: Vec): Draft[] => { const { k } = map(p); return [...new Set([spec.d / 2, wide])].map((r) => ({ type: 'circle', c: p, r: r * k })); };
  const spots: { at: Vec; aim: Aim }[] = [];
  for (;;) {
    const p = yield* askPoint(`Środek otworu ${label}${spots.length ? `, wskazano ${spots.length}` : ''}`, { preview: (q) => [...spots.flatMap((s) => ring(s.at)), ...ring(q)], keywords: [{ key: 'O', label: 'Odległość od punktu' }] });
    if (p === null) break;
    let at: Vec;
    if (typeof p === 'string') {
      const to = yield* offsetFrom(ctx, map);
      if (!to) continue;
      at = to;
    } else at = p;
    const hit = aim(ctx, at);
    if (typeof hit === 'string') { ctx.print(hit); continue; }
    if (spots.some((s) => dist(s.at, at) < 1e-9)) continue;
    spots.push({ at, aim: hit });
  }
  if (!spots.length) return;
  const ready: SolidEnt[] = [];
  for (const id of new Set(spots.map((s) => s.aim.solid.id))) {
    const mine = spots.filter((s) => s.aim.solid.id === id);
    const e = mine[0]!.aim.solid;
    const shapes = yield* compute(ctx, 'Wiercę otwory', { op: 'hole', a: placed(e), spec, spots: mine.map(({ aim: { p, dir } }) => ({ p, dir })) });
    if (!shapes?.[0]) return;
    ready.push({ ...e, shape: shapes[0] });
  }
  for (const e of ready) ctx.tx.replace(e);
  ctx.print(`Wywiercono: ${spots.length > 1 ? `${spots.length}× ` : ''}${label}`);
}

// ── Gwint na gotowym walcu ──────────────────────────────────────────────────

/** Walec, którego końcem jest wskazana krawędź albo krawędź fazy przy nim; dir prowadzi od niej w głąb walca. */
function cylinderAt(list: readonly Cylinder[], line: readonly number[]): { c: Cylinder; at: Vec3; dir: Vec3; length: number } | null {
  const pts = Array.from({ length: line.length / 3 }, (_, i): Vec3 => ({ x: line[i * 3]!, y: line[i * 3 + 1]!, z: line[i * 3 + 2]! }));
  let best: { c: Cylinder; at: Vec3; dir: Vec3; length: number; gap: number } | null = null;
  if (pts.length < 4) return null;
  for (const c of list) {
    const length = Math.hypot(c.b.x - c.a.x, c.b.y - c.a.y, c.b.z - c.a.z);
    const dir = { x: (c.b.x - c.a.x) / length, y: (c.b.y - c.a.y) / length, z: (c.b.z - c.a.z) / length };
    const tol = Math.max(c.r * 1e-3, 1e-6);
    const t = pts.map((p) => dot3({ x: p.x - c.a.x, y: p.y - c.a.y, z: p.z - c.a.z }, dir));
    const r = pts.map((p, i) => Math.hypot(p.x - c.a.x - dir.x * t[i]!, p.y - c.a.y - dir.y * t[i]!, p.z - c.a.z - dir.z * t[i]!));
    if (!t.every((x) => Math.abs(x - t[0]!) < tol) || !r.every((x) => Math.abs(x - r[0]!) < tol)) continue;
    // Krawędź na samym walcu wygrywa; dalsza to druga krawędź fazy.
    const gap = Math.min(Math.abs(t[0]!), Math.abs(t[0]! - length)) + Math.abs(r[0]! - c.r);
    if (gap > c.r || (t[0]! > tol && t[0]! < length - tol) || (best && best.gap <= gap)) continue;
    best = t[0]! < length / 2 ? { c, at: c.a, dir, length, gap } : { c, at: c.b, dir: { x: 0 - dir.x, y: 0 - dir.y, z: 0 - dir.z }, length, gap };
  }
  return best;
}

/** Pyta o długość gwintu na walcu; słowem D zmienia się skok, a U usuwa gwint, który już jest. */
export function* threadLength(options: readonly ThreadSize[], first = 0, removable = false): Generator<Ask, { size: ThreadSize; length: number | null } | 'drop' | null, Answer> {
  for (let i = first; options.length;) {
    const size = options[i]!;
    const l: number | string | null = yield* askNumber(`Długość gwintu ${size.name}, Enter = cały walec`, { positive: true, keywords: [...(options.length > 1 ? [{ key: 'D', label: size.fine ? 'Inny skok' : 'Drobny skok' }] : []), ...(removable ? [{ key: 'U', label: 'Usuń gwint' }] : [])] });
    if (l === 'U') return 'drop';
    if (typeof l === 'string') { i = (i + 1) % options.length; continue; }
    return { size, length: l };
  }
  return null;
}

function* thread(ctx: CommandContext): Script {
  const { doc } = ctx;
  if (doc.layout) { ctx.print('Gwint nadaje się bryle w zakładce Model'); return; }
  const usable = (e: Entity): e is SolidEnt => e.type === 'solid' && !!e.shape.brep && doc.isEditable(e);
  if (![...doc.entities.values()].some(usable)) { ctx.print('Model nie ma brył z dokładnym kształtem. Utwórz bryłę albo wczytaj ją ze STEP'); return; }
  ctx.ui('space-open');
  const mm = UNIT_MM[doc.modelSettings.units];
  const n = (x: number) => String(Number(x.toFixed(3))).replace('.', ',');
  for (;;) {
    const a = yield { kind: 'edge', prompt: 'Wskaż okrągłą krawędź na początku gwintu', chosen: [] };
    if (a.t === 'enter') return;
    if (a.t !== 'edge') continue;
    const e = doc.entities.get(a.e.id) as SolidEnt;
    const r = yield { kind: 'wait', prompt: 'Sprawdzam walec', task: ctx.solve({ op: 'cylinders', a: placed(e) }) };
    if (r.t !== 'done') { if (r.t === 'failed') ctx.print(r.message); return; }
    const hit = cylinderAt(r.result.cylinders ?? [], e.shape.edges[a.i]!);
    if (!hit) { ctx.print('To nie jest krawędź walca. Wskaż okrąg na końcu wałka albo otworu'); continue; }
    // Kształt bywa przeskalowany razem z bryłą, a rozmiar gwintu dotyczy tego, co widać na rysunku.
    const unit = Math.hypot(e.m[0], e.m[1], e.m[2]) * mm;
    const size = hit.c.r * 2 * unit;
    const options = threadsFor(size, hit.c.inner);
    if (!options.length) {
      const of = (t: { d: number; drill: number }) => (hit.c.inner ? t.drill : t.d);
      const [below, above] = [[...SCREWS].reverse().find((t) => of(t) < size), SCREWS.find((t) => of(t) > size)];
      ctx.print(`Do średnicy ${n(size)} mm nie pasuje żaden gwint. Najbliższe: ${[below, above].flatMap((t) => (t ? [`${t.name} (Ø${n(of(t))})`] : [])).join(' i ')}`);
      continue;
    }
    for (;;) {
      const next = yield* threadLength(options);
      if (!next || next === 'drop') return;
      const { size: pick, length: l } = next;
      const length = l === null ? null : (l * mm) / unit;
      const { shape } = e;
      const near = (f: Feature) => { const d = { x: f.at.x - hit.at.x, y: f.at.y - hit.at.y, z: f.at.z - hit.at.z }; const t = dot3(d, hit.dir); return Math.abs(dot3(f.dir, hit.dir)) > 1 - 1e-6 && Math.abs(f.d - hit.c.r * 2) < hit.c.r * 1e-3 && Math.hypot(d.x - hit.dir.x * t, d.y - hit.dir.y * t, d.z - hit.dir.z * t) < hit.c.r * 1e-3 && Math.abs(t) <= hit.length + hit.c.r * 4; };
      const old = (shape.features ?? []).find(near);
      // Otwór zna swoje wejście, pogłębienie i dno; gwint do niego dochodzi, chyba że wskazano drugi koniec otworu na wylot.
      const far = !!old && old.depth === null && dot3(old.dir, hit.dir) < 0;
      if (far && old.head && length !== null) { ctx.print('Od strony bez pogłębienia gwint może iść tylko na całą długość. Naciśnij Enter albo wskaż drugą krawędź'); continue; }
      const start: Feature = old && hit.c.inner && (!far || old.head) ? old : { kind: hit.c.inner ? 'hole' : 'stud', at: hit.at, dir: hit.dir, d: hit.c.r * 2, depth: hit.length };
      const measured = yield { kind: 'wait', prompt: 'Mierzę walec', task: ctx.solve({ op: 'survey', a: { ...placed(e), mesh: { pos: shape.pos, idx: shape.idx }, features: [{ ...start, thread: { name: pick.name, d: pick.d / unit, core: (hit.c.inner ? size : coreOf(pick)) / unit, length: null } }] } }) };
      if (measured.t !== 'done') { if (measured.t === 'failed') ctx.print(measured.message); return; }
      const f = measured.result.features?.[0];
      if (!f?.thread) { ctx.print('Nie udało się zmierzyć tego walca'); return; }
      // Długość liczy się od czoła razem z fazą, a pod pogłębieniem od jego dna.
      const room = (f.depth ?? f.reach ?? hit.length) - (f.head?.kind === 'bore' ? f.head.depth : 0);
      const made: Feature = { ...f, thread: { ...f.thread, length: length === null || length >= room - 1e-6 ? null : length } };
      ctx.tx.replace({ ...e, shape: { ...shape, features: [...(shape.features ?? []).filter((x) => x !== old), made] } });
      ctx.print(`Gwint ${describeHole(moveFeature(made, scale3(unit / mm)), mm, doc.modelSettings.comma ? ',' : '.')}`);
      return;
    }
  }
}

// ── Opis ────────────────────────────────────────────────────────────────────

function* describe(ctx: CommandContext): Script {
  const { doc } = ctx;
  if (doc.layout && !viewsOf(doc, doc.active).length) { ctx.print('Na tym arkuszu nie ma rzutów brył'); return; }
  for (;;) {
    const p = yield* askPoint('Otwór, kieszeń albo gwint do opisania');
    if (!p || typeof p === 'string') return;
    const seen = holeSeen(ctx, p);
    if (!seen) { ctx.print('W tym miejscu nie ma otworu ani gwintu zrobionego komendą OTWOR lub GWINT'); continue; }
    const make = (at: Vec): Note => ({ type: 'leader', tips: [seen.tip(at)], at, text: seen.text, hole: true });
    placeNote(ctx, make(yield* needPoint(`Położenie opisu ${seen.text}`, { base: p, preview: (q) => [make(q)] })));
  }
}

export const HOLES: readonly CommandDef[] = [
  { name: 'HOLE', label: 'Otwór', aliases: ['OTWOR', 'OTWÓR'], run: holes },
  { name: 'THREAD', label: 'Gwint', aliases: ['GWINT'], run: thread, keepOnCancel: true },
  { name: 'HOLENOTE', label: 'Opis otworu', aliases: ['OPISOTWORU'], run: describe, keepOnCancel: true },
];
