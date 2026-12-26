import { type BBox, inflate, union } from '../geometry/bbox';
import { curveTouchesBox } from '../geometry/clip';
import { type Curve, arc, curveBox, seg } from '../geometry/curves';
import { type Vec, add, dist, mul, polar, v } from '../geometry/vec';
import { formatNumber } from './dimension';
import { trace } from './dimLinks';
import type { Drawing, EntityChange, Transaction } from './document';
import { describeHole } from './features';
import { holeMoves } from './holeMoves';
import { TITLE_H } from './layout';
import { type Frame, dot3, frameOf, project } from './looks';
import { type PartsShape, partsShape } from './parts';
import { pointsOf } from './points';
import { FLAT, type ViewMap, type ViewState, hiddenOn } from './projection';
import { textWidth } from './strokeFont';
import { local } from './tolerance';
import { type Draft, type Entity, type HoleAt, type HoleRow, type HoleTableEnt, type Layout, type PartsCol, type PartsEnt, type Settings, UNIT_MM, type ViewEnt, paperUnit } from './types';

/**
 * Tabela otworów z jednego rzutu. Wiersze są zapisane w obiekcie, bo numer raz nadany otworowi ma przy nim zostać;
 * numery na rzucie i znak punktu zerowego rysuje sam rzut na podstawie swojej tabeli.
 */

// ── Otwory widoczne z danej strony ──────────────────────────────────────────

/** Otwór na płaszczyźnie rzutu, w jednostkach modelu. */
export interface SeenHole { readonly x: number; readonly y: number; /** Największy promień, który widać. */ readonly r: number; readonly d: number; readonly text: string; readonly of: HoleRow['of'] }

export function seenHoles(list: readonly HoleAt[], frame: Frame, mm: number, separator: string): SeenHole[] {
  return list.flatMap(({ owner, f }): SeenHole[] => {
    if (f.kind === 'stud' || f.kind === 'boss') return [];
    // Otwór na wylot widać z obu stron, a nieprzelotowy tylko od strony wejścia.
    const toward = -dot3(f.dir, frame.back);
    if ((f.depth === null ? Math.abs(toward) : toward) < 1 - 1e-6) return [];
    const { x, y } = project(frame, f.at);
    return [{ x, y, r: f.slot ? (Math.min(f.d, f.slot.length) / 2) * Math.SQRT2 : Math.max(f.d, f.thread?.d ?? 0, f.head?.d ?? 0) / 2, d: f.d, text: describeHole(f, mm, separator), of: f.id === undefined ? [] : [[owner, f.id]] }];
  });
}

// ── Numeracja ───────────────────────────────────────────────────────────────

/** Bez I, O i Q, bo na rysunku mylą się z cyframi. */
const LETTERS = 'ABCDEFGHJKLMNPRSTUVWXYZ';
export function letterOf(i: number): string { return (i >= LETTERS.length ? letterOf(Math.floor(i / LETTERS.length) - 1) : '') + LETTERS[i % LETTERS.length]!; }
const rank = (letters: string): number => [...letters].reduce((n, c) => n * LETTERS.length + LETTERS.indexOf(c) + 1, 0);
const split = (name: string): [string, number] => { const m = /^([A-Z]+)(\d+)$/.exec(name); return m ? [m[1]!, Number(m[2])] : ['', 0]; };

/**
 * Wiersze dla otworów, które widać teraz. Każdy otwór zatrzymuje swój numer: poznajemy go po numerze w bryle, a gdy ten się zmienił, po miejscu.
 * Litera oznacza rodzaj, więc otwór, który zmienił rozmiar, przechodzi do innej, chyba że zmieniła się cała grupa.
 */
