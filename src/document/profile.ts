import { type BBox, emptyBox, union } from '../geometry/bbox';
import { curveBox } from '../geometry/curves';
import type { Vec3 } from '../geometry/mat3d';
import { type Vec, add, dot, mul, perp, sub, v } from '../geometry/vec';
import type { Drawing, EntityChange, Transaction } from './document';
import { type Frame, dot3, frameOf, project, sectionFrame, unproject } from './looks';
import type { Entity, Projection, Section, ViewEnt } from './types';
import { sectionName } from './viewSet';

/**
 * Kład to przekrój, który pokazuje sam obrys cięcia, obrócony o 90° wokół linii cięcia. Punkt o jest środkiem tego obrysu
 * i leży na płaszczyźnie cięcia, a na papierze trafia w p. Dzięki temu kład na widoku stoi dokładnie w miejscu cięcia.
 */

const cross3 = (a: Vec3, b: Vec3): Vec3 => ({ x: a.y * b.z - a.z * b.y + 0, y: a.z * b.x - a.x * b.z + 0, z: a.x * b.y - a.y * b.x + 0 });
const mix = (a: Vec3, s: number, b: Vec3, t: number): Vec3 => ({ x: a.x * s + b.x * t + 0, y: a.y * s + b.y * t + 0, z: a.z * s + b.z * t + 0 });

/** Tyle milimetrów od linii cięcia wystarczy, żeby kład na niej stanął. */
const PULL = 7;

export const isProfile = (e: Entity | undefined): e is ViewEnt & { section: Section } => e?.type === 'view' && !!e.section?.profile && !e.detail;

/** Rzut, na którym się pracuje; kład na widoku tylko na nim leży. */
export const beneath = (e: ViewEnt): boolean => e.section?.profile !== 'on';

/** Osie kładu: linia cięcia o kierunku d zostaje na papierze taka jak na rzucie, a patrzymy w kierunku n prostopadłym do niej. */
export function revolved(parent: Frame, d: Vec, n: Vec): Frame {
  const back = mix(unproject(parent, n), -1, parent.back, 0);
  const along = unproject(parent, d);
  const depth = cross3(back, along);
  return { right: mix(along, d.x, depth, -d.y), up: mix(along, d.y, depth, d.x), back };
}

/** Linia cięcia na płaszczyźnie rzutu: jej kierunek i kierunek patrzenia. null, gdy płaszczyzna nie jest na nim widoczna jako linia. */
export function lineOf(parent: Frame, s: Frame): { d: Vec; n: Vec } | null {
  const n = mul(project(parent, s.back), -1);
  if (Math.hypot(n.x, n.y) < 0.999) return null;
  const d = perp(n);
  return { n, d: d.y < -1e-9 || (Math.abs(d.y) <= 1e-9 && d.x < 0) ? mul(d, -1) : d };
}

