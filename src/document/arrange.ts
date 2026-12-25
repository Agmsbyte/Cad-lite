import { type BBox, boxOf, isEmpty, union } from '../geometry/bbox';
import { curveTouchesBox } from '../geometry/clip';
import type { Curve } from '../geometry/curves';
import { translation } from '../geometry/mat';
import { type Vec, dist } from '../geometry/vec';
import type { Drawing, EntityChange, Transaction } from './document';
import { type Context, boundsOf, curvesOf, transform } from './entity';
import { isMark } from './finish';
import { SCALES, TITLE_H, scaleLabel } from './layout';
import { frameOf, project } from './looks';
import { isProfile, lineOf } from './profile';
import type { ViewLines, ViewMap } from './projection';
import { carryAngle, withSkip } from './dimLinks';
import { type Entity, type EntityId, type Layout, type ViewEnt } from './types';

/**
 * Rozsuwanie rzutów na arkuszu. Rzut stanowi jedną całość ze swoimi wymiarami i dopiskami. Rzuty stojące w jednej osi
 * mają wspólną zmienną położenia, więc po rozsunięciu nadal są w tej osi.
 */

/** Najmniejszy odstęp między rzutami i od przeszkód; gdy brakuje miejsca, próbujemy ciaśniej. */
const GAPS = [10, 6, 3];
/** Nachodzenie mniejsze niż pół milimetra to jeszcze nie kolizja. */
const SLACK = 0.5;
/** Dopisek stojący tak blisko rzutu należy do niego. */
const NEAR = 8;

interface Item {
  key: string;
  view: ViewEnt | null;
  box: BBox;
  /** Sam rzut bez wymiarów i dopisków. */
  core: BBox;
  /** Wypełnia cały swój prostokąt, np. tabela; inaczej liczą się tylko kreski. */
  solid: boolean;
  curves: readonly Curve[];
  /** Obiekty bez powiązania, które jadą z rzutem. */
  notes: readonly Entity[];
}

/** Rzuty, które stoją we wspólnych osiach; izometria i szczegół mogą stać gdziekolwiek. */
const inLine = (e: ViewEnt): boolean => e.look !== 'iso' && !e.detail && !isProfile(e);

/** Stan sprzed zmiany: pozwala odróżnić nową kolizję od układu, który ktoś celowo ustawił. */
/** Dokąd przechodzą punkty papieru, gdy zmienia się skala albo przerwania rzutu. */
interface Carry { readonly to: (p: Vec) => Vec; readonly k: number; readonly torn: ViewMap['torn'] }
export interface Before { layout?: Layout; /** Zmiana skali rzutów, za którą powiązane opisy pójdą dopiero przy zatwierdzaniu. */ pending?: ReadonlyMap<EntityId, Carry>; lines?: ReadonlyMap<EntityId, ViewLines>; entities?: ReadonlyMap<EntityId, Entity | undefined> }

const width = (b: BBox): number => b.maxX - b.minX;
const height = (b: BBox): number => b.maxY - b.minY;
const cross = (a: BBox, b: BBox): BBox => ({ minX: Math.max(a.minX, b.minX), minY: Math.max(a.minY, b.minY), maxX: Math.min(a.maxX, b.maxX), maxY: Math.min(a.maxY, b.maxY) });
const apart = (a: BBox, b: BBox, slack = SLACK): boolean => { const c = cross(a, b); return width(c) <= slack || height(c) <= slack; };
const moved = (b: BBox, d: Vec): BBox => ({ minX: b.minX + d.x, minY: b.minY + d.y, maxX: b.maxX + d.x, maxY: b.maxY + d.y });

/** Pole wewnątrz ramki albo kartka z małym marginesem. */
const areaOf = (l: Layout): BBox => (l.frame ? { minX: 20, minY: 10, maxX: l.width - 10, maxY: l.height - 10 } : { minX: 5, minY: 5, maxX: l.width - 5, maxY: l.height - 5 });

