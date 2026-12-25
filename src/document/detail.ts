import { type Curve, endOf, isFull, startOf, tangentAt } from '../geometry/curves';
import { apply, inverse } from '../geometry/mat';
import { type Vec, angleOf, dist, mul, normAngle, sub } from '../geometry/vec';
import type { Drawing, EntityChange, Transaction } from './document';
import { openKey } from './half';
import { SCALES } from './layout';
import { frameOf, project, unproject } from './looks';
import { type ViewLines, type ViewState, viewMatrix } from './projection';
import type { Entity, ViewEnt } from './types';

/**
 * Szczegół to rzut, który pokazuje koło wycięte z innego rzutu w większej skali. Ma te same linie co rzut macierzysty,
 * więc silnik niczego nie liczy drugi raz. Środek koła to punkt o szczegółu, który na papierze trafia w p.
 */

/** Wszystkie linie rzutu, także te, które szczegół ucina; tylko po nich da się poznać prawdziwe końce i środki. */
export const wholeLines = (l: ViewLines): readonly Curve[] => l.whole ?? [...l.visible, ...l.hidden];

/** Kółko na rzucie macierzystym w milimetrach papieru; null, gdy rzutu już nie ma. */
export function detailCircle(doc: Drawing, e: ViewEnt): { c: Vec; r: number } | null {
  const on = e.detail && doc.views.parent(e);
  if (!on) return null;
  const m = doc.views.map(on);
  return { c: m.toPaper(project(frameOf(on), e.o)), r: e.detail!.r * m.k };
}

/** Szczegół ze środkiem w innym miejscu rzutu macierzystego. */
export function centred(doc: Drawing, e: ViewEnt, at: Vec): ViewEnt {
  const on = doc.views.parent(e);
  return on ? { ...e, o: unproject(frameOf(on), doc.views.map(on).toPlane(at)) } : e;
}

/** Skala szczegółu: znormalizowana, co najmniej dwa razy większa, taka, żeby koło miało na papierze ok. 4 cm. */
export function detailScale(scale: number, radius: number): number {
  const list = SCALES.filter((s) => s <= (scale / 2) * 1.0001).reverse();
  return list.find((s) => (radius * scale) / s >= 14.9) ?? list.at(-1) ?? scale / 2;
}

// ── Zmiany ──────────────────────────────────────────────────────────────────

/** Cechy rysunku, po których poznaje się miejsce: końce kresek razem z kierunkiem, w którym odchodzą, i środki łuków. */
function features(curves: readonly Curve[]): { p: Vec; key: string }[] {
  const way = (d: Vec) => String(Math.round((normAngle(angleOf(d)) * 720) / Math.PI) % 1440);
  return curves.flatMap((c) => [
    ...(c.t === 'arc' && isFull(c) ? [] : [{ p: startOf(c), key: way(tangentAt(c, 0)) }, { p: endOf(c), key: way(mul(tangentAt(c, 1), -1)) }]),
    ...(c.t === 'arc' ? [{ p: c.c, key: 'środek' }] : []),
  ]);
}

/**
 * Bryła się zmieniła: szczegół idzie za tym, co powiększa. Szukamy przesunięcia, po którym najwięcej cech z koła trafia
 * na takie same cechy nowego rzutu. Porównanie całego wzoru naraz nie myli sąsiednich krawędzi, a przy remisie, np. gdy w kole
 * jest jeden z kilku jednakowych narożników, decyduje otoczenie koła i dopiero potem mniejszy ruch.
 */