export function nameHoles(before: readonly HoleRow[], from: Vec, seen: readonly SeenHole[], zero: Vec): HoleRow[] {
  const near = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));
  // Śruba przechodzi przez kilka części; ich jednakowe otwory w jednej osi to jedno miejsce.
  const holes: SeenHole[] = [];
  const spot = new Map<string, number>();
  for (const h of seen) {
    const key = `${h.x.toFixed(5)}|${h.y.toFixed(5)}|${h.text}`;
    const i = spot.get(key);
    if (i === undefined) { spot.set(key, holes.length); holes.push(h); } else holes[i] = { ...holes[i]!, of: [...holes[i]!.of, ...h.of] };
  }

  const old = before.map((r) => ({ r, x: from.x + r.x, y: from.y + r.y, keys: new Set(r.of.map((k) => k.join('/'))) }));
  const heir = new Array<HoleRow | undefined>(holes.length);
  const taken = new Set<HoleRow>();
  const byKey = new Map<string, typeof old>();
  for (const o of old) for (const k of o.keys) byKey.set(k, [...(byKey.get(k) ?? []), o]);
  const match = (test: (h: SeenHole, o: (typeof old)[number]) => boolean, pool: (h: SeenHole) => readonly (typeof old)[number][]) => holes.forEach((h, i) => {
    if (heir[i]) return;
    const o = pool(h).find((x) => !taken.has(x.r) && test(h, x));
    if (o) { heir[i] = o.r; taken.add(o.r); }
  });
  const same = (h: SeenHole, o: (typeof old)[number]) => near(h.x, o.x) && near(h.y, o.y);
  const mine = (h: SeenHole) => h.of.flatMap((k) => byKey.get(k.join('/')) ?? []);
  match(same, mine);
  match(() => true, mine);
  match((h, o) => same(h, o) && h.text === o.r.text, () => old);

  // Litera zatrzymuje swój rodzaj, dopóki ma go choć jeden otwór; dopiero potem bierze ten, na który zmieniła się jej grupa.
  const kinds = new Map<string, string>();
  const groups = new Map<string, { was: string; now: string[] }>();
  holes.forEach((h, i) => { const r = heir[i]; if (!r) return; const [l] = split(r.name); const g = groups.get(l) ?? { was: r.text, now: [] }; g.now.push(h.text); groups.set(l, g); });
  const claimed = new Set<string>();
  const claim = (l: string, text: string) => { if (!claimed.has(text) && !kinds.has(l)) { kinds.set(l, text); claimed.add(text); } };
  for (const [l, g] of groups) if (g.now.includes(g.was)) claim(l, g.was);
  for (const [l, g] of groups) { const count = (t: string) => g.now.filter((x) => x === t).length; claim(l, g.now.reduce((a, b) => (count(b) > count(a) ? b : a))); }

  const letter = new Map([...kinds].map(([l, text]) => [text, l]));
  const fresh = [...new Map(holes.filter((h) => !letter.has(h.text)).map((h) => [h.text, h.d]))].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0], 'pl', { numeric: true }));
  for (const [text] of fresh) { let i = 0; while (kinds.has(letterOf(i))) i++; kinds.set(letterOf(i), text); letter.set(text, letterOf(i)); }

  const last = new Map<string, number>();
  const name = holes.map((h, i) => {
    const r = heir[i];
    if (!r || kinds.get(split(r.name)[0]) !== h.text) return '';
    const [l, n] = split(r.name);
    last.set(l, Math.max(last.get(l) ?? 0, n));
    return r.name;
  });
  const order = holes.map((_, i) => i).filter((i) => !name[i]).sort((a, b) => { const [p, q] = [holes[a]!, holes[b]!]; return (near(p.x, q.x) ? 0 : p.x - q.x) || p.y - q.y; });
  for (const i of order) { const l = letter.get(holes[i]!.text)!; const n = (last.get(l) ?? 0) + 1; last.set(l, n); name[i] = `${l}${n}`; }

  // Różnica na ostatnich cyfrach to zaokrąglenia silnika, a nie zmiana.
  const keep = (a: number, b: number | undefined) => (b !== undefined && Math.abs(a - b) < 1e-9 ? b : a);
  return holes.map((h, i): HoleRow => ({ name: name[i]!, x: keep(h.x - zero.x, heir[i]?.x), y: keep(h.y - zero.y, heir[i]?.y), r: keep(h.r, heir[i]?.r), text: h.text, of: h.of }))
    .sort((a, b) => { const [p, q] = [split(a.name), split(b.name)]; return rank(p[0]) - rank(q[0]) || p[1] - q[1]; });
}