function itemsOf(doc: Drawing, layout: Layout, was: Before = {}, pending?: ReadonlyMap<EntityId, Carry>): Item[] {
  const ctx = doc.contextOf(layout.id);
  const own = [...doc.entitiesOf(layout.id).values()];
  const list = was.entities
    ? [...own.flatMap((e) => (was.entities!.has(e.id) ? [was.entities!.get(e.id)] : [e])), ...[...was.entities].flatMap(([id, e]) => (own.some((x) => x.id === id) ? [] : [e]))].filter((e): e is Entity => !!e)
    : own;
  const seen = list.filter((e) => doc.isVisible(e));
  const placed = seen.filter((e): e is ViewEnt => e.type === 'view' && !!doc.views.state(e).from);
  const views = placed.filter((e) => doc.views.tie(e) !== 'on')
    .map((view) => ({ view, lines: was.lines?.get(view.id) ?? doc.views.lines(view), box: null as BBox | null, curves: [] as Curve[], notes: [] as Entity[] }));
  const byId = new Map(views.map((x) => [x.view.id, x]));
  for (const x of views) { x.box = x.lines.box; x.curves = [...x.lines.visible, ...x.lines.hidden, ...x.lines.marks]; }
  // Kład na widoku jest jego częścią: razem zajmują miejsce i razem się przesuwają.
  for (const e of placed) {
    const host = isProfile(e) && !byId.has(e.id) ? byId.get(e.section.parent) : undefined;
    if (!host) continue;
    const lines = was.lines?.get(e.id) ?? doc.views.lines(e);
    host.box = union(host.box!, lines.box);
    host.curves.push(...lines.visible);
    byId.set(e.id, host);
  }
  const out: Item[] = [];
  const sheet = layout.width * layout.height;
  for (const e of seen) {
    if (e.type === 'view') continue;
    let box = boundsOf(e, ctx);
    const size = width(box) * height(box);
    if (isEmpty(box) || size > sheet * 0.35) continue;
    const links = (e.type === 'dim' || e.type === 'leader') && e.links ? Object.values(e.links) as EntityId[] : [];
    let host = links.map((id) => byId.get(id)).find(Boolean);
    const map = host && pending?.get(host.view.id);
    if (map) box = boxOf([{ x: box.minX, y: box.minY }, { x: box.maxX, y: box.maxY }].map((p) => map.to(p)));
    // Znak zbiorczy dotyczy całego arkusza, więc nie jedzie z rzutem, na który trafił.
    const fixed = e.type === 'parts' || e.type === 'holes' || e.type === 'viewport' || (isMark(e) && !!e.finish.all);
    if (!host && !fixed && doc.isEditable(e)) {
      // Wymiar i odnośnik poznajemy po tym, co wskazują, bo sam opis stoi nieraz daleko od rzutu.
      const [points, reach] = e.type === 'dim' ? [[e.a, e.b], 1] as const : e.type === 'leader' ? [e.tips, 1] as const : [[{ x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 }], NEAR] as const;
      const near = views.filter(({ lines: { box: b } }) => points.every((c) => c.x > b.minX - reach && c.x < b.maxX + reach && c.y > b.minY - reach && c.y < b.maxY + reach) && size < width(b) * height(b) * 1.5).filter(({ view }) => doc.isEditable(view));
      host = near.sort((a, b) => width(a.lines.box) * height(a.lines.box) - width(b.lines.box) * height(b.lines.box))[0];
      host?.notes.push(e);
    }
    const curves = curvesOf(e, ctx, 0.1);
    if (host) { host.box = union(host.box!, box); host.curves.push(...curves); }
    else out.push({ key: String(e.id), view: null, box, core: box, solid: fixed || e.type === 'text' || e.type === 'image' || e.type === 'insert', curves, notes: [] });
  }
  if (layout.frame) {
    const w = Math.min(180, layout.width - 30);
    const box = { minX: layout.width - 10 - w, minY: 10, maxX: layout.width - 10, maxY: 10 + TITLE_H };
    out.push({ key: 'tabelka', view: null, box, core: box, solid: true, curves: [], notes: [] });
  }
  // Rzut na zablokowanej warstwie stoi w miejscu, więc dla pozostałych jest przeszkodą.
  return [...views.map((x): Item => ({ key: String(x.view.id), view: doc.isEditable(x.view) ? x.view : null, box: x.box!, core: x.lines.body, solid: false, curves: x.curves, notes: x.notes })), ...out];
}