/** Środek obrysu na płaszczyźnie kładu: oś wałka, a gdy jej nie ma, środek prostokąta, w którym obrys się mieści. */
export function centreOf(p: Projection): Vec | null {
  if (!p.visible.length) return null;
  const b = p.visible.reduce((x: BBox, c) => union(x, curveBox(c)), emptyBox());
  const mid = v((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2);
  // Oś widziana od czoła to dwie kreski o wspólnym środku. Rowek nie przesuwa jej, choć przesuwa środek obrysu.
  const centres = p.axes.flatMap((c) => (c.t === 'seg' ? [mul(add(c.a, c.b), 0.5)] : []));
  const size = Math.hypot(b.maxX - b.minX, b.maxY - b.minY);
  const near = centres.filter((c, i) => centres.some((o, j) => j !== i && Math.hypot(o.x - c.x, o.y - c.y) < size * 1e-6)).sort((s, t) => Math.hypot(s.x - mid.x, s.y - mid.y) - Math.hypot(t.x - mid.x, t.y - mid.y))[0];
  return near && Math.hypot(near.x - mid.x, near.y - mid.y) < size * 0.2 ? near : mid;
}

/** Kład z punktem o w środku obrysu; płaszczyzna się nie zmienia. */
export function centred3(s: Section, c: Vec): Vec3 {
  const deep = dot3(s.through, s.back);
  const q = unproject(s, c);
  return mix(q, 1, s.back, deep);
}

const mapOf = (doc: Drawing, on: ViewEnt) => doc.views.mapOf(on);
/** Miejsce cięcia na papierze: tu na rzucie macierzystym leży środek kładu. */
const spotOf = (doc: Drawing, on: ViewEnt, o: Vec3): Vec => mapOf(doc, on).toPaper(project(frameOf(on), o));

/** Najbliższy punkt linii cięcia; pull = 0 przyciąga z każdej odległości. */
function onLine(doc: Drawing, on: ViewEnt, e: ViewEnt, p: Vec, pull = 0): Vec {
  const l = lineOf(frameOf(on), e.section!);
  if (!l) return p;
  const off = dot(sub(p, spotOf(doc, on, e.o)), l.n);
  return !pull || Math.abs(off) < pull ? sub(p, mul(l.n, off)) : p;
}

/** Kład postawiony w punkcie p: na widoku albo obok niego, przyciągnięty do linii cięcia. */
export function stood(doc: Drawing, e: ViewEnt, p: Vec): ViewEnt {
  const on = doc.views.parent(e);
  if (!on) return { ...e, p };
  if (e.section!.profile === 'on') return { ...e, p: spotOf(doc, on, e.o), scale: on.scale };
  return { ...e, p: e.scale === on.scale ? onLine(doc, on, e, p, PULL) : p };
}

/** Kład przeciągnięty do punktu p. Ten na widoku przesuwa się tylko w poprzek linii cięcia i pokazuje przekrój w nowym miejscu. */
export function slid(doc: Drawing, e: ViewEnt, p: Vec): ViewEnt {
  const on = doc.views.parent(e);
  const l = on && lineOf(frameOf(on), e.section!);
  if (!on || !l || e.section!.profile !== 'on') return stood(doc, e, p);
  const f = frameOf(on);
  const o = mix(e.o, 1, unproject(f, l.n), dot(sub(mapOf(doc, on).toPlane(p), project(f, e.o)), l.n));
  return stood(doc, { ...e, o, section: { ...e.section!, through: o } }, p);
}
/** Kład z cięciem przesuniętym do punktu p na rzucie macierzystym; stojący na linii cięcia idzie za nią. */
export function recut(doc: Drawing, e: ViewEnt, p: Vec): ViewEnt {
  if (e.section!.profile === 'on') return slid(doc, e, p);
  const on = doc.views.parent(e)!;
  const joined = doc.views.tie(e) === 'line';
  const at = slid(doc, { ...e, section: { ...e.section!, profile: 'on' }, scale: on.scale }, p);
  const next: ViewEnt = { ...e, o: at.o, section: { ...at.section!, profile: 'beside' } };
  return joined ? { ...next, p: onLine(doc, on, next, e.p) } : next;
}

/** Kład, którego cięcie przeszło na rzucie o wektor by; stojący na linii cięcia idzie za nią. */
export function carried(doc: Drawing, e: ViewEnt, by: Vec): ViewEnt {
  const on = doc.views.parent(e)!;
  const joined = doc.views.tie(e) === 'line';
  const step = unproject(frameOf(on), by);
  const next: ViewEnt = { ...e, o: mix(e.o, 1, step, 1), section: { ...e.section!, through: mix(e.section!.through, 1, step, 1) } };
  return joined ? { ...next, p: onLine(doc, on, next, e.p) } : e.section!.profile === 'on' ? stood(doc, next, e.p) : next;
}

/** Przekrój jako kład. Potrzebuje policzonych linii, bo z nich bierze środek obrysu. */
export function asProfile(doc: Drawing, e: ViewEnt, profile: 'beside' | 'on'): ViewEnt | null {
  const on = doc.views.parent(e);
  const l = on && e.section && !e.section.path && lineOf(frameOf(on), e.section);
  if (!on || !l) return null;
  if (e.section!.profile) return stood(doc, { ...e, section: { ...e.section!, profile } }, e.p);
  const old = doc.views.current(e);
  const c = old?.cuts?.length ? centreOf({ ...old, visible: old.cuts.flatMap((x) => x.loops[0]!.pts.map((q) => ({ t: 'seg' as const, a: q, b: q }))) }) : null;
  if (!c) return null;
  const o = centred3(e.section!, c);
  const { breaks: _, tear: _t, ...rest } = e;
  return stood(doc, { ...rest, o, hidden: false, section: { ...e.section!, ...revolved(frameOf(on), l.d, l.n), through: o, profile } }, e.p);
}
/** Kład jako zwykły przekrój z literami, na tym samym miejscu arkusza. Z widoku schodzi obok niego. */
export function asSection(doc: Drawing, e: ViewEnt): ViewEnt | null {
  const on = doc.views.parent(e);
  const l = on && lineOf(frameOf(on), e.section!);
  if (!on || !l) return null;
  const { profile, ...section } = e.section!;
  const body = doc.views.lines(on).body;
  const p = profile === 'on' ? v(body.maxX + 20 + (body.maxY - body.minY) / 2, e.p.y) : e.p;
  return { ...e, p, o: on.o, section: { ...section, ...sectionFrame(frameOf(on), l.n) } };
}

/**
 * Wołane przed zatwierdzeniem transakcji: kład idzie za rzutem, przez który przechodzi cięcie. Kład na widoku trzyma się miejsca
 * cięcia i znika razem z widokiem, a stojący obok zostaje na przedłużeniu linii cięcia.
 */
export function refreshProfiles(doc: Drawing, tx: Transaction, changes: readonly EntityChange[]): string[] {
  const notes: string[] = [];
  const by = new Map(changes.map((c) => [c.key, c]));
  for (const c of changes) {
    if (c.before?.type !== 'view' || c.before.detail) continue;
    const was = c.before;
    const now = c.after?.type === 'view' ? c.after : null;
    for (const e of [...doc.entitiesOf(c.space).values()]) {
      if (!isProfile(e) || e.section.parent !== c.key) continue;
      const on = e.section.profile === 'on';
      if (!now) { if (on) tx.erase(e.id); continue; }
      if (on && !lineOf(frameOf(now), e.section)) {
        notes.push(`Kład ${e.section.name}–${e.section.name} stoi teraz obok, bo z tej strony nie widać miejsca cięcia`);
        const { body } = doc.views.lines(now);
        tx.replace({ ...e, p: v(e.p.x, body.minY - 25), section: { ...e.section, profile: 'beside' } });
        continue;
      }
      const own = by.get(e.id);
      const before = own?.before?.type === 'view' ? own.before : e;
      if (on) { put(tx, e, stood(doc, e, e.p)); continue; }
      if (doc.views.tie(before, was) !== 'line') continue;
      const next = e.scale === was.scale ? { ...e, scale: now.scale } : e;
      // Przesunięty osobno albo rozsunięty z innymi zostaje tam, gdzie jest, byle na linii cięcia.
      const gone = own || tx.arranged ? v(0, 0) : sub(spotOf(doc, now, e.o), spotOf(doc, was, before.o));
      put(tx, e, { ...next, p: onLine(doc, now, next, add(e.p, gone)) });
    }
  }
  for (const c of changes) {
    if (!isProfile(c.after) || !c.before || c.before.type !== 'view') continue;
    const e = doc.entitiesOf(c.space).get(c.key);
    // Ruch w poprzek linii cięcia przesuwa samo cięcie.
    if (isProfile(e) && e.section.profile === 'on' && !by.has(e.section.parent) && e.section === c.before.section) put(tx, e, slid(doc, { ...e, p: c.before.p, o: c.before.o }, e.p));
  }
  // Litera, której kład dotąd nie pokazywał, mogła zostać w tym czasie zajęta.
  for (const c of changes) {
    const e = doc.entitiesOf(c.space).get(c.key);
    if (isProfile(c.before) && e?.type === 'view' && e.section && !e.detail && doc.views.tie(e) === 'letters' && [...doc.entitiesOf(c.space).values()].some((o) => o.type === 'view' && o.id !== e.id && shownName(doc, o) === e.section!.name)) tx.replace({ ...e, section: { ...e.section, name: sectionName(doc, c.space) } });
  }
  return notes;
}
const same = (a: Vec, b: Vec) => Math.hypot(a.x - b.x, a.y - b.y) < 1e-9;
/** Zapis tylko wtedy, gdy coś się naprawdę zmieniło. */
function put(tx: Transaction, e: ViewEnt, next: ViewEnt): void {
  if (!same(e.p, next.p) || e.scale !== next.scale || e.o !== next.o) tx.replace(next);
}

/** Litera, którą rzut pokazuje na arkuszu; kład stojący na linii cięcia obywa się bez niej. */
export const shownName = (doc: Drawing, e: ViewEnt): string | undefined => e.detail?.name ?? (e.section && doc.views.tie(e) === 'letters' ? e.section.name : undefined);