/** Te same otwory ponumerowane od początku. */
export const renumbered = (t: HoleTableEnt): HoleTableEnt => ({ ...t, rows: nameHoles([], t.zero, t.rows.map((r) => ({ ...r, x: t.zero.x + r.x, y: t.zero.y + r.y, d: r.r * 2 })), t.zero) });

/** Tabela liczona od innego punktu; null = od lewego dolnego rogu rzutu. */
export function fromZero(doc: Drawing, t: HoleTableEnt, zero: Vec | null): HoleTableEnt {
  const { corner: _, ...rest } = t;
  const view = viewOf(doc, t);
  const at = zero ?? (view && cornerOf(doc, view)) ?? t.zero;
  return { ...rest, zero: at, ...(!zero && { corner: true }), rows: t.rows.map((r) => ({ ...r, x: r.x + t.zero.x - at.x, y: r.y + t.zero.y - at.y })) };
}

// ── Na rzucie ───────────────────────────────────────────────────────────────

export const fitsTable = (e: Entity | undefined): e is ViewEnt => e?.type === 'view' && e.look !== 'iso' && !e.section && !e.detail;
export const viewOf = (doc: Drawing, t: HoleTableEnt): ViewEnt | null => {
  const space = doc.spaceOf(t.id);
  const e = space === null ? undefined : doc.entitiesOf(space).get(t.view);
  return e?.type === 'view' ? e : null;
};
const separator = (doc: Drawing) => (doc.modelSettings.comma ? ',' : '.');
export const holesOn = (doc: Drawing, e: ViewEnt): SeenHole[] => (fitsTable(e) ? seenHoles(doc.views.features(e), frameOf(e), UNIT_MM[doc.modelSettings.units], separator(doc)) : []);

/** Lewy dolny róg tego, co widać; zanim silnik policzy linie, wystarczy prostopadłościan wokół bryły. */
export function cornerOf(doc: Drawing, e: ViewEnt): Vec | null {
  const b = doc.views.current(e) && doc.views.extent(e);
  if (b) return v(b.minX, b.minY);
  const box = doc.views.box(e.sources);
  if (!box) return null;
  const pts = [box.minX, box.maxX].flatMap((x) => [box.minY, box.maxY].flatMap((y) => [box.minZ, box.maxZ].map((z) => project(frameOf(e), { x, y, z }))));
  return v(Math.min(...pts.map((p) => p.x)), Math.min(...pts.map((p) => p.y)));
}

/** Nowa tabela rzutu; null, gdy z tej strony nie widać żadnego otworu. */
export function holeTable(doc: Drawing, e: ViewEnt, p: Vec, zero: Vec | null): Draft & { type: 'holes' } | null {
  const at = zero ?? cornerOf(doc, e);
  const rows = at && nameHoles([], at, holesOn(doc, e), at);
  return rows?.length ? { type: 'holes', p, view: e.id, zero: at!, ...(!zero && { corner: true as const }), rows } : null;
}

const settled = (t: HoleTableEnt, next: HoleTableEnt): HoleTableEnt => (JSON.stringify(t) === JSON.stringify(next) ? t : next);

/** Tabela po zmianie bryły. lost: punktu, na którym stało zero, już nie ma, więc zostaje ono w tym samym miejscu przestrzeni. */
export function followTable(doc: Drawing, t: HoleTableEnt, old: ViewState, now: ViewState): { table: HoleTableEnt; lost: boolean } {
  const from = now.from!;
  const frame = frameOf(now.e);
  let zero: Vec | null = null;
  let lost = false;
  if (t.corner) zero = cornerOf(doc, now.e);
  else {
    const hole = holeMoves(old.from!.holes, from.holes, frame, FLAT, FLAT)?.point(t.zero);
    if (hole !== undefined) zero = hole;
    else {
      const [h0, h1] = [pointsOf([...old.from!.visible, ...old.from!.hidden]), pointsOf([...from.visible, ...from.hidden])];
      zero = trace(h0, h1, t.zero, null);
      // Punkt wskazany poza bryłą nie ma czego pilnować.
      if (!zero) lost = h0.some((h) => dist(h.p, t.zero) < 1e-6 * (1 + Math.hypot(h.p.x, h.p.y)));
    }
    if (hole === null) lost = true;
  }
  const at = zero && dist(zero, t.zero) > 1e-9 ? zero : t.zero;
  return { table: settled(t, { ...t, zero: at, rows: nameHoles(t.rows, t.zero, seenHoles(from.holes ?? [], frame, now.mm, separator(doc)), at) }), lost };
}