/** Czy punkt leży w pustym środku rzutu, czyli z każdej strony ma jakąś jego kreskę? */
function enclosed({ core, curves }: Item, p: Vec): boolean {
  const e = 1e-6;
  const rays: BBox[] = [
    { minX: p.x, maxX: core.maxX + 1, minY: p.y - e, maxY: p.y + e }, { minX: core.minX - 1, maxX: p.x, minY: p.y - e, maxY: p.y + e },
    { minX: p.x - e, maxX: p.x + e, minY: p.y, maxY: core.maxY + 1 }, { minX: p.x - e, maxX: p.x + e, minY: core.minY - 1, maxY: p.y },
  ];
  return p.x > core.minX && p.x < core.maxX && p.y > core.minY && p.y < core.maxY && rays.every((r) => curves.some((k) => curveTouchesBox(k, r)));
}

/** Czy kreski naprawdę się spotykają? Same prostokąty izometrii potrafią zachodzić na siebie pustymi rogami. */
function collide(a: Item, b: Item): boolean {
  if (apart(a.box, b.box)) return false;
  const c = cross(a.box, b.box);
  const inside = (i: Item) => i.solid || i.curves.some((k) => curveTouchesBox(k, c)) || (!!i.view && enclosed(i, { x: (c.minX + c.maxX) / 2, y: (c.minY + c.maxY) / 2 }));
  return inside(a) && inside(b);
}

const outside = (b: BBox, area: BBox): boolean => b.minX < area.minX - SLACK || b.minY < area.minY - SLACK || b.maxX > area.maxX + SLACK || b.maxY > area.maxY + SLACK;
const pair = (a: Item, b: Item): string => `${a.key}|${b.key}`;

/** Klucze kolizji; true = zachodzi sam rzut, false = tylko jego wymiary albo dopiski. */
function conflicts(items: readonly Item[], area: BBox): Map<string, boolean> {
  const out = new Map<string, boolean>();
  items.forEach((a, i) => {
    if (!a.view) return;
    if (outside(a.box, area)) out.set(a.key, outside(a.core, area));
    for (const b of items.slice(i + 1)) if (collide(a, b)) out.set(pair(a, b), !apart(a.core, b.core));
  });
  return out;
}

/** Rzuty, które na coś zachodzą albo wychodzą poza ramkę. Pusta lista = arkusz jest czytelny. */
export const collisions = (doc: Drawing, layout: Layout): string[] => [...conflicts(itemsOf(doc, layout), areaOf(layout)).keys()];

// ── Szukanie układu ─────────────────────────────────────────────────────────

/** Zależność w jednym kierunku: zmienna b musi się przesunąć o co najmniej c więcej niż a; -1 = nieruchoma przeszkoda. */
interface Rule { a: number; b: number; c: number }

/** Najmniejsze przesunięcia spełniające zależności i granice pola; null = nie da się. */
function solve(n: number, lo: readonly number[], hi: readonly number[], rules: readonly Rule[]): number[] | null {
  const low = [...lo];
  const high = [...hi];
  // Najwcześniejsze i najpóźniejsze położenie każdej zmiennej; po n przebiegach muszą się ustalić.
  for (let k = 0; ; k++) {
    let changed = false;
    for (const { a, b, c } of rules) {
      const from = a < 0 ? 0 : low[a]!;
      const to = b < 0 ? 0 : high[b]!;
      if (b < 0 ? from + c > 1e-9 : false) return null;
      if (b >= 0 && from + c > low[b]! + 1e-9) { low[b] = from + c; changed = true; }
      if (a >= 0 && to - c < high[a]! - 1e-9) { high[a] = to - c; changed = true; }
      if (a < 0 && b < 0 && c > 1e-9) return null;
    }
    if (low.some((x, i) => x > high[i]! + 1e-9)) return null;
    if (!changed) break;
    if (k > n + 2) return null;
  }
  // Każda zmienna zostaje jak najbliżej zera; próbujemy od lewej i od prawej i bierzemy mniejszy ruch.
  const run = (forward: boolean): number[] => {
    const d = low.map((x, i) => Math.min(high[i]!, Math.max(x, 0)));
    for (let k = 0; k <= n + 1; k++) {
      let changed = false;
      for (const { a, b, c } of rules) {
        if (a < 0 || b < 0 || d[b]! - d[a]! >= c - 1e-9) continue;
        if (forward) d[b] = Math.min(high[b]!, d[a]! + c); else d[a] = Math.max(low[a]!, d[b]! - c);
        if (d[b]! - d[a]! < c - 1e-9) { if (forward) d[a] = d[b]! - c; else d[b] = d[a]! + c; }
        changed = true;
      }
      if (!changed) return d;
    }
    return d;
  };
  const fits = (d: readonly number[]) => d.every((x, i) => x >= low[i]! - 1e-6 && x <= high[i]! + 1e-6) && rules.every(({ a, b, c }) => (b < 0 ? 0 : d[b]!) - (a < 0 ? 0 : d[a]!) >= c - 1e-6);
  const cost = (d: readonly number[]) => d.reduce((s, x) => s + Math.abs(x), 0);
  const good = [run(true), run(false), low].filter(fits).sort((p, q) => cost(p) - cost(q));
  return good[0] ?? null;
}

