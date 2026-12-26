import { type Vec, add, dist, dot, mul, norm, perp, sub } from '../geometry/vec';
import type { Drawing } from './document';
import { along, describeHole, moveFeature, withIds } from './features';
import { type Frame, LOOKS, dot3, frameOf, project } from './looks';
import { acrossOf, girth, isPocket, pocketLoops, spanOf, toOutline } from './pocket';
import { FLAT, type ViewMap } from './projection';
import { placedSolids } from './space';
import { type Draft, type EntityId, type Feature, type HoleAt, type LeaderEnt, type SolidEnt, UNIT_MM, type ViewEnt } from './types';

export interface HoleSeen {
  /** Opis z liczbą takich samych otworów, np. „4× M8”. */
  readonly text: string;
  readonly owner: EntityId;
  readonly f: Feature;
  /** Numery takich samych otworów tej bryły; pierwszy jest wskazany. */
  readonly ids: readonly number[];
  /** Miejsce, w które celuje strzałka, gdy opis stoi w punkcie to. */
  readonly tip: (to: Vec) => Vec;
  /** Obrys otworu na rysunku. */
  readonly mark: readonly Draft[];
}

const width = (f: Feature): number => Math.max(f.d, f.thread?.d ?? 0, f.head?.d ?? 0) / 2;
/** Dokąd od swojej osi sięga ściana otworu albo kieszeni widziana z boku; n to kierunek na rzucie w poprzek osi. */
export const sidesOf = (f: Feature, frame: Frame, n: Vec): [number, number] => (isPocket(f) ? spanOf(f, dot(project(frame, f.slot.u), n), dot(project(frame, acrossOf(f)), n)) : [-f.d / 2, f.d / 2]);

/** Otwory bryły w układzie rysunku. */
export const holesOf = (e: SolidEnt, owner: EntityId = e.id): HoleAt[] => withIds(e.shape.features ?? []).map((f) => ({ owner, f: moveFeature(f, e.m) }));

interface Place { readonly score: number; readonly tip: (to: Vec) => Vec; readonly outline: { c: Vec; r: number } | readonly Vec[] }
/** Położenie punktu p względem otworu na płaszczyźnie rzutu; null, gdy otwór leży skośnie. */
function placeOf(f: Feature, frame: Frame, p: Vec, slack: number): (Place & { on: boolean }) | null {
  const facing = Math.abs(dot3(f.dir, frame.back));
  const c = project(frame, f.at);
  if (facing > 1 - 1e-6 && isPocket(f)) {
    const u = project(frame, f.slot.u);
    const s = project(frame, acrossOf(f));
    const far = (q: Vec) => { const w = sub(q, c); return toOutline(f, dot(w, u), dot(w, s)); };
    const line = pocketLoops(f, frame)[0]!;
    // Strzałka trafia w obrys na drodze od środka do opisu.
    const tip = (to: Vec): Vec => { const w = norm(sub(to, c)); let [lo, hi] = [0, girth(f) + f.d]; if (f.slot.loops) { const n = 240; for (let i = n; i > 0; i--) if (far(add(c, mul(w, (hi * i) / n))) < 0) { [lo, hi] = [(hi * i) / n, (hi * (i + 1)) / n]; break; } else if (i === 1) hi /= n; } for (let i = 0; i < 50; i++) { const t = (lo + hi) / 2; if (far(add(c, mul(w, t))) < 0) lo = t; else hi = t; } return add(c, mul(w, lo)); };
    return { score: dist(p, c), on: far(p) <= slack, tip, outline: line };
  }
  if (facing > 1 - 1e-6) return { score: dist(p, c), on: dist(p, c) <= width(f) + slack, tip: (to) => add(c, mul(norm(sub(to, c)), f.d / 2)), outline: { c, r: width(f) } };
  if (facing >= 1e-6) return null;
  const end = project(frame, along(f, f.depth ?? Math.max(f.reach ?? 0, ...(f.walls ?? []).map((x) => x[1]))));
  const [u, l] = [norm(sub(end, c)), dist(end, c)];
  const [t, off] = [dot(sub(p, c), u), dot(sub(p, c), perp(u))];
  const foot = add(c, mul(u, Math.min(l, Math.max(0, t))));
  // Strzałka dotyka ściany wiertła, a wskazać można też pogłębienie i gwint.
  const [lo, hi] = sidesOf(f, frame, perp(u));
  const [low, high] = isPocket(f) ? [lo, hi] : [-width(f), width(f)];
  const at = (q: Vec, s: number) => add(q, mul(perp(u), s));
  return { score: Math.abs(off), on: t >= -slack && t <= l + slack && off >= low - slack && off <= high + slack, tip: (to) => at(foot, dot(sub(to, foot), perp(u)) < 0 ? lo : hi), outline: [at(c, high), at(end, high), at(end, low), at(c, low)] };
}