const isTable = (e: Entity | undefined): e is HoleTableEnt => e?.type === 'holes';

/** Wołane przed zatwierdzeniem transakcji: tabela idzie za ustawieniami swojego rzutu i nie zostaje bez niego. */
export function refreshHoleTables(doc: Drawing, tx: Transaction, changes: readonly EntityChange[], settings: boolean): string[] {
  const notes: string[] = [];
  for (const c of changes) {
    if (!isTable(c.after) || c.before) continue;
    const list = doc.entitiesOf(c.space);
    const view = list.get(c.after.view);
    const twin = [...list.values()].some((e) => isTable(e) && e.id !== c.key && e.view === (c.after as HoleTableEnt).view);
    if (fitsTable(view) && !twin) continue;
    tx.erase(c.key);
    notes.push(twin ? 'Ten rzut ma już swoją tabelę otworów, więc jej kopia nie powstała' : 'Tabela otworów działa tylko na arkuszu ze swoim rzutem, więc jej kopia nie powstała');
  }
  const views = new Map(changes.flatMap((c) => (c.before?.type === 'view' ? [[c.key, c] as const] : [])));
  for (const space of doc.layouts.keys()) for (const t of [...doc.entitiesOf(space).values()]) {
    if (!isTable(t)) continue;
    const c = views.get(t.view);
    if (c && !c.after) { tx.erase(t.id); notes.push('Razem z rzutem usunięto jego tabelę otworów'); continue; }
    const [was, now] = [c?.before as ViewEnt | undefined, doc.entitiesOf(space).get(t.view)];
    const turned = !!was && now?.type === 'view' && was.look !== now.look;
    if (now?.type !== 'view' || !(turned || (was && was.sources !== now.sources) || settings)) continue;
    // Po obróceniu rzutu dawny punkt zerowy leży na innej płaszczyźnie, więc liczymy znów od rogu.
    const corner = turned || t.corner;
    const zero = (corner && cornerOf(doc, now)) || t.zero;
    const { corner: _, ...rest } = t;
    const next = settled(t, { ...rest, zero, ...(corner && { corner: true as const }), rows: nameHoles(t.rows, turned ? v(NaN, NaN) : t.zero, holesOn(doc, now), zero) });
    if (next !== t) tx.replace(next);
    if (turned && !t.corner) notes.push('Rzut patrzy z innej strony, więc tabela otworów liczy znów od jego lewego dolnego rogu');
  }
  return notes;
}

// ── Oznaczenia na rzucie ────────────────────────────────────────────────────

const TEXT = 2.5;