interface Node { x: Rule[]; y: Rule[]; at: Vec[]; cost: number }

/** Przesunięcie każdego elementu albo null, gdy nie ma na to miejsca. */
function place(doc: Drawing, items: readonly Item[], area: BBox, gap: number, allowed: ReadonlySet<string>): Vec[] | null {
  // Rzuty w jednej osi dzielą zmienną. Izometria i przeszkody są niezależne.
  const [xs, ys]: [number[], number[]] = [[], []];
  const key = (list: number[], same: (e: ViewEnt) => boolean) => items.forEach((it, i) => {
    const e = it.view;
    const old = e && inLine(e) ? items.findIndex((o, j) => j < i && !!o.view && inLine(o.view) && same(e) && Math.abs(list === xs ? o.view.p.x - e.p.x : o.view.p.y - e.p.y) < 1e-6) : -1;
    list.push(!e ? -1 : old >= 0 ? list[old]! : i);
  });
  key(xs, () => true);
  key(ys, () => true);
  // Kład połączony osią ze swoim rzutem zostaje na przedłużeniu linii cięcia.
  items.forEach((it, i) => {
    if (!it.view || !isProfile(it.view)) return;
    const { section } = it.view;
    const j = items.findIndex((o) => o.view?.id === section.parent);
    const on = items[j]?.view;
    const l = on && doc.views.tie(it.view, on) === 'line' ? lineOf(frameOf(on), section) : null;
    if (!l) return;
    if (Math.abs(l.n.x) > 1e-6) xs[i] = xs[j]!;
    if (Math.abs(l.n.y) > 1e-6) ys[i] = ys[j]!;
  });
  const n = items.length;
  // W ostatniej, najciaśniejszej próbie rzut może sięgać samej ramki.
  const rim = gap === GAPS.at(-1) ? 0 : gap;
  const bounds = (vars: readonly number[], a: 'minX' | 'minY', b: 'maxX' | 'maxY') => {
    const [lo, hi] = [new Array<number>(n).fill(0), new Array<number>(n).fill(0)];
    const set = new Set<number>();
    items.forEach((it, i) => {
      const k = vars[i]!;
      if (k < 0) return;
      const free = allowed.has(it.key);
      // Od ramki obowiązuje taki sam odstęp jak między rzutami; rzut stojący bliżej może tam zostać.
      const [near0, near1] = [it.box[a] - area[a], area[b] - it.box[b]];
      const inset = (d: number) => (d >= 0 ? Math.min(rim, d) : rim);
      const [l, h] = [inset(near0) - near0, near1 - inset(near1)];
      const [p, q] = [free ? Math.min(l, 0) : l, free ? Math.max(h, 0) : h];
      lo[k] = set.has(k) ? Math.max(lo[k]!, p) : p;
      hi[k] = set.has(k) ? Math.min(hi[k]!, q) : q;
      set.add(k);
    });
    return { lo, hi };
  };
  const [bx, by] = [bounds(xs, 'minX', 'maxX'), bounds(ys, 'minY', 'maxY')];

  /** Element i ma stać po lewej (axis x) albo poniżej (y) elementu j. */
  const rule = (axis: 'x' | 'y', i: number, j: number): Rule | null => {
    const [a, b, vars] = axis === 'x' ? [items[i]!.box.maxX, items[j]!.box.minX, xs] as const : [items[i]!.box.maxY, items[j]!.box.minY, ys] as const;
    // Istniejący mniejszy odstęp wolno zachować: to czyjś wybór.
    const c = a - b + (b - a >= 0 ? Math.min(gap, b - a) : gap);
    if (vars[i] === vars[j]) return c <= 1e-9 ? { a: -1, b: -1, c: 0 } : null;
    return { a: vars[i]!, b: vars[j]!, c };
  };
  const finish = (x: Rule[], y: Rule[]): Node | null => {
    const [dx, dy] = [solve(n, bx.lo, bx.hi, x), solve(n, by.lo, by.hi, y)];
    if (!dx || !dy) return null;
    const at = items.map((_, i) => ({ x: xs[i]! < 0 ? 0 : dx[xs[i]!]!, y: ys[i]! < 0 ? 0 : dy[ys[i]!]! }));
    return { x, y, at, cost: at.reduce((s, d) => s + Math.hypot(d.x, d.y), 0) };
  };

  // Rzuty w jednej osi mogą się minąć tylko wzdłuż niej i bez zmiany kolejności.
  const [x0, y0]: [Rule[], Rule[]] = [[], []];
  const middle = (b: BBox, axis: 'x' | 'y') => (axis === 'x' ? b.minX + b.maxX : b.minY + b.maxY);
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    if (!items[i]!.view || !items[j]!.view || allowed.has(pair(items[i]!, items[j]!))) continue;
    const axis = xs[i] === xs[j] ? 'y' : ys[i] === ys[j] ? 'x' : null;
    if (!axis) continue;
    const first = middle(items[i]!.box, axis) <= middle(items[j]!.box, axis);
    const r = rule(axis, first ? i : j, first ? j : i);
    if (!r) return null;
    (axis === 'x' ? x0 : y0).push(r);
  }
  const start = finish(x0, y0);
  if (!start) return null;
  // Najtańszy układ rozwijamy pierwszy; każda kolizja daje cztery sposoby minięcia się.
  const open = [start];
  for (let k = 0; open.length && k < 2500; k++) {
    let best = 0;
    for (let i = 1; i < open.length; i++) if (open[i]!.cost < open[best]!.cost) best = i;
    const node = open.splice(best, 1)[0]!;
    let hit: [number, number] | null = null;
    outer: for (let i = 0; i < n; i++) {
      if (!items[i]!.view) continue;
      for (let j = i + 1; j < n; j++) if (!allowed.has(pair(items[i]!, items[j]!)) && !apart(moved(items[i]!.box, node.at[i]!), moved(items[j]!.box, node.at[j]!), 1e-6)) { hit = [i, j]; break outer; }
    }
    if (!hit) return node.at;
    const [i, j] = hit;
    for (const [axis, a, b] of [['x', i, j], ['x', j, i], ['y', i, j], ['y', j, i]] as const) {
      const r = rule(axis, a, b);
      if (!r) continue;
      const next = axis === 'x' ? finish([...node.x, r], node.y) : finish(node.x, [...node.y, r]);
      if (next) open.push(next);
    }
  }
  return null;
}

