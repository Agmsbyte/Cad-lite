import { missingDatums } from '../document/datums';
import { normalAt } from '../document/finish';
import { nextDatum, settleDatum } from '../document/gtol';
import { anchorAt, edgeAt } from '../document/leaderLinks';
import type { FrameRow } from '../document/types';
import { type Vec, sub } from '../geometry/vec';
import { type CommandContext, type CommandDef, type Script, askPoint, askText, needPoint } from '../interaction/command';
import { type Note, endAt, place } from './leaders';

export interface HeldFrame { rows: readonly FrameRow[]; note: string }
/** Treść ustalona w oknie, która czeka na wskazanie miejsca. */
let held: HeldFrame | null = null;
export const holdFrame = (f: HeldFrame | null): void => { held = f; };

/** Kierunek krawędzi pod wskazanym punktem; null w pustym miejscu i wewnątrz obiektu. */
function edgeUnder(ctx: CommandContext, p: Vec): Vec | null {
  const host = anchorAt(ctx.doc, p);
  return host && !host.inside ? edgeAt(ctx.doc, host.id, p) : null;
}

/** Ramka: treść z okna, potem miejsce strzałki i ramki. */
function* frame(ctx: CommandContext): Script {
  if (!held) { ctx.ui('gtol'); return; }
  const { rows, note: text } = held;
  held = null;
  const { doc } = ctx;
  const tip = yield* askPoint('Miejsce, którego dotyczy tolerancja', { edge: true, keywords: [{ key: 'B', label: 'Bez strzałki' }] });
  if (!tip) return;
  if (tip === 'B') {
    const make = (p: Vec): Note => ({ type: 'leader', tips: [p], at: p, text, look: 'frame', frame: { rows } });
    place(ctx, make(yield* needPoint('Położenie ramki', { preview: (q) => [make(q)] })));
  } else {
    if (typeof tip === 'string') return;
    const edge = edgeUnder(ctx, tip);
    const make = (at: Vec): Note => ({ type: 'leader', tips: [tip], at, text, look: 'frame', frame: { ...(edge && { n: normalAt(edge, sub(at, tip)) }), rows }, ...endAt(ctx, tip) });
    place(ctx, make(yield* needPoint('Położenie ramki', { base: tip, preview: (q) => [make(q)] })));
  }
  const missing = missingDatums(doc, rows.flatMap((r) => r.refs));
  if (missing.length) ctx.print(`${missing.length > 1 ? 'Baz' : 'Bazy'} ${missing.join(', ')} nie ma jeszcze na rysunku. Dodasz ${missing.length > 1 ? 'je' : 'ją'} komendą BAZA`);
}

/** Bazy z kolejnymi literami. */
function* datum(ctx: CommandContext): Script {
  const { doc } = ctx;
  for (;;) {
    const tip = yield* askPoint('Krawędź, która jest bazą', { edge: true });
    if (!tip || typeof tip === 'string') return;
    const edge = edgeUnder(ctx, tip);
    const next = nextDatum(doc.entities.values());
    const make = (at: Vec, text = next): Note => settleDatum<Note>({ type: 'leader', tips: [tip], at: tip, text, look: 'datum', datum: {} }, at, edge, doc.settings);
    const at = yield* needPoint('Położenie litery', { base: tip, preview: (q) => [make(q)] });
    const text = (yield* askText('Litera bazy', next))?.trim().toUpperCase();
    if (!text) return;
    if (!/^[A-Z]{1,2}\d?$/.test(text)) { ctx.print('Baza to jedna lub dwie wielkie litery, np. A'); continue; }
    place(ctx, make(at, text));
  }
}

export const GTOL: readonly CommandDef[] = [
  { name: 'GTOL', label: 'Tolerancja kształtu i położenia', aliases: ['RAMKA', 'TOLERANCE', 'GDT'], run: frame },
  { name: 'DATUM', label: 'Baza', aliases: ['BAZA', 'DAT'], run: datum, keepOnCancel: true },
];