/** Numery przy otworach i znak punktu zerowego, w milimetrach arkusza. */
export function holeMarks(t: HoleTableEnt, map: ViewMap, lines: readonly Curve[]): { curves: Curve[]; drafts: Draft[]; box: BBox | null } {
  const h = TEXT * (t.size ?? 1);
  const spots = t.rows.map((r) => ({ name: r.name, q: v(t.zero.x + r.x, t.zero.y + r.y), r: r.r * map.k })).filter((s) => !hiddenOn(map, s.q)).map((s) => ({ ...s, c: map.toPaper(s.q) }));
  const around = lines.map((c) => ({ c, box: curveBox(c) }));
  const placed: BBox[] = [];
  const touches = (a: BBox, b: BBox) => a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY;
  const drafts: Draft[] = [];
  let box: BBox | null = null;
  const grow = (b: BBox) => { box = box ? union(box, b) : b; };
  for (const s of spots) {
    const [a, b] = [(textWidth(s.name) * h) / 2, h / 2];
    const reach = s.r + 2 * a + 9;
    const near = around.filter((x) => touches(x.box, { minX: s.c.x - reach, minY: s.c.y - reach, maxX: s.c.x + reach, maxY: s.c.y + reach }));
    let best: { cost: number; at: Vec; own: BBox } | null = null;
    // Najchętniej po skosie w prawo i w górę, bo tam nie biegną osie; gdy jest ciasno, dalej od otworu.
    [0.6, 2.6, 5].forEach((gap, ring) => [1, 3, 7, 5, 0, 2, 4, 6].forEach((k, i) => {
      if (best && best.cost < ring * 3) return;
      const u = polar(v(0, 0), (k * Math.PI) / 4, 1);
      const side = (n: number) => (Math.abs(n) > 0.1 ? Math.sign(n) : 0);
      const at = add(add(s.c, mul(u, s.r + gap)), v(side(u.x) * a, side(u.y) * b));
      const own = inflate({ minX: at.x - a, minY: at.y - b, maxX: at.x + a, maxY: at.y + b }, 0.25);
      const cost = ring * 3 + i * 0.1 + near.filter((x) => touches(x.box, own) && curveTouchesBox(x.c, own)).length * 2 + placed.filter((p) => touches(p, own)).length * 50;
      if (!best || cost < best.cost) best = { cost, at, own };
    }));
    const { at, own } = best!;
    placed.push(own);
    grow(own);
    drafts.push({ type: 'text', p: at, text: s.name, h, rot: 0, ha: 'center', va: 'middle', weight: 0.25 });
  }
  if (hiddenOn(map, t.zero)) return { curves: [], drafts, box };
  const mark = zeroMark(map.toPaper(t.zero), h);
  grow(mark.box);
  return { curves: mark.curves, drafts: [...drafts, ...mark.drafts], box };
}

/** Znak punktu zerowego jak w programach obrabiarek: kółko z dwiema zaczernionymi ćwiartkami, a obok kierunki osi. */
export function zeroMark(o: Vec, h = TEXT): { curves: Curve[]; drafts: Draft[]; box: BBox } {
  const [r, l] = [1.6, 9];
  const solid = (pts: Vec[]): Draft => ({ type: 'hatch', pattern: 'SOLID', scale: 1, angle: 0, weight: 0.18, loops: [{ closed: true, pts }] });
  const curves: Curve[] = [arc(o, r, 0, 2 * Math.PI)];
  const drafts: Draft[] = [{ type: 'circle', c: o, r, weight: 0.25 }, ...[0, 2].map((q) => solid([o, ...Array.from({ length: 7 }, (_, i) => polar(o, ((q + i / 6) * Math.PI) / 2, r))]))];
  let box: BBox = { minX: o.x - r, minY: o.y - r, maxX: o.x + l, maxY: o.y + l };
  for (const [u, w, name] of [[v(1, 0), v(0, 1), 'X'], [v(0, 1), v(1, 0), 'Y']] as const) {
    const [from, tip, neck] = [add(o, mul(u, r)), add(o, mul(u, l)), add(o, mul(u, l - 2))];
    const at = add(add(o, mul(u, l - h * 0.4)), mul(w, -h));
    curves.push(seg(from, tip));
    drafts.push({ type: 'line', a: from, b: tip, weight: 0.25 }, solid([tip, add(neck, mul(w, 0.4)), add(neck, mul(w, -0.4))]), { type: 'text', p: at, text: name, h, rot: 0, ha: 'center', va: 'middle', weight: 0.25 });
    box = union(box, inflate({ minX: at.x, minY: at.y, maxX: at.x, maxY: at.y }, h / 2));
  }
  return { curves, drafts, box };
}

// ── Wygląd tabeli ───────────────────────────────────────────────────────────