/** fine = nic nie zachodzi, moved = rozsunięto, tight = w tej skali nie ma miejsca i nic się nie zmieniło. */
export type Arranged = 'fine' | 'moved' | 'tight';

export function arrange(doc: Drawing, tx: Transaction, layout: Layout, was?: Before): Arranged {
  const items = itemsOf(doc, layout, {}, was?.pending);
  const area = areaOf(layout);
  const old = was ? conflicts(itemsOf(doc, layout, was), areaOf(was.layout ?? layout)) : new Map<string, boolean>();
  // Nowa jest kolizja, której nie było, albo taka, w której dawniej stykał się tylko opis, a teraz sam rzut.
  if (![...conflicts(items, area)].some(([k, hard]) => !old.has(k) || (hard && !old.get(k)))) return 'fine';
  const allowed = new Set([...old].flatMap(([k, hard]) => (hard ? [k] : [])));
  for (const gap of GAPS) {
    const at = place(doc, items, area, gap, allowed);
    if (at) { shift(tx, items, at); return 'moved'; }
  }
  return 'tight';
}

function shift(tx: Transaction, items: readonly Item[], at: readonly Vec[]): void {
  tx.arranged = true;
  items.forEach((it, i) => {
    const d = at[i]!;
    if (!it.view || Math.hypot(d.x, d.y) < 1e-6) return;
    const m = translation(d);
    // Wymiary i odnośniki powiązane z rzutem przeniesie zatwierdzenie transakcji.
    for (const e of [it.view, ...it.notes]) tx.replace(transform(e, m));
  });
}

