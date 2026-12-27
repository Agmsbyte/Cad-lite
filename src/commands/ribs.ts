import { describeHole } from '../document/features';
import { type Frame, LOOKS, frameOf, unproject } from '../document/looks';
import { asFeature, ribLoop, ribSpec } from '../document/pocket';
import { beneath } from '../document/profile';
import { FLAT, type ViewMap } from '../document/projection';
import { bentPath } from '../document/steps';
import { MODEL, type Draft, type Entity, type SolidEnt, UNIT_MM, type ViewEnt } from '../document/types';
import { viewUnder, viewsOf } from '../document/viewSet';
import { type Vec, add, cross, dist, dot, mul, norm, perp, sub } from '../geometry/vec';
import type { Answer, Ask, CommandContext, CommandDef, Script } from '../interaction/command';
import { askPoint } from '../interaction/command';
import type { HoleSpec, HoleSpot } from '../kernel/protocol';
import { aim } from './holes';
import { takePocket } from './pockets';
import { compute, placed } from './solids';

/** Żebro ustalone w oknie, w milimetrach: grubość, wysokości na obu końcach i pochylenie ścian w radianach. */
export interface RibPlan { readonly kind: 'rib'; readonly d: number; readonly h: readonly [number, number]; readonly draft?: number }

type Line = readonly [Vec, Vec];
const plain = (e: ViewEnt): boolean => beneath(e) && !e.detail && !e.section && e.look !== 'iso';

/** Odcinki, wzdłuż których mają stanąć żebra. W załamaniu polilinii sąsiednie żebra zachodzą na siebie tyle, żeby nie zostało wcięcie. */
export function ribLines(list: readonly Entity[], d: number): Line[] {
  return list.flatMap((e): Line[] => {
    if (e.type === 'line') return [[e.a, e.b]];
    if (e.type !== 'polyline' || e.pts.some((p) => p.bulge)) return [];
    const pts = bentPath(e.closed ? [...e.pts, e.pts[0]!] : e.pts);
    const over = (i: number) => {
      const [a, p, b] = [pts[i - 1] ?? (e.closed ? pts.at(-2) : undefined), pts[i]!, pts[i + 1] ?? (e.closed ? pts[1] : undefined)];
      if (!a || !b) return 0;
      const [u, w] = [norm(sub(p, a)), norm(sub(b, p))];
      const turn = Math.abs(Math.atan2(cross(u, w), dot(u, w)));
      return (Math.min(Math.tan(turn / 2), 2) * d) / 2;
    };
    return pts.slice(1).map((b, i): Line => { const u = norm(sub(b, pts[i]!)); return [add(pts[i]!, mul(u, -over(i))), add(b, mul(u, over(i + 1)))]; });
  });
}

/** Żebro wzdłuż linii narysowanej na płaszczyźnie: bryła, miejsce i wymiary. Napis = dlaczego się nie da. */
function ribAt(ctx: CommandContext, [a, b]: Line, plan: RibPlan, mm: number): { solid: SolidEnt; spec: HoleSpec; spot: HoleSpot } | string {
  const { doc } = ctx;
  let [map, frame]: [ViewMap, Frame] = [FLAT, LOOKS.top];
  if (doc.layout) {
    const view = viewUnder(doc, [mul(add(a, b), 0.5)], plain);
    if (!view) return 'Pod linią żebra nie ma rzutu z przodu, z góry ani z boku';
    [map, frame] = [doc.views.map(view), frameOf(view)];
  }
  const [p, q] = [map.toPlane(a), map.toPlane(b)];
  const l = dist(p, q);
  if (!(l * mm > 1e-6)) return 'Żebro musi mieć długość większą od zera';
  let why = '';
  // Środek linii może wypaść nad otworem, więc bryły szuka się też obok niego.
  for (const k of [0.5, 0.65, 0.35, 0.8, 0.2]) {
    const hit = aim(ctx, add(a, mul(sub(b, a), k)));
    if (typeof hit === 'string') { why ||= hit; continue; }
    const away = unproject(frame, mul(sub(q, p), 0.5 - k));
    return {
      solid: hit.solid, spec: ribSpec(l, plan.d / mm, [plan.h[0] / mm, plan.h[1] / mm], plan.draft),
      spot: { p: { x: hit.p.x + away.x, y: hit.p.y + away.y, z: hit.p.z + away.z }, dir: { x: 0 - hit.dir.x, y: 0 - hit.dir.y, z: 0 - hit.dir.z }, u: unproject(frame, norm(sub(q, p))) },
    };
  }
  return why;
}