const COLS: readonly PartsCol[] = [{ title: 'Ozn.', w: 14, ha: 'center' }, { title: 'X', w: 18, ha: 'center' }, { title: 'Y', w: 18, ha: 'center' }, { title: 'Opis', w: 44 }];
const WIDTH = COLS.reduce((n, c) => n + c.w, 0);
/** Odstęp między kolumnami podzielonej tabeli. */
const GUTTER = 4;

/** Treść komórek; z niej korzysta rysunek i CSV. */
export function holeCells(t: Pick<HoleTableEnt, 'rows'>, s: Settings): { cols: readonly PartsCol[]; rows: string[][] } {
  const n = (x: number) => local(formatNumber(x, s.decimals), s);
  return { cols: COLS, rows: t.rows.map((r) => [r.name, n(r.x), n(r.y), r.text]) };
}

/** Wykaz części albo tabela otworów rozłożone na linie i teksty. */
export function tableShape(e: Pick<PartsEnt, 'type' | 'p' | 'cols' | 'rows' | 'up' | 'size'> | Pick<HoleTableEnt, 'type' | 'p' | 'rows' | 'split' | 'size'>, s: Settings): PartsShape {
  if (e.type === 'parts') return partsShape(e, s);
  const { cols, rows } = holeCells(e, s);
  const per = e.split ?? Math.max(1, rows.length);
  const step = (WIDTH + GUTTER) * (e.size ?? 1) * paperUnit(s);
  const parts = Array.from({ length: Math.max(1, Math.ceil(rows.length / per)) }, (_, i) => partsShape({ p: v(e.p.x + i * step, e.p.y), cols, rows: rows.slice(i * per, (i + 1) * per), up: false, ...(e.size && { size: e.size }) }, s));
  return { lines: parts.flatMap((p) => p.lines), texts: parts.flatMap((p) => p.texts), box: parts.map((p) => p.box).reduce(union) };
}

/** Dzieli tabelę tak, żeby zmieściła się na arkuszu poniżej swojego miejsca. */
export function fitted<T extends Pick<HoleTableEnt, 'type' | 'p' | 'rows' | 'split' | 'size'>>(t: T, l: Pick<Layout, 'width' | 'height' | 'frame'>, s: Settings): T {
  const { split: _, ...whole } = t;
  // Nad tabelką rysunkową jest mniej miejsca niż obok niej.
  const floor = (w: number) => (l.frame ? 10 + (t.p.x + w > l.width - 10 - Math.min(180, l.width - 30) ? TITLE_H + 2 : 0) : 5);
  const height = (per: number) => tableShape({ ...whole, split: per } as T, s).box;
  for (let per = t.rows.length; per > 5; per--) { const b = height(per); if (b.minY >= floor(b.maxX - b.minX)) return (per === t.rows.length ? whole : { ...whole, split: per }) as T; }
  return (t.rows.length > 5 ? { ...whole, split: 5 } : whole) as T;
}

/** Tabela z podaną liczbą wierszy w kolumnie. Szersza niż dotąd odsuwa się od prawego brzegu arkusza. */
export function columns(t: HoleTableEnt, per: number, l: Pick<Layout, 'width' | 'frame'>, s: Settings): HoleTableEnt {
  const { split: _, ...whole } = t;
  const next: HoleTableEnt = per >= t.rows.length ? whole : { ...whole, split: Math.max(1, Math.round(per)) };
  const over = tableShape(next, s).box.maxX - Math.max(l.width - (l.frame ? 10 : 5), tableShape(t, s).box.maxX);
  return over > 0 ? { ...next, p: v(next.p.x - over, next.p.y) } : next;
}

/** Miejsce w prawym górnym rogu arkusza, przy ramce. */
export function tablePlace(l: Pick<Layout, 'width' | 'height' | 'frame'>, t: Pick<HoleTableEnt, 'type' | 'rows'>, s: Settings): Vec {
  const edge = l.frame ? 10 : 5;
  let p = v(l.width - edge - WIDTH, l.height - edge);
  for (let i = 0; i < 8; i++) {
    const b = tableShape(fitted({ ...t, p }, l, s), s).box;
    const over = b.maxX - (l.width - edge);
    if (over < 0.01) break;
    p = v(p.x - over, p.y);
  }
  return p;
}