/**
 * Opisy bez zaczepienia po zmianie skali rzutu: punkty zmierzone na bryle idą za nią, a odległość opisu od obrysu
 * i jego wielkość zostają. Wymiar nadal pokazuje tę samą wartość.
 */
function rescaled(e: Entity, m: Carry, body: BBox, ctx: Context): Entity {
  const { k } = m;
  const beside = (p: Vec): Vec => {
    const on = { x: Math.min(Math.max(p.x, body.minX), body.maxX), y: Math.min(Math.max(p.y, body.minY), body.maxY) };
    const q = m.to(on);
    return { x: q.x + p.x - on.x, y: q.y + p.y - on.y };
  };
  const by = (from: Vec, to: Vec) => transform(e, translation({ x: to.x - from.x, y: to.y - from.y }));
  // Rozsunięte części przesuwają wierzchołek kąta, więc sam kąt trzeba złożyć od nowa.
  if (e.type === 'dim' && e.kind === 'angular' && e.c) { const next = carryAngle(e, m.to, m.torn); if (dist(next.c!, m.to(e.c)) > 1e-6) return next; }
  if (e.type === 'dim') return withSkip({ ...e, a: m.to(e.a), b: m.to(e.b), at: beside(e.at), ...(e.c && { c: m.to(e.c) }), factor: (e.factor ?? 1) / k }, m);
  if (e.type === 'leader' && e.tips[0]) return by(e.tips[0], m.to(e.tips[0]));
  const b = boundsOf(e, ctx);
  const c = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
  return by(c, beside(c));
}

/** Przekształcenie, któremu ulega rzut między dwoma stanami na papierze. */
const between = (doc: Drawing, a: ViewEnt, b: ViewEnt): Carry => { const [from, to] = [doc.views.map(a), doc.views.map(b)]; return { to: (p) => to.toPaper(from.toPlane(p)), k: to.k / from.k, torn: to.torn }; };

/** Zmniejsza skalę rzutów do pierwszej znormalizowanej, przy której wszystko się mieści. Zwraca ją albo null. */
export function shrink(doc: Drawing, tx: Transaction, layout: Layout): number | null {
  const items = itemsOf(doc, layout);
  const area = areaOf(layout);
  const ctx = doc.contextOf(layout.id);
  const main = items.find((i) => i.view && inLine(i.view))?.view ?? items.find((i) => i.view)?.view;
  if (!main) return null;
  const step = (scale: number, k: number) => SCALES.find((s) => s >= scale * k * 0.9999) ?? scale * k;
  for (const scale of SCALES.filter((s) => s > main.scale)) {
    const k = scale / main.scale;
    const next = items.map((it): Item => {
      if (!it.view) return it;
      const own = step(it.view.scale, k);
      const { body } = doc.views.lines(it.view);
      // Bryła maleje względem punktu rzutu, a opisy wokół niej zachowują swoją wielkość.
      const view = { ...it.view, scale: own };
      const m = between(doc, it.view, view);
      const b = boxOf([{ x: body.minX, y: body.minY }, { x: body.maxX, y: body.maxY }].map((p) => m.to(p)));
      return { ...it, view, core: b, notes: it.notes.map((e) => rescaled(e, m, body, ctx)), box: { minX: b.minX - (body.minX - it.box.minX), minY: b.minY - (body.minY - it.box.minY), maxX: b.maxX + (it.box.maxX - body.maxX), maxY: b.maxY + (it.box.maxY - body.maxY) } };
    });
    // Miejsce cięcia przesuwa się na papierze razem ze skalą, a kład za nim.
    next.forEach((it, i) => {
      const e = it.view;
      const on = e && isProfile(e) ? next.find((o) => o.view?.id === e.section.parent)?.view : null;
      const was = on && items.find((o) => o.view?.id === on.id)?.view;
      if (!e || !on || !was || doc.views.tie(items[i]!.view!, was) !== 'line') return;
      const at = project(frameOf(on), e.o);
      const [p, q] = [doc.views.mapOf(was).toPaper(at), doc.views.mapOf(on).toPaper(at)];
      const d = { x: q.x - p.x, y: q.y - p.y };
      next[i] = { ...it, view: { ...e, p: { x: e.p.x + d.x, y: e.p.y + d.y } }, box: moved(it.box, d), core: moved(it.core, d), notes: it.notes.map((x) => transform(x, translation(d))) };
    });
    for (const gap of GAPS.slice(0, 2)) {
      const at = place(doc, next, area, gap, new Set());
      if (!at) continue;
      for (const it of next) if (it.view) for (const e of [it.view, ...it.notes]) tx.replace(e);
      shift(tx, next, at);
      return scale;
    }
  }
  return null;
}

