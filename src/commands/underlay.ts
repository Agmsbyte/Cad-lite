import { UNDERLAY_LAYER, type Underlay, placeUnderlay } from '../document/underlay';
import { type Vec, v } from '../geometry/vec';
import { type CommandContext, type CommandDef, type Script, needPoint } from '../interaction/command';
import { askTrueLength } from './images';

/** Strona wybrana w oknie PDF, która czeka na wskazanie miejsca. */
let held: Underlay | null = null;
export const holdUnderlay = (u: Underlay | null): void => { held = u; };

function* placePdf(ctx: CommandContext): Script {
  const u = held;
  if (!u) { ctx.ui('pdf'); return; }
  held = null;
  const [w, h] = [u.w * u.factor, u.h * u.factor];
  const sheet = (p: Vec) => [{ type: 'polyline' as const, closed: true, pts: [p, v(p.x + w, p.y), v(p.x + w, p.y + h), v(p.x, p.y + h)] }];
  const p = yield* needPoint('Lewy dolny róg strony PDF', { preview: sheet });
  const e = placeUnderlay(ctx.doc, ctx.tx, u, p);
  if (u.calibrate) yield* askTrueLength(ctx, e);
  if (ctx.doc.layers.get(UNDERLAY_LAYER)?.locked) ctx.print(`Podkład leży na zablokowanej warstwie „${UNDERLAY_LAYER}”: przyciąga, ale się nie zaznacza. Żeby go przesunąć albo usunąć, odblokuj ją w panelu`);
}

export const UNDERLAYS: readonly CommandDef[] = [
  { name: 'PDFATTACH', label: 'Wstaw podkład PDF', aliases: ['PODKLAD', 'PODKŁAD', 'PDFIMPORT'], run: placePdf, keepOnCancel: true },
];
