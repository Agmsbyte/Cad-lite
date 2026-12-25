import { apply, inverse } from '../geometry/mat';
import { type Vec, add, dist, dot, mul, norm, perp, sub } from '../geometry/vec';
import type { Drawing } from './document';
import { along, describeHole, moveFeature } from './features';
import { type Frame, LOOKS, dot3, frameOf, project } from './looks';
import { viewFactor, viewMatrix } from './projection';
import { placedSolids } from './space';
import { type EntityId, type Feature, UNIT_MM, type ViewEnt } from './types';

export interface HoleSeen { readonly text: string; /** Miejsce, w które celuje strzałka, gdy opis stoi w punkcie to. */ readonly tip: (to: Vec) => Vec }

const width = (f: Feature): number => Math.max(f.d, f.thread?.d ?? 0, f.head?.d ?? 0) / 2;

/** Otwór albo gwint pod punktem p płaszczyzny rzutu, z opisem i liczbą takich samych w tej bryle. */
function holeAt(doc: Drawing, list: readonly { owner: EntityId; f: Feature }[], frame: Frame, p: Vec, slack: number): HoleSeen | null {
  const mm = UNIT_MM[doc.modelSettings.units];
  const say = (f: Feature) => describeHole(f, mm, doc.modelSettings.comma ? ',' : '.');
  let best: { owner: EntityId; f: Feature; score: number; tip: (to: Vec) => Vec } | null = null;
  for (const { owner, f } of list) {
    if (f.kind === 'stud' && !f.thread) continue;
    const facing = Math.abs(dot3(f.dir, frame.back));
    const c = project(frame, f.at);
    if (facing > 1 - 1e-6) {
      const score = dist(p, c);
      const r = f.d / 2;
      if (score <= width(f) + slack && (!best || score < best.score)) best = { owner, f, score, tip: (to) => add(c, mul(norm(sub(to, c)), r)) };
    } else if (facing < 1e-6) {
      const end = project(frame, along(f, f.depth ?? f.reach ?? 0));
      const [u, l] = [norm(sub(end, c)), dist(end, c)];
      const [t, off] = [dot(sub(p, c), u), Math.abs(dot(sub(p, c), perp(u)))];
      if (t < -slack || t > l + slack || off > width(f) + slack || (best && best.score <= off)) continue;
      const foot = add(c, mul(u, Math.min(l, Math.max(0, t))));
      best = { owner, f, score: off, tip: (to) => add(foot, mul(perp(u), (Math.sign(dot(sub(to, foot), perp(u))) || 1) * (f.d / 2))) };
    }
  }
  if (!best) return null;
  const { owner, f, tip } = best;
  const text = say(f);
  // Otwór na wylot jest taki sam z obu stron, a nieprzelotowy liczy się osobno dla każdej.
  const same = list.filter((x) => x.owner === owner && x.f.kind === f.kind && say(x.f) === text && (f.depth === null ? Math.abs(dot3(x.f.dir, f.dir)) : dot3(x.f.dir, f.dir)) > 1 - 1e-6).length;
  return { text: same > 1 ? `${same}× ${text}` : text, tip };
}

/** Otwór wskazany na arkuszu (na rzucie) albo w modelu widzianym z góry. */
export function holeUnder(doc: Drawing, p: Vec, view: ViewEnt | null, reach: number): HoleSeen | null {
  if (!view) return holeAt(doc, placedSolids(doc, (e) => doc.isVisible(e)).flatMap((s) => (s.solid.shape.features ?? []).map((f) => ({ owner: s.owner, f: moveFeature(f, s.solid.m) }))), LOOKS.top, p, reach);
  const mm = UNIT_MM[doc.modelSettings.units];
  const m = viewMatrix(view, mm);
  const found = holeAt(doc, doc.views.features(view), frameOf(view), apply(inverse(m), p), reach / viewFactor(view, mm));
  return found && { text: found.text, tip: (to) => apply(m, found.tip(apply(inverse(m), to))) };
}