// ── Zmiany w transakcji ─────────────────────────────────────────────────────

export const SPREAD = 'Rozsunięto rzuty, żeby na nic nie zachodziły';
export const noRoom = (doc: Drawing, l: Layout): string => {
  const scale = [...doc.entitiesOf(l.id).values()].find((e): e is ViewEnt => e.type === 'view' && inLine(e))?.scale;
  return `Rzuty nie mieszczą się na arkuszu „${l.name}”${scale ? ` w skali ${scaleLabel(scale)}` : ''}. Wybierz większy format albo wpisz ROZSUN, a dobiorę mniejszą skalę`;
};

/**
 * Wołane przed zatwierdzeniem transakcji: dłuższy wykaz, inny format albo inna skala robią sobie miejsce w tym samym kroku cofania.
 * Przesunięcie ręką niczego nie wyzwala, bo ustawienie jest wtedy wyborem użytkownika.
 */
export function refreshArrangement(doc: Drawing, tx: Transaction, changes: readonly EntityChange[], layouts: readonly { before?: Layout; after?: Layout }[]): string[] {
  const notes: string[] = [];
  for (const layout of [...doc.layouts.values()]) {
    const sized = layouts.find((c) => c.after?.id === layout.id && c.before && (c.before.width !== layout.width || c.before.height !== layout.height || c.before.frame !== layout.frame));
    const ctx = doc.contextOf(layout.id);
    const room = (e: Entity | undefined) => (e && (e.type === 'parts' || e.type === 'holes' || (isMark(e) && e.finish.dock)) ? boundsOf(e, ctx) : null);
    const grown = changes.filter((c) => {
      if (c.space !== layout.id || !c.after) return false;
      if (c.after.type === 'view') return c.before?.type === 'view' && (c.before.scale !== c.after.scale || c.before.breaks !== c.after.breaks);
      const [a, b] = [room(c.before), room(c.after)];
      return !!b && (!a || width(b) > width(a) + SLACK || height(b) > height(a) + SLACK);
    });
    if (!sized && !grown.length) continue;
    const pending = new Map(grown.flatMap((c) => (c.before?.type === 'view' && c.after?.type === 'view' ? [[c.key, between(doc, c.before, c.after)] as const] : [])));
    const entities = new Map(changes.filter((c) => c.space === layout.id).map((c) => [c.key, c.before]));
    // Opis zmieniony razem z rzutem jest już tam, gdzie miał być.
    if (pending.size) for (const it of itemsOf(doc, layout, { entities })) {
      const m = it.view && pending.get(it.view.id);
      if (m) for (const e of it.notes) if (!entities.has(e.id)) tx.replace(rescaled(e, m, doc.views.lines(it.view!).body, ctx));
    }
    const result = arrange(doc, tx, layout, { pending, ...(sized?.before && { layout: sized.before }), entities });
    if (result === 'moved') notes.push(SPREAD);
    if (result === 'tight') notes.push(noRoom(doc, layout));
  }
  return notes;
}