function* rib(ctx: CommandContext): Script {
  const { doc } = ctx;
  const plan = takePocket();
  if (plan?.kind !== 'rib') { ctx.ui('rib'); return; }
  const mm = UNIT_MM[doc.modelSettings.units];
  if (doc.layout) { if (!viewsOf(doc, doc.active).length) { ctx.print('Na tym arkuszu nie ma rzutów brył. Prowadź żebra w modelu albo wstaw rzuty'); return; } } else ctx.ui('flat');
  const names = new Map<string, number>();
  const say = (s: HoleSpec) => describeHole(asFeature(s), mm, doc.modelSettings.comma ? ',' : '.');
  function* put(line: Line): Generator<Ask, boolean, Answer> {
    const made = ribAt(ctx, line, plan as RibPlan, mm);
    if (typeof made === 'string') { ctx.print(made); return false; }
    const e = doc.entitiesOf(MODEL).get(made.solid.id) as SolidEnt;
    const known = new Set((e.shape.features ?? []).map((f) => f.id));
    const shapes = yield* compute(ctx, 'Stawiam żebro', { op: 'hole', a: placed(e), spec: made.spec, spots: [made.spot] });
    if (!shapes?.[0]) return false;
    ctx.tx.replace({ ...e, shape: shapes[0] });
    // Końce doszły do ścian, więc długość jest już prawdziwa.
    const f = shapes[0].features?.find((x) => x.slot?.rib && !known.has(x.id));
    const k = Math.hypot(e.m[0], e.m[1], e.m[2]);
    const text = say(f ? ribSpec(f.slot!.length * k, f.d * k, [f.slot!.rib!.h[0] * k, f.slot!.rib!.h[1] * k], f.slot!.draft) : made.spec);
    names.set(text, (names.get(text) ?? 0) + 1);
    return true;
  }
  /** Prostokąt żebra na płaszczyźnie rysunku. */
  const outline = (a: Vec, b: Vec): Draft[] => {
    const view = doc.layout ? viewUnder(doc, [a], plain) : null;
    const k = view ? doc.views.map(view).k : 1;
    const l = dist(a, b);
    if (!(l > 0)) return [];
    const [u, c] = [norm(sub(b, a)), mul(add(a, b), 0.5)];
    const [loop] = ribLoop(l, (plan.d / mm) * k);
    return [{ type: 'polyline', closed: true, pts: 'pts' in loop! ? loop.pts.map((q) => add(c, add(mul(u, q.x), mul(perp(u), q.y)))) : [] }];
  };

  const chosen = ribLines(ctx.selection.entities, (plan.d / mm) * (doc.layout ? scaleAt(ctx) : 1));
  if (chosen.length) {
    ctx.selection.clear();
    for (const l of chosen) if (!(yield* put(l))) break;
  } else for (;;) {
    const a = yield* askPoint(names.size ? 'Początek następnego żebra' : 'Początek żebra: przy ścianie albo w środku nadlewu');
    if (!a || typeof a === 'string') break;
    const b = yield* askPoint('Koniec żebra', { base: a, preview: (q) => outline(a, q) });
    if (!b || typeof b === 'string') break;
    yield* put([a, b]);
  }
  if (names.size) ctx.print(`Dodano: ${[...names].map(([t, n]) => (n > 1 ? `${n}× ${t}` : t)).join('; ')}`);
}

/** Ile milimetrów papieru ma jednostka modelu na rzucie pod zaznaczoną linią. */
function scaleAt(ctx: CommandContext): number {
  const e = ctx.selection.entities.find((x) => x.type === 'line' || x.type === 'polyline');
  const p = e?.type === 'line' ? mul(add(e.a, e.b), 0.5) : e?.type === 'polyline' ? e.pts[0]! : null;
  const view = p && viewUnder(ctx.doc, [p], plain);
  return view ? ctx.doc.views.map(view).k : 1;
}

export const RIBS: readonly CommandDef[] = [{ name: 'RIB', label: 'Żebro', aliases: ['ZEBRO', 'ŻEBRO'], run: rib }];