export function followDetail(e: ViewEnt, old: ViewState, now: ViewState): ViewEnt {
  const f = frameOf(now.e);
  if (!e.detail || JSON.stringify(frameOf(old.e)) !== JSON.stringify(f) || (old.from && now.from && openKey(old.from) !== openKey(now.from))) return e;
  const { r } = e.detail;
  const flat = (s: ViewState) => { const back = inverse(viewMatrix(s.e, s.mm)); return features(wholeLines(s.lines)).map((x) => ({ ...x, p: apply(back, x.p) })); };
  const c = project(f, e.o);
  const sorted = flat(old).map((x) => ({ ...x, away: dist(x.p, c) })).sort((a, b) => a.away - b.away);
  const inside = sorted.filter((x) => x.away <= r).slice(0, 40);
  const outside = sorted.filter((x) => x.away > r).slice(0, 40);
  const next = flat(now);
  if (!inside.length) return e;

  const cell = r * 1e-3;
  const spot = (p: Vec) => `${Math.round(p.x / cell)},${Math.round(p.y / cell)}`;
  const target = new Map<string, Set<string>>();
  for (const x of next) { const k = spot(x.p); let s = target.get(k); if (!s) target.set(k, (s = new Set())); s.add(x.key); }
  // Punkt przy granicy oczka siatki może wpaść do sąsiedniego.
  const around = (n: number): number[] => { const k = Math.round(n / cell); const rest = n / cell - k; return rest > 0.49 ? [k, k + 1] : rest < -0.49 ? [k, k - 1] : [k]; };
  const has = (x: number, y: number, key: string) => around(x).some((i) => around(y).some((j) => target.get(`${i},${j}`)?.has(key)));
  const byKey = new Map<string, Vec[]>();
  for (const x of next) { const l = byKey.get(x.key); if (l) l.push(x.p); else byKey.set(x.key, [x.p]); }

  let best = { d: { x: 0, y: 0 }, n: 0, more: 0, far: 0 };
  const tried = new Set<string>();
  const attempt = (d: Vec) => {
    const k = spot(d);
    if (tried.has(k)) return;
    tried.add(k);
    let n = 0;
    // Dalej nie ma po co liczyć, gdy reszta cech nie wystarczy do poprawienia wyniku.
    for (let i = 0; i < inside.length && n + inside.length - i >= best.n; i++) if (has(inside[i]!.p.x + d.x, inside[i]!.p.y + d.y, inside[i]!.key)) n++;
    if (n < best.n) return;
    const more = outside.reduce((s, x) => s + (has(x.p.x + d.x, x.p.y + d.y, x.key) ? 1 : 0), 0);
    const far = Math.hypot(d.x, d.y);
    if (n > best.n || more > best.more || (more === best.more && far < best.far)) best = { d, n, more, far };
  };
  attempt({ x: 0, y: 0 });
  // Wystarczą przesunięcia, które przenoszą kilka cech najbliższych środka; w ogromnym rzucie jeszcze mniej.
  for (const x of inside.slice(0, next.length > 15000 ? 4 : 12)) for (const p of byKey.get(x.key) ?? []) attempt(sub(p, x.p));
  // Gdy pasuje mniej niż połowa, tego miejsca już nie ma i kółko zostaje tam, gdzie było.
  if (best.far < r * 1e-6 || best.n * 2 < inside.length) return e;
  const s = unproject(f, best.d);
  return { ...e, o: { x: e.o.x + s.x, y: e.o.y + s.y, z: e.o.z + s.z } };
}

const isView = (e: Entity | undefined): e is ViewEnt => e?.type === 'view';

/** Wołane przed zatwierdzeniem transakcji: szczegół patrzy z tej samej strony i na te same bryły co jego rzut. */
export function refreshDetails(doc: Drawing, tx: Transaction, changes: readonly EntityChange[]): string[] {
  const notes: string[] = [];
  for (const c of changes) {
    if (!isView(c.before) || c.before.detail) continue;
    const now = isView(c.after) ? c.after : null;
    if (now && now.look === c.before.look && now.section === c.before.section && now.half === c.before.half && now.cutouts === c.before.cutouts && now.sources === c.before.sources) continue;
    for (const e of [...doc.entitiesOf(c.space).values()]) {
      if (!isView(e) || e.detail?.parent !== c.key) continue;
      if (!now) { notes.push(`Szczegół ${e.detail.name} został na arkuszu, ale nie ma już rzutu z jego kółkiem`); continue; }
      const { section: _, half: _h, cutouts: _c, ...rest } = e;
      tx.replace({ ...rest, look: now.look, sources: now.sources, ...(now.section && { section: now.section }), ...(now.half && { half: now.half }), ...(now.cutouts && { cutouts: now.cutouts }) });
    }
  }
  return notes;
}