/** Płaszczyzna, na której szukamy otworów: rzut na arkuszu albo model widziany z góry. */
function planeOf(doc: Drawing, view: ViewEnt | null): { list: readonly HoleAt[]; frame: Frame; m: ViewMap } {
  if (!view) return { list: placedSolids(doc, (e) => doc.isVisible(e)).flatMap((s) => holesOf(s.solid, s.owner)), frame: LOOKS.top, m: FLAT };
  return { list: doc.views.features(view), frame: frameOf(view), m: doc.views.map(view) };
}

/** Otwór wskazany na arkuszu (na rzucie) albo w modelu widzianym z góry, z opisem i liczbą takich samych w tej bryle. */
export function holeUnder(doc: Drawing, at: Vec, view: ViewEnt | null, reach: number): HoleSeen | null {
  const mm = UNIT_MM[doc.modelSettings.units];
  const say = (f: Feature) => describeHole(f, mm, doc.modelSettings.comma ? ',' : '.');
  const { list, frame, m } = planeOf(doc, view);
  const p = m.toPlane(at);
  let best: { h: HoleAt; place: Place } | null = null;
  for (const h of list) {
    if (h.f.kind === 'stud' && !h.f.thread) continue;
    const place = placeOf(h.f, frame, p, reach / m.k);
    // Otwór w nadlewie leży na nim, więc wskazanie otworu nie może trafić w nadlew.
    const over = (x: HoleAt) => (x.f.kind === 'boss' ? 1 : 0);
    if (place?.on && (!best || over(h) < over(best.h) || (over(h) === over(best.h) && place.score < best.place.score))) best = { h, place };
  }
  if (!best) return null;
  const { h: { owner, f }, place: { tip, outline } } = best;
  const text = say(f);
  // Otwór na wylot jest taki sam z obu stron, a nieprzelotowy liczy się osobno dla każdej.
  const same = list.filter((x) => x.f !== f && x.owner === owner && x.f.kind === f.kind && say(x.f) === text && (f.depth === null ? Math.abs(dot3(x.f.dir, f.dir)) : dot3(x.f.dir, f.dir)) > 1 - 1e-6);
  return {
    text: same.length ? `${same.length + 1}× ${text}` : text, owner, f, ids: [f, ...same.map((x) => x.f)].map((x) => x.id!), tip: (to) => m.toPaper(tip(m.toPlane(to))),
    mark: ['c' in outline ? { type: 'circle', c: m.toPaper(outline.c), r: outline.r * m.k } : { type: 'polyline', closed: true, pts: outline.map((q) => m.toPaper(q)) }],
  };
}

/** Miejsce dla strzałki opisu, którego otwór zniknął: najbliższy otwór z takim samym opisem. */
export function nextHole(doc: Drawing, e: LeaderEnt, view: ViewEnt | null): Vec | null {
  const mm = UNIT_MM[doc.modelSettings.units];
  const { list, frame, m } = planeOf(doc, view);
  const [p, to] = [m.toPlane(e.tips[0]!), m.toPlane(e.at)];
  const text = e.text.replace(/^\d+× /, '');
  let best: { d: number; tip: Vec } | null = null;
  for (const { f } of list) {
    if (describeHole(f, mm, doc.modelSettings.comma ? ',' : '.') !== text) continue;
    const place = placeOf(f, frame, p, 0);
    const d = dist(p, project(frame, f.at));
    if (place && (!best || d < best.d)) best = { d, tip: place.tip(to) };
  }
  return best && m.toPaper(best.tip);
}
